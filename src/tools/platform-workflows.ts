/**
 * platform_workflows Tool
 *
 * Manage node-based workflows via the Studio REST API (which proxies workflow
 * CRUD to the runtime service). Supports the full end-to-end lifecycle:
 * list, get, create (from a canvas of nodes/edges), publish (a version),
 * execute, and delete.
 *
 * NOTE: Workflow endpoints live on the Studio API (port 5173); the Studio
 * layer proxies create/update/delete/execute to the runtime (port 3112). The
 * HttpClient base URL typically points at the runtime, so this tool rewrites
 * the base URL to the Studio origin (mirroring platform_projects).
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import { buildStudioHeaders, deriveStudioUrl, readResponseBody } from '../utils/studio-api.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath, sanitizeResponse } from '../utils/sanitize.js';
import { WORKFLOW_SOURCE_SANITIZER_POLICY } from '../utils/workflow-source.js';

const WORKFLOW_READ_TIMEOUT_MS = 10_000;
const WORKFLOW_MUTATION_TIMEOUT_MS = 15_000;
const WORKFLOW_EXECUTION_TIMEOUT_MS = 30_000;
const WORKFLOW_TOOL_MIN_TIMEOUT_MS = 1_000;
const WORKFLOW_TOOL_MAX_TIMEOUT_MS = 600_000;

const nullableOptionalIdSchema = z
  .string()
  .min(1)
  .nullable()
  .transform((value) => value ?? undefined)
  .optional();

const nullableOptionalHandleSchema = z
  .string()
  .nullable()
  .transform((value) => value ?? undefined)
  .optional();

// =============================================================================
// SCHEMA
// =============================================================================

const workflowNodeSchema = z.object({
  id: z.string().min(1),
  nodeType: z
    .string()
    .min(1)
    .describe(
      'Node type: start, end, function, condition, loop, delay, integration, human, data_entry, agent, tool, api',
    ),
  name: z.string().min(1),
  position: z.object({ x: z.number(), y: z.number() }),
  config: z
    .record(z.unknown())
    .optional()
    .describe(
      [
        'Per-node configuration. The keys each node type reads:',
        '- start: `inputVariables` [{name, type: string|number|boolean|json|array, itemType?, required?, description?, defaultValue?}] — what the Start panel renders and what execution binds. Declaring workflow-level `inputSchema` instead is also accepted; the server fills the other half.',
        '- end: `outputMapping` {name: expression} — what the run returns (the canvas key, `EndNodeConfigSchema`). The plural `outputMappings`, and an array of {name, expression} under either key, are equally accepted.',
        '- tool: `toolId` AND/OR `toolName` (either is accepted and the server fills the other), `params` {paramName: expression}, `executionMode`.',
        "- agent: `agentId` AND/OR `agentName` (either is accepted and the server fills the other), `input` or `message` (the prompt; templates resolve), `timeout` (seconds). OUTPUT SHAPE: `output.agentResponse` (the agent's text), `output.sessionId`, `output.outcome`, `output.sessionEnded` — there is no `output.text`. `output.action` is `complete` when the agent finished its task, so test node completion with `{{context.steps.<node>.output.action}} equals complete`. `output.sessionEnded` is true only when the agent session itself is over (escalated to a human or transferring); a normal completion leaves it false because later nodes may keep using the same session.",
        '- condition: `conditions` [{id, label, expression}] where expression is `{{<path>}} <operator> <value>` — e.g. `{{context.steps.Determine_funding_need.output.fundingRequired}} equals true`. Operators: equals, not_equals, greater_than, greater_than_or_equal, less_than, less_than_or_equal, contains, not_contains, is_empty, is_not_empty, matches_regex; the symbols ==, !=, >, >=, <, <= are accepted as aliases, and a bare path without {{ }} is wrapped for you. A lone `{{<path>}}` is judged by truthiness. The right-hand side may itself be a `{{<path>}}`, so `{{a.x}} greater_than_or_equal {{b.y}}` compares two resolved values. This is still NOT JavaScript: `&&`, function calls and arithmetic do not evaluate. The three-part form [{id, label, field, operator, value}] is equally accepted; give a branch one form or the other, never neither. Each id is also an output handle, and `else` always exists.',
        '- loop: `collection` (an expression yielding an array), `itemVariable` (read inside the body as {{context.<itemVariable>.<field>}} in templates and context.<itemVariable> in function code). Body nodes carry `parentId` set to the loop node id and chain with on_success edges among themselves; do NOT draw an edge from the loop node to a body node (`loop_body` belongs to the canvas loop_start marker — on a loop node it is an unknown handle and is reported). The last body step leaves on_success unconnected. After the loop, {{context.steps.<loopName>.output.iterationOutputs}} holds one entry per iteration. Each entry is `{index, currentItem, status, output}` — the body result fields are NESTED UNDER `output`, so read `iterationOutputs[].output.<field>` (or `i.output.<field>` inside a `.map`), never `iterationOutputs[].<field>`. That `output` is shaped by `bodyOutputMappings` {name: expression} (or `bodyOutputMapping`) declared ON THE LOOP NODE; without that key it is null for every iteration. Both mistakes are silent: the loop still runs the right number of times, every body step completes, and the summary step collects empty objects. Route on_complete to the next step; a loop with no body iterates over nothing and reports completed.',
        '- function: `code` (authored JavaScript, run in a sandbox). OUTPUT CONTRACT: the step output is the set of properties the code assigns on `context` (`context.total = 42` → `output.total`), and a returned plain object is accepted as the output when the code assigned nothing (`return { total: 42 }`). Returning a number, string or array, or reading without writing, yields an empty output. Upstream data: `context.steps.<name>.output.<field>` (bracket form allowed), `context.steps.start.output.<input>`, inside a loop body `context.<itemVariable>`.',
        '- integration: `connectorId`, `actionName`, `connectionId`.',
        '- api: `method`, `url`, `headers`, `body`.',
        '- human: `assignTo` — "everyone", or "specific" plus `assignees` (email addresses); a bare string or string[] is read as the assignee list. `subject` (or `title`) names the task. Routes on the on_approve/on_reject handles.',
        '- delay: `duration`, `unit`.',
        "Expressions address a previous step by NAME: {{context.steps.<nodeName>.output.<field>}} — so node names must be unique. The bracket form {{context.steps['<nodeName>'].output.<field>}} and numeric indexes ({{…output.items[0].id}}) are equally accepted. A failed step exposes {{context.steps.<nodeName>.error.message}} to its on_failure branch. A declared start input is read as {{context.steps.start.output.<name>}} or {{context.trigger.payload.<name>}}; {{context.input.<name>}} and {{context.<name>}} do NOT resolve (verified live).",
      ].join('\n'),
    ),
  parentId: nullableOptionalIdSchema.describe(
    'Parent loop/container node ID. A loop body node MUST set this to the loop node id — that is how the engine collects the body.',
  ),
});

const workflowEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  sourceHandle: z
    .string()
    .optional()
    .describe(
      'Output handle on the source node. start/function/agent/tool/integration/api/delay/data_entry use "on_success" (+ "on_failure" when config.onFailureEnabled); human uses "on_approve"/"on_reject"; condition uses each condition id + "else"; loop uses "on_complete"/"on_failure". Omit to auto-normalize.',
    ),
  target: z.string().min(1),
  targetHandle: nullableOptionalHandleSchema.describe('Input handle on the target node'),
  label: z.string().optional(),
});

const workflowParamMappingValueSchema = z
  .string()
  .regex(/^\$\./, 'Workflow parameter mappings must be JSONPath selectors such as "$.summary"');

export const platformWorkflowsSchema = z.object({
  action: z.enum([
    'list',
    'get',
    'create',
    'update',
    'publish',
    'execute',
    'create_tool',
    'delete',
    // Version lifecycle. `publish` freezes an immutable version; a published
    // version is not live until it is activated.
    'list_versions',
    'activate_version',
    'deactivate_version',
    // Run observation. `execute` returns an executionId immediately (the
    // Studio route runs async), so the outcome is only visible through these.
    'list_executions',
    'get_execution',
    // Human-task resolution, without which a `human` node blocks a run forever.
    // `approve_step` resolves a step the engine parked as waiting_approval;
    // a `human`/`data_entry` node parks as waiting_human_task instead and is
    // resolved through the human-task mailbox actions below.
    'approve_step',
    'list_human_tasks',
    'resolve_human_task',
    // Ambient activation. Triggers are server-managed and deliberately not
    // writable through workflow create/update; they have their own API.
    'list_triggers',
    'create_trigger',
    'update_trigger',
    'delete_trigger',
    'fire_trigger',
    'webhook_urls',
  ]),
  projectId: z.string().min(1).describe('Project ID (required for every action)'),
  workflowId: z
    .string()
    .optional()
    .describe(
      'Workflow ID (required for get, publish, execute, delete; optional filter for list_triggers)',
    ),
  name: z.string().optional().describe('Workflow name (required for create; 1-30 chars)'),
  workflowType: z
    .enum(['cx_automation', 'ex_automation', 'internal'])
    .optional()
    .describe('Workflow type for create (defaults to cx_automation)'),
  description: z.string().optional().describe('Workflow description (create)'),
  nodes: z.array(workflowNodeSchema).optional().describe('Canvas node definitions (create/update)'),
  edges: z.array(workflowEdgeSchema).optional().describe('Canvas edge connections (create/update)'),
  variableNamespaceIds: z
    .array(z.string().min(1))
    .optional()
    .describe('Variable namespace IDs (create/update)'),
  inputSchema: z
    .record(z.unknown())
    .nullable()
    .optional()
    .describe('Workflow input JSON schema (create/update; null clears on update)'),
  outputSchema: z
    .record(z.unknown())
    .nullable()
    .optional()
    .describe('Workflow output JSON schema (create/update; null clears on update)'),
  input: z.record(z.unknown()).optional().describe('Execution input payload (execute)'),
  changelog: z.string().optional().describe('Changelog note (publish)'),
  toolName: z.string().min(2).optional().describe('Project tool name (create_tool)'),
  toolDescription: z.string().optional().describe('Project tool description (create_tool)'),
  toolMode: z.enum(['sync', 'async']).optional().describe('Workflow tool invocation mode'),
  timeoutMs: z
    .number()
    .int()
    .min(WORKFLOW_TOOL_MIN_TIMEOUT_MS)
    .max(WORKFLOW_TOOL_MAX_TIMEOUT_MS)
    .optional(),
  paramMapping: z.record(workflowParamMappingValueSchema).optional(),
  limit: z.number().int().min(1).max(200).optional().describe('Maximum workflows to list'),
  offset: z.number().int().nonnegative().optional().describe('Workflow list offset'),
  confirm: z
    .boolean()
    .optional()
    .describe('Set to true to confirm destructive operations (delete, delete_trigger)'),
  status: z
    .enum(['draft', 'active', 'paused', 'archived'])
    .optional()
    .describe(
      'Workflow lifecycle status (update). Publishing a version does not change it, so a workflow stays `draft` until this is set.',
    ),
  version: z
    .string()
    .min(1)
    .optional()
    .describe('Semantic version label (activate_version, deactivate_version)'),
  executionId: z.string().min(1).optional().describe('Execution ID (get_execution, approve_step)'),
  stepId: z.string().min(1).optional().describe('Step ID (approve_step)'),
  approved: z.boolean().optional().describe('Approval decision for approve_step; defaults to true'),
  approvalComment: z.string().optional().describe('Optional note recorded with approve_step'),
  triggerId: z
    .string()
    .min(1)
    .optional()
    .describe('Trigger registration ID (update_trigger, delete_trigger, fire_trigger)'),
  triggerType: z
    .enum(['cron', 'event'])
    .optional()
    .describe(
      'Trigger type (create_trigger). Only `cron` and `event` can be created: a webhook trigger is system-managed and auto-created with the workflow (creating one is refused with WEBHOOK_TRIGGER_AUTO_MANAGED) — read its URL with `webhook_urls` instead.',
    ),
  triggerConfig: z
    .record(z.unknown())
    .optional()
    .describe(
      'Trigger configuration (create_trigger, update_trigger). A `cron` trigger needs at least a `cronExpression` (`cron` is accepted as an alias) plus optional `timezone` (`tz` is accepted as an alias); an `event` trigger needs the event name it listens for. `name` labels the registration.',
    ),
  taskId: z
    .string()
    .min(1)
    .optional()
    .describe('Human-task id (resolve_human_task), from list_human_tasks'),
  taskStatus: z
    .string()
    .min(1)
    .optional()
    .describe("Human-task status filter (list_human_tasks), e.g. 'pending'"),
  taskDecision: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Human-task outcome (resolve_human_task); defaults to 'approved'. Use the outcome the authored node routes on — a `human` node routes on_approve/on_reject.",
    ),
  environment: z
    .string()
    .min(1)
    .optional()
    .describe('Deployment environment for a trigger or an execution'),
  payload: z.record(z.unknown()).optional().describe('Trigger payload (fire_trigger)'),
  parameters: z
    .array(
      z.object({
        name: z.string().min(1),
        type: z.string().min(1).describe('string | number | boolean | object | array'),
        description: z.string().describe('LLM-visible description; required for every parameter'),
        required: z.boolean().optional(),
      }),
    )
    .optional()
    .describe(
      'Declared tool parameters (create_tool). Without these the generated tool takes no arguments, so paramMapping resolves nothing and an agent can only fire an input-less workflow.',
    ),
  returnType: z.string().optional().describe('Tool return type (create_tool); defaults to object'),
});

export type PlatformWorkflowsArgs = z.infer<typeof platformWorkflowsSchema>;

export interface PlatformWorkflowsDependencies {
  fetchWithTimeout: typeof fetchWithTimeout;
}

const defaultPlatformWorkflowsDependencies: PlatformWorkflowsDependencies = {
  fetchWithTimeout,
};

// =============================================================================
// HELPERS
// =============================================================================

function success(data: unknown): string {
  return JSON.stringify(sanitizeResponse(data, WORKFLOW_SOURCE_SANITIZER_POLICY), null, 2);
}

function error(message: string, hint?: string): string {
  return JSON.stringify(
    sanitizeResponse({ success: false, error: message, ...(hint ? { hint } : {}) }),
  );
}

/**
 * Normalize the friendly trigger aliases accepted by MCP to the canonical
 * fields consumed by the workflow engine. Keeping this at the MCP boundary
 * avoids persisting a trigger that the API reports as created but the scheduler
 * cannot actually resolve.
 */
