/**
 * platform_agents Tool
 *
 * Manage agents within a project.
 * list/get/save_dsl go through the Runtime REST API; create goes through the
 * Studio API, which owns agent creation (the runtime exposes no create route).
 * ABLP-4650: without create, an SOP's "agent" steps could not be wired from MCP
 * at all — save_dsl 404s on a name that does not exist yet.
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath, sanitizeResponse } from '../utils/sanitize.js';
import {
  DSL_SOURCE_SANITIZER_POLICY,
  findRedactedCredentialPath,
  redactedCredentialWriteError,
} from '../utils/dsl-source.js';
import {
  postStudioJson,
  requestStudioJson,
  StudioResponseBodyTimeoutError,
  StudioResponseTooLargeError,
  type StudioApiDependencies,
} from '../utils/studio-api.js';

// =============================================================================
// SCHEMA
// =============================================================================

export const legacyPlatformAgentsSchema = z.object({
  action: z.enum(['list', 'get', 'create', 'save_dsl']),
  projectId: z.string().describe('Project ID'),
  agentName: z
    .string()
    .optional()
    .describe(
      'Agent name (required for get, create, save_dsl). Must start with a letter and contain only letters, digits and underscores.',
    ),
  dslContent: z
    .string()
    .optional()
    .describe(
      'ABL DSL content (required for save_dsl; optional for create — a bare agent is created without it)',
    ),
  description: z.string().max(500).optional().describe('Agent description (create only)'),
});

const legacyAgentFields = legacyPlatformAgentsSchema.omit({ action: true });
export const platformAgentsSchema = z.discriminatedUnion('action', [
  legacyAgentFields.extend({ action: z.literal('list') }),
  legacyAgentFields.extend({ action: z.literal('get') }),
  legacyAgentFields.extend({ action: z.literal('create') }),
  legacyAgentFields.extend({ action: z.literal('save_dsl') }),
  z
    .object({
      action: z.literal('edit_dsl'),
      projectId: z.string().min(1),
      agentName: z.string().min(1),
      dslContent: z.string().min(1),
      expectedSourceHash: z
        .string()
        .nullable()
        .describe('Current sourceHash from platform_agents:get; null for a new draft'),
    })
    .strict(),
  z
    .object({
      action: z.literal('get_prompt_ref'),
      projectId: z.string().min(1),
      agentName: z.string().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal('set_prompt_ref'),
      projectId: z.string().min(1),
      agentName: z.string().min(1),
      promptRef: z
        .object({
          promptId: z.string().min(1),
          versionId: z.string().min(1),
        })
        .strict()
        .nullable()
        .describe(
          'Pinned same-project prompt/version pair, or null to clear. Studio resolves the source hash.',
        ),
    })
    .strict(),
]);

type PlatformAgentsArgs = z.infer<typeof platformAgentsSchema>;

function success(data: unknown): string {
  return JSON.stringify(
    sanitizeResponse({ success: true, data }, DSL_SOURCE_SANITIZER_POLICY),
    null,
    2,
  );
}

function failure(error: string, hint?: string, retryAfter?: string): string {
  return JSON.stringify(
    sanitizeResponse({
      success: false,
      error,
      ...(hint ? { hint } : {}),
      ...(retryAfter ? { retryAfter } : {}),
    }),
  );
}

// =============================================================================
// HANDLER
// =============================================================================

export async function platformAgents(
  args: PlatformAgentsArgs,
  ctx: DebugContext,
  studioDependencies?: StudioApiDependencies,
): Promise<string> {
  const maskedPath = findRedactedCredentialPath(args);
  if (maskedPath) {
    return failure(redactedCredentialWriteError(maskedPath));
  }
  const unsafePath = findSensitiveFieldPath(args, '', DSL_SOURCE_SANITIZER_POLICY);
  if (unsafePath) {
    return failure(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);
  }
  if (
    (args.action === 'get_prompt_ref' || args.action === 'set_prompt_ref') &&
    !platformAgentsSchema.safeParse(args).success
  ) {
    return failure('Invalid prompt reference arguments.');
  }
  const { action, projectId } = args;
  const safeProjectId = validatePathParam(projectId, 'projectId');

  try {
    switch (action) {
      case 'list': {
        const result = await ctx.httpClient.get(`/api/projects/${safeProjectId}/agents`);
        return success(result);
      }

      case 'get': {
        const { agentName } = args;
        if (!agentName) {
          return failure('agentName is required for the get action.');
        }
        const safeAgentName = validatePathParam(agentName, 'agentName');
        const result = await ctx.httpClient.get(
          `/api/projects/${safeProjectId}/agents/${safeAgentName}`,
        );
        return success(result);
      }

      case 'create': {
        const { agentName, dslContent, description } = args;
        if (!agentName) {
          return failure('agentName is required for the create action.');
        }
        const result = await postStudioJson(
          ctx,
          `/api/projects/${safeProjectId}/agents`,
          {
            name: agentName,
            ...(dslContent ? { dslContent } : {}),
            ...(description ? { description } : {}),
          },
          30_000,
          studioDependencies,
        );
        if (!result.ok) {
          return failure(
            `platform_agents create failed: POST /api/projects/${safeProjectId}/agents returned ${result.status}`,
            typeof result.body === 'string' ? result.body : JSON.stringify(result.body ?? {}),
            result.retryAfter,
          );
        }
        return success(result.body);
      }

      case 'save_dsl': {
        const { agentName, dslContent } = args;
        if (!agentName) {
          return failure('agentName is required for the save_dsl action.');
        }
        if (!dslContent) {
          return failure('dslContent is required for the save_dsl action.');
        }
        const safeAgentName = validatePathParam(agentName, 'agentName');
        const result = await ctx.httpClient.put(
          `/api/projects/${safeProjectId}/agents/${safeAgentName}/dsl`,
          { dslContent },
        );
        return success(result);
      }

      case 'edit_dsl': {
        const { agentName, dslContent, expectedSourceHash } = args;
        if (expectedSourceHash === undefined) {
          return failure(
            'expectedSourceHash is required for edit_dsl; read the current agent revision first.',
          );
        }
        const safeAgentName = validatePathParam(agentName, 'agentName');
        const path = `/api/projects/${safeProjectId}/agents/${safeAgentName}/dsl`;
        const result = await requestStudioJson(
          ctx,
          {
            method: 'PUT',
            path,
            body: { dslContent, expectedSourceHash },
            timeoutMs: 30_000,
            maxResponseBytes: 1_048_576,
            bodyTimeoutMs: 30_000,
          },
          studioDependencies,
        );
        return result.ok
          ? success(result.body)
          : JSON.stringify(
              sanitizeResponse({
                success: false,
                error: `platform_agents edit_dsl failed: PUT ${path} returned ${result.status}`,
                status: result.status,
                body: result.body,
                ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
                ...(result.status === 404
                  ? {
                      hint: 'The agent or guarded Studio route was not found; check the project and agent name.',
                    }
                  : {}),
              }),
            );
      }

      case 'get_prompt_ref': {
        const safeAgentName = validatePathParam(args.agentName, 'agentName');
        const path = `/api/projects/${safeProjectId}/agents/${safeAgentName}`;
        const result = await requestStudioJson(
          ctx,
          {
            method: 'GET',
            path,
            timeoutMs: 30_000,
            maxResponseBytes: 1_048_576,
            bodyTimeoutMs: 30_000,
          },
          studioDependencies,
        );
        if (!result.ok) {
          return JSON.stringify(
            sanitizeResponse({
              success: false,
              error: `platform_agents get_prompt_ref failed: GET ${path} returned ${result.status}`,
              status: result.status,
              body: result.body,
              ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
              ...(result.status === 404
                ? {
                    hint: 'The project or agent was not found; check its identifier and Studio version.',
                  }
                : {}),
            }),
          );
        }
        const response = result.body as {
          agent?: { name?: string; systemPromptLibraryRef?: unknown };
          canEdit?: boolean;
        } | null;
        if (!response?.agent) return failure('Studio agent read did not include an agent.');
        return success({
          agentName: response.agent.name ?? args.agentName,
          promptRef: response.agent.systemPromptLibraryRef ?? null,
          canEdit: response.canEdit,
        });
      }

      case 'set_prompt_ref': {
        const safeAgentName = validatePathParam(args.agentName, 'agentName');
        const promptRef =
          args.promptRef === null
            ? null
            : {
                promptId: validatePathParam(args.promptRef.promptId, 'promptId'),
                versionId: validatePathParam(args.promptRef.versionId, 'versionId'),
              };
        const path = `/api/projects/${safeProjectId}/agents/${safeAgentName}`;
        const result = await requestStudioJson(
          ctx,
          {
            method: 'PATCH',
            path,
            body: { systemPromptLibraryRef: promptRef },
            timeoutMs: 30_000,
            maxResponseBytes: 1_048_576,
            bodyTimeoutMs: 30_000,
          },
          studioDependencies,
        );
        if (result.ok) return success(result.body);
        return JSON.stringify(
          sanitizeResponse({
            success: false,
            error: `platform_agents set_prompt_ref failed: PATCH ${path} returned ${result.status}`,
            status: result.status,
            body: result.body,
            ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
            hint:
              result.status >= 500
                ? 'The patch may have persisted before a later Studio step failed. Read get_prompt_ref before retrying.'
                : result.status === 404
                  ? 'The project, agent, or prompt version was not found; check the identifiers.'
                  : undefined,
          }),
        );
      }

      default:
        return failure(`Unknown action: ${action}`);
    }
  } catch (error) {
    if (
      error instanceof StudioResponseTooLargeError ||
      error instanceof StudioResponseBodyTimeoutError
    ) {
      return JSON.stringify({ success: false, code: error.code, error: error.message });
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure(
      `platform_agents ${action} failed: ${message}`,
      'Ensure the runtime is running and you are connected (platform_connect).',
    );
  }
}