function normalizeTriggerConfig(config: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...config };
  if (typeof normalized.cronExpression !== 'string' && typeof normalized.cron === 'string') {
    normalized.cronExpression = normalized.cron;
  }
  if (typeof normalized.timezone !== 'string' && typeof normalized.tz === 'string') {
    normalized.timezone = normalized.tz;
  }
  delete normalized.cron;
  delete normalized.tz;
  return normalized;
}

async function readError(response: Response, method: string, path: string): Promise<string> {
  // Sanitize the upstream body before returning it — an error response can echo a
  // request payload, connector/auth config, or stack trace with a token/PII, and this
  // string is surfaced to the MCP client (an LLM/agent context). Mirrors the sanitized
  // structured-error shape used by requestStudioJson/formatStudioFailure in studio-api.
  const body = sanitizeResponse(await readResponseBody(response));
  return JSON.stringify(
    sanitizeResponse({
      success: false,
      error: `${method} ${path} failed: ${response.status} ${response.statusText}`,
      status: response.status,
      statusText: response.statusText,
      body,
    }),
  );
}

// =============================================================================
// HANDLER
// =============================================================================

export async function platformWorkflows(
  args: PlatformWorkflowsArgs,
  ctx: DebugContext,
  dependencies: PlatformWorkflowsDependencies = defaultPlatformWorkflowsDependencies,
): Promise<string> {
  const unsafePath = findSensitiveFieldPath(args, '', WORKFLOW_SOURCE_SANITIZER_POLICY);
  if (unsafePath) {
    return error(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);
  }
  const { action, projectId, workflowId, name, workflowType, description, nodes, edges, input } =
    args;
  const studioBase = deriveStudioUrl(ctx.httpClient.getBaseUrl());
  const headers = buildStudioHeaders(ctx, studioBase);
  const safeProjectId = validatePathParam(projectId, 'projectId');
  const basePath = `${studioBase}/api/projects/${safeProjectId}/workflows`;
  const fetchOperation = dependencies.fetchWithTimeout;

  try {
    switch (action) {
      case 'list': {
        const query = new URLSearchParams();
        if (args.limit !== undefined) query.set('limit', String(args.limit));
        if (args.offset !== undefined) query.set('offset', String(args.offset));
        const path = query.size > 0 ? `${basePath}?${query}` : basePath;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'get': {
        if (!workflowId) {
          return error('workflowId is required for the get action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}`;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'create': {
        if (!name) {
          return error('name is required for the create action.');
        }
        if (!nodes || nodes.length === 0) {
          return error('nodes are required for the create action (at least a start and end node).');
        }
        const body: Record<string, unknown> = {
          name,
          type: workflowType ?? 'cx_automation',
          nodes,
          ...(edges ? { edges } : {}),
          ...(description ? { description } : {}),
          ...(args.variableNamespaceIds !== undefined
            ? { variableNamespaceIds: args.variableNamespaceIds }
            : {}),
          ...(args.inputSchema !== undefined ? { inputSchema: args.inputSchema } : {}),
          ...(args.outputSchema !== undefined ? { outputSchema: args.outputSchema } : {}),
        };
        const response = await fetchOperation(
          basePath,
          { method: 'POST', headers, body: JSON.stringify(body) },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', basePath);
        }
        return success(await response.json());
      }

      case 'update': {
        if (!workflowId) {
          return error('workflowId is required for the update action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}`;
        const body: Record<string, unknown> = {
          ...(name ? { name } : {}),
          ...(workflowType ? { type: workflowType } : {}),
          ...(args.status ? { status: args.status } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(nodes ? { nodes } : {}),
          ...(edges ? { edges } : {}),
          ...(args.variableNamespaceIds !== undefined
            ? { variableNamespaceIds: args.variableNamespaceIds }
            : {}),
          ...(args.inputSchema !== undefined ? { inputSchema: args.inputSchema } : {}),
          ...(args.outputSchema !== undefined ? { outputSchema: args.outputSchema } : {}),
        };
        if (Object.keys(body).length === 0) {
          return error('At least one field is required for the update action.');
        }
        const response = await fetchOperation(
          path,
          { method: 'PATCH', headers, body: JSON.stringify(body) },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'PATCH', path);
        }
        return success(await response.json());
      }

      case 'publish': {
        if (!workflowId) {
          return error('workflowId is required for the publish action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}/versions/publish`;
        const response = await fetchOperation(
          path,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(args.changelog ? { changelog: args.changelog } : {}),
          },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', path);
        }
        return success(await response.json());
      }

      case 'execute': {
        if (!workflowId) {
          return error('workflowId is required for the execute action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}/execute`;
        const response = await fetchOperation(
          path,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              input: input ?? {},
              ...(args.environment ? { environment: args.environment } : {}),
            }),
          },
          WORKFLOW_EXECUTION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', path);
        }
        return success(await response.json());
      }

      case 'create_tool': {
        if (!workflowId) {
          return error('workflowId is required for the create_tool action.');
        }
        if (!args.toolName) {
          return error('toolName is required for the create_tool action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const toolsPath = `${studioBase}/api/projects/${safeProjectId}/tools`;
        const response = await fetchOperation(
          toolsPath,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              name: args.toolName,
              description:
                args.toolDescription ?? `Invoke workflow ${safeWorkflowId} from an agent`,
              toolType: 'workflow',
              workflowId: safeWorkflowId,
              mode: args.toolMode ?? 'async',
              // Without declared parameters the tool schema defaults to an
              // empty list, so paramMapping's JSONPaths resolve against nothing
              // and an agent can only fire an input-less workflow.
              ...(args.parameters
                ? {
                    parameters: args.parameters.map((parameter) => ({
                      name: parameter.name,
                      type: parameter.type,
                      description: parameter.description,
                      required: parameter.required ?? true,
                    })),
                  }
                : {}),
              ...(args.returnType ? { returnType: args.returnType } : {}),
              ...(args.timeoutMs ? { timeoutMs: args.timeoutMs } : {}),
              ...(args.paramMapping ? { paramMapping: args.paramMapping } : {}),
            }),
          },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', toolsPath);
        }
        const created = sanitizeResponse(await response.json());
        return JSON.stringify(
          {
            success: true,
            data: created,
            ...(args.parameters && args.parameters.length > 0
              ? {}
              : {
                  note: 'No parameters were declared, so this tool takes no arguments. Pass `parameters` (and a matching `paramMapping`) if the workflow needs input.',
                }),
            nextActions: [
              'Test the created workflow ProjectTool with platform_tools(action: "test").',
              'Read the target agent with platform_agents(action: "get"), add the returned tool DSL signature to its TOOLS section, then save the complete DSL with platform_agents(action: "save_dsl").',
              'Publish the target workflow with platform_workflows(action: "publish", projectId, workflowId) before deployment.',
            ],
          },
          null,
          2,
        );
      }

      case 'delete': {
        if (!workflowId) {
          return error('workflowId is required for the delete action.');
        }
        if (args.confirm !== true) {
          return JSON.stringify({
            success: false,
            needsConfirmation: true,
            message: 'This will delete the workflow. Set confirm: true to proceed.',
          });
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}`;
        const response = await fetchOperation(
          path,
          { method: 'DELETE', headers },
          WORKFLOW_READ_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'DELETE', path);
        }
        return success(await response.json().catch(() => ({ success: true })));
      }

      case 'list_versions': {
        if (!workflowId) {
          return error('workflowId is required for the list_versions action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}/versions`;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'activate_version':
      case 'deactivate_version': {
        if (!workflowId) {
          return error(`workflowId is required for the ${action} action.`);
        }
        if (!args.version) {
          return error(`version is required for the ${action} action.`);
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const safeVersion = validatePathParam(args.version, 'version');
        const verb = action === 'activate_version' ? 'activate' : 'deactivate';
        const path = `${basePath}/${safeWorkflowId}/versions/${safeVersion}/${verb}`;
        const response = await fetchOperation(
          path,
          { method: 'POST', headers, body: JSON.stringify({}) },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', path);
        }
        return success(await response.json());
      }

      case 'list_executions': {
        if (!workflowId) {
          return error('workflowId is required for the list_executions action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const query = new URLSearchParams();
        if (args.limit !== undefined) query.set('limit', String(args.limit));
        if (args.offset !== undefined) query.set('offset', String(args.offset));
        const base = `${basePath}/${safeWorkflowId}/executions`;
        const path = query.size > 0 ? `${base}?${query}` : base;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'list_human_tasks': {
        // Project-scoped mailbox: a `human`/`data_entry` node parks here as a
        // pending task. Without this the run has no resolvable handle and
        // blocks until its timeout.
        const query = args.taskStatus ? `?status=${encodeURIComponent(args.taskStatus)}` : '';
        const path = `${studioBase}/api/projects/${safeProjectId}/human-tasks${query}`;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'resolve_human_task': {
        if (!args.taskId) {
          return error('taskId is required for the resolve_human_task action.');
        }
        const safeTaskId = validatePathParam(args.taskId, 'taskId');
        const taskBase = `${studioBase}/api/projects/${safeProjectId}/human-tasks/${safeTaskId}`;
        // The mailbox requires the task to be claimed before it can be
        // resolved. Surface claim failures instead of allowing a hidden
        // authorization/not-found error to turn into an ambiguous resolve.
        const claimPath = `${taskBase}/claim`;
        const claimResponse = await fetchOperation(
          claimPath,
          { method: 'POST', headers, body: '{}' },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!claimResponse.ok) {
          return readError(claimResponse, 'POST', claimPath);
        }
        const decision = args.taskDecision ?? 'approved';
        const response = await fetchOperation(
          `${taskBase}/resolve`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              decision,
              outcome: decision,
              ...(args.approvalComment ? { comment: args.approvalComment } : {}),
            }),
          },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', `${taskBase}/resolve`);
        }
        return success(await response.json());
      }

      case 'get_execution': {
        if (!workflowId) {
          return error('workflowId is required for the get_execution action.');
        }
        if (!args.executionId) {
          return error('executionId is required for the get_execution action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const safeExecutionId = validatePathParam(args.executionId, 'executionId');
        const path = `${basePath}/${safeWorkflowId}/executions/${safeExecutionId}`;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'approve_step': {
        if (!workflowId || !args.executionId || !args.stepId) {
          return error(
            'workflowId, executionId and stepId are all required for the approve_step action.',
          );
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const safeExecutionId = validatePathParam(args.executionId, 'executionId');
        const safeStepId = validatePathParam(args.stepId, 'stepId');
        const path = `${basePath}/${safeWorkflowId}/executions/${safeExecutionId}/steps/${safeStepId}/approve`;
        const response = await fetchOperation(
          path,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              approved: args.approved ?? true,
              ...(args.approvalComment ? { comment: args.approvalComment } : {}),
            }),
          },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', path);
        }
        return success(await response.json());
      }

      case 'webhook_urls': {
        if (!workflowId) {
          return error('workflowId is required for the webhook_urls action.');
        }
        const safeWorkflowId = validatePathParam(workflowId, 'workflowId');
        const path = `${basePath}/${safeWorkflowId}/webhook-urls`;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'list_triggers': {
        const query = new URLSearchParams();
        if (workflowId) query.set('workflowId', workflowId);
        const path = query.size > 0 ? `${basePath}/triggers?${query}` : `${basePath}/triggers`;
        const response = await fetchOperation(path, { headers }, WORKFLOW_READ_TIMEOUT_MS);
        if (!response.ok) {
          return readError(response, 'GET', path);
        }
        return success(await response.json());
      }

      case 'create_trigger': {
        if (!workflowId) {
          return error('workflowId is required for the create_trigger action.');
        }
        if (!args.triggerType) {
          return error('triggerType is required for the create_trigger action.');
        }
        const path = `${basePath}/triggers`;
        const triggerConfig = normalizeTriggerConfig(args.triggerConfig ?? {});
        const response = await fetchOperation(
          path,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              workflowId,
              triggerType: args.triggerType,
              config: triggerConfig,
              ...(args.environment ? { environment: args.environment } : {}),
            }),
          },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', path);
        }
        return success(await response.json());
      }

      case 'update_trigger': {
        if (!args.triggerId) {
          return error('triggerId is required for the update_trigger action.');
        }
        if (!args.triggerConfig) {
          return error('triggerConfig is required for the update_trigger action.');
        }
        const safeTriggerId = validatePathParam(args.triggerId, 'triggerId');
        const path = `${basePath}/triggers/${safeTriggerId}`;
        const triggerConfig = normalizeTriggerConfig(args.triggerConfig);
        const response = await fetchOperation(
          path,
          {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              config: triggerConfig,
              ...(args.environment ? { environment: args.environment } : {}),
            }),
          },
          WORKFLOW_MUTATION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'PUT', path);
        }
        return success(await response.json());
      }

      case 'delete_trigger': {
        if (!args.triggerId) {
          return error('triggerId is required for the delete_trigger action.');
        }
        if (args.confirm !== true) {
          return JSON.stringify({
            success: false,
            needsConfirmation: true,
            message:
              'This will remove the trigger, so the workflow stops firing on it. Set confirm: true to proceed.',
          });
        }
        const safeTriggerId = validatePathParam(args.triggerId, 'triggerId');
        const path = `${basePath}/triggers/${safeTriggerId}`;
        const response = await fetchOperation(
          path,
          { method: 'DELETE', headers },
          WORKFLOW_READ_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'DELETE', path);
        }
        return success(await response.json().catch(() => ({ success: true })));
      }

      case 'fire_trigger': {
        if (!args.triggerId) {
          return error('triggerId is required for the fire_trigger action.');
        }
        const safeTriggerId = validatePathParam(args.triggerId, 'triggerId');
        const path = `${basePath}/triggers/${safeTriggerId}/fire`;
        const response = await fetchOperation(
          path,
          {
            method: 'POST',
            headers,
            // The fire route treats the WHOLE body as the trigger payload, so
            // wrapping it in `{ payload }` would deliver a payload whose only
            // key is "payload" — the declared start inputs would not bind and
            // the run would start with nothing. Verified live against a cron
            // trigger before and after.
            body: JSON.stringify(args.payload ?? {}),
          },
          WORKFLOW_EXECUTION_TIMEOUT_MS,
        );
        if (!response.ok) {
          return readError(response, 'POST', path);
        }
        return success(await response.json());
      }

      default:
        return error(`Unknown action: ${action}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return error(
      `platform_workflows ${action} failed: ${message}`,
      'Workflow endpoints are served by the Studio API (port 5173), which proxies to the runtime (port 3112). Ensure both are running.',
    );
  }
}
