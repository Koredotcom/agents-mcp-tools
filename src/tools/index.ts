/**
 * Tool Registry
 *
 * Centralizes all MCP tools and their schemas.
 */

import { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { WebSocketClient } from '../client/websocket-client.js';
import type { HttpClient } from '../client/http-client.js';
import type { SessionStore } from '../store/session-store.js';
import type { TraceStore } from '../store/trace-store.js';
import type { AuthResult, AuthOptions } from '../client/auth-client.js';
import type { McpToolResult } from '../types.js';
import type {
  JsonSchema,
  ProjectBuilderDomainRegistry,
  ProjectBuilderToolResult,
} from '../project-building/contracts.js';
import type { ProjectBuilderStudioTransportDependencies } from '../project-building/studio-transport.js';
import type { SessionConnectionProvider } from '../client/session-connection-registry.js';

// Import tools
import { connect, connectSchema } from './connect.js';
import {
  legacyListAgentsSchema,
  legacyLoadAgentSchema,
  listAgents,
  listAgentsSchema,
  loadAgent,
  loadAgentSchema,
} from './agents.js';
import { traces, tracesSchema, legacyTracesSchema } from './traces.js';
import {
  sessionHistory,
  sessionHistorySchema,
  legacySessionHistorySchema,
  SESSION_HISTORY_INPUT_SCHEMA,
  LEGACY_SESSION_HISTORY_INPUT_SCHEMA,
  SESSION_HISTORY_TOOL_ANNOTATIONS,
} from './session-history.js';
import { getCurrentState, getCurrentStateSchema, legacyGetCurrentStateSchema } from './state.js';
import { resumeSession, resumeSessionSchema } from './resume.js';
import { getSpanTree, getSpanTreeSchema, legacyGetSpanTreeSchema } from './spans.js';
import { getErrors, getErrorsSchema, legacyGetErrorsSchema } from './errors.js';
import {
  explainDecision,
  explainDecisionSchema,
  legacyExplainDecisionSchema,
} from './decisions.js';
import { getFlowGraph, getFlowGraphSchema, legacyGetFlowGraphSchema } from './flow.js';
import { sendMessage, sendMessageSchema } from './interaction.js';
import {
  listActiveSessions,
  listActiveSessionsSchema,
  session,
  sessionSchema,
} from './subscription.js';
import { docs, docsSchema } from './docs.js';
import { analyzeSession, analyzeSessionSchema, legacyAnalyzeSessionSchema } from './analysis.js';
import { harnessLogs, harnessLogsSchema } from './harness-logs.js';
import { diagnose, diagnoseSchema } from './diagnose.js';
import { platformProjects, platformProjectsSchema } from './platform-projects.js';
import { platformWorkflows, platformWorkflowsSchema } from './platform-workflows.js';
import { platformPipelines, platformPipelinesSchema } from './platform-pipelines.js';
import {
  platformIngestionPipelines,
  platformIngestionPipelinesSchema,
} from './platform-ingestion-pipelines.js';
import { platformAnalytics, platformAnalyticsSchema } from './platform-analytics.js';
import { platformAuthProfiles, platformAuthProfilesSchema } from './platform-auth-profiles.js';
import { platformIntegrations, platformIntegrationsSchema } from './platform-integrations.js';
import { platformMcpServers, platformMcpServersSchema } from './platform-mcp-servers.js';
import {
  platformAgents,
  platformAgentsSchema,
  legacyPlatformAgentsSchema,
} from './platform-agents.js';
import {
  legacyPlatformVersionsSchema,
  platformVersions,
  platformVersionsSchema,
} from './platform-versions.js';
import {
  platformFeedbackTemplates,
  platformFeedbackTemplatesSchema,
} from './platform-feedback-templates.js';
import { platformPromptLibrary, platformPromptLibrarySchema } from './platform-prompt-library.js';
import {
  platformExternalAgents,
  platformExternalAgentsSchema,
} from './platform-external-agents.js';
import { platformAlerts, platformAlertsSchema } from './platform-alerts.js';
import { platformOmnichannel, platformOmnichannelSchema } from './platform-omnichannel.js';
import {
  platformKnowledgeBases,
  platformKnowledgeBasesSchema,
} from './platform-knowledge-bases.js';
import { platformMemory, platformMemorySchema } from './platform-memory.js';
import { platformInbox, platformInboxSchema } from './platform-inbox.js';
import {
  platformBehaviorProfiles,
  platformBehaviorProfilesSchema,
} from './platform-behavior-profiles.js';
import { platformGuardrails, platformGuardrailsSchema } from './platform-guardrails.js';
import {
  platformInsightsGenerator,
  platformInsightsGeneratorSchema,
} from './platform-insights-generator.js';
import { platformDeployments, platformDeploymentsSchema } from './platform-deployments.js';
import { platformSdkChannels, platformSdkChannelsSchema } from './platform-sdk-channels.js';
import { platformTools, platformToolsSchema } from './platform-tools.js';
import { platformImportExport, platformImportExportSchema } from './platform-import-export.js';
import {
  platformValidatePackage,
  platformValidatePackageSchema,
} from './platform-validate-package.js';
import { platformPackageModel, platformPackageModelSchema } from './platform-package-model.js';
import { debugLintAbl, debugLintAblSchema } from './debug-lint-abl.js';
import {
  debugWhyTranscriptFailed,
  debugWhyTranscriptFailedSchema,
} from './debug-why-transcript-failed.js';
import {
  platformEvalPersonas,
  platformEvalPersonasSchema,
  platformEvalScenarios,
  platformEvalScenariosSchema,
  platformEvalEvaluators,
  platformEvalEvaluatorsSchema,
  platformEvalSets,
  platformEvalSetsSchema,
  legacyPlatformEvalSetsSchema,
  platformEvalRuns,
  platformEvalRunsSchema,
  legacyPlatformEvalRunsSchema,
} from './platform-evals.js';
import {
  legacyPlatformConfigSchema,
  platformConfig,
  platformConfigSchema,
} from './platform-config.js';
import { platformWorkspaces, platformWorkspacesSchema } from './platform-workspaces.js';
import {
  legacyPlatformArchSopSchema,
  platformArchSop,
  platformArchSopSchema,
} from './platform-arch-sop.js';
import {
  legacyPlatformArchAutoLoopSchema,
  platformArchAutoLoop,
  platformArchAutoLoopSchema,
} from './platform-arch-auto-loop.js';
import { agentTables, agentTablesSchema } from './agent-tables.js';
import {
  platformProjectBuilder,
  platformProjectBuilderSchema,
  platformProjectOperations,
  platformProjectOperationsSchema,
  PROJECT_BUILDER_OUTPUT_SCHEMA,
  PROJECT_BUILDER_TOOL_ANNOTATIONS,
  PROJECT_OPERATIONS_TOOL_ANNOTATIONS,
} from './platform-project-builder.js';

/**
 * Context passed to all tool handlers
 */
export interface DebugContext {
  wsClient: WebSocketClient;
  httpClient: HttpClient;
  sessionStore: SessionStore;
  traceStore: TraceStore;
  /** Dedicated Runtime transport ownership for MCP-created debug sessions. */
  sessionConnections?: SessionConnectionProvider;
  /** Authenticate using cascade: explicit token → stored credentials → device auth */
  authenticate: (options?: AuthOptions) => Promise<AuthResult>;
  /** Immutable provider registry supplied by the server/embedding application. */
  projectBuilderRegistry?: ProjectBuilderDomainRegistry;
  /** Narrow transport injection for embedding and real-protocol tests. */
  projectBuilderTransportDependencies?: ProjectBuilderStudioTransportDependencies;
}

/**
 * Tool definition
 */
export interface ToolDefinition {
  name: string;
  description: string;
  schema: z.ZodType<unknown>;
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
  annotations?: ToolAnnotations;
  handler: (args: unknown, ctx: DebugContext) => Promise<string | McpToolResult<object>>;
}

export type ToolDiscoveryProfile = 'legacy-v1' | 'current-v2';

/**
 * Stable, machine-readable portion of a published MCP tool contract.
 * Descriptions are intentionally excluded so copy edits do not masquerade as
 * schema compatibility changes; legacy-v1 still has a separate byte baseline.
 */
export interface PublishedToolContract {
  name: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations?: ToolAnnotations;
}

type Assert<T extends true> = T;
type _ProjectBuilderResultCompatibility = Assert<
  ProjectBuilderToolResult extends McpToolResult<object> ? true : false
>;

/**
 * All available tools
 */
export const tools: ToolDefinition[] = [
  {
    name: 'platform_connect',
    description:
      'Connect to the server WebSocket to start receiving traces. Call this first before using other Arch debug tools. ' +
      'Auth is automatic — stored credentials or device auth are tried in order. ' +
      'If device auth is needed, the tool returns a verification link, user code, and opaque pendingAuthId; approve the link, then call platform_connect again with the same serverUrl and pendingAuthId. ' +
      'Opening a browser on the MCP host is best-effort; the verification link is returned so remote/headless clients can open it themselves. ' +
      'Credentials are saved to the MCP-owned credential store for future sessions. ' +
      'If already connected and a new authToken is provided, the authenticated WebSocket is safely replaced before the token is committed. ' +
      'Changing environments while connected is rejected unless force=true is explicitly provided. ' +
      'Every successful response includes activeTarget identity and environment metadata; surface it to the user when context changes. ' +
      'If no serverUrl is given and AGENTS_URL is unset, ask the user which environment to connect to ' +
      '(production/dev/staging/qa) instead of guessing. ' +
      'If it fails, report the error as-is to the user. Do NOT try alternative approaches like REST calls.',
    schema: connectSchema,
    handler: connect as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_list_agents',
    description: 'List all available agents from the server. Returns agents grouped by domain.',
    schema: listAgentsSchema,
    handler: listAgents as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_load_agent',
    description:
      'Load an agent and create a debug session. Use the agentPath format "domain/name" (e.g., "hotel-booking/booking_agent").',
    schema: loadAgentSchema,
    handler: loadAgent as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_send_message',
    description: 'Send a message to the loaded agent and optionally wait for the response.',
    schema: sendMessageSchema,
    handler: sendMessage as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_traces',
    description:
      'Get and search trace events. Filter by type, agent, text, error, or session. ' +
      'With no search filters (text/agentName/hasError), returns recent live-buffer events. ' +
      'With search filters, searches across stored live events. Use source=historical with ' +
      'projectId and sessionId to query retained Runtime traces after a session ends.',
    schema: tracesSchema,
    handler: traces as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_session_history',
    description:
      'List durable historical Runtime sessions or read a bounded page of persisted trace events. ' +
      'Use this explicitly when live debug buffers are unavailable or historical analysis is requested. ' +
      'Runtime is authoritative; this tool performs one paginated request and does not retry, hydrate live stores, or silently fall back.',
    schema: sessionHistorySchema,
    inputSchema: SESSION_HISTORY_INPUT_SCHEMA,
    annotations: SESSION_HISTORY_TOOL_ANNOTATIONS,
    handler: sessionHistory,
  },
  {
    name: 'debug_resume_session',
    description:
      'Reattach an existing debug session to a fresh connection after a timeout or dropped ' +
      'transport, instead of loading the agent again and restarting the conversation from the ' +
      'entry agent. Runtime may rebuild the session under a new ID, which is reported as ' +
      'sessionIdChanged.',
    schema: resumeSessionSchema,
    handler: resumeSession as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_get_current_state',
    description:
      'Get live agent state including context, gather progress, flow state, and more. Use ' +
      'source=historical with projectId and sessionId for the persisted state of an ended session.',
    schema: getCurrentStateSchema,
    handler: getCurrentState as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_get_span_tree',
    description:
      'Get a hierarchical span tree showing execution flow. The default is live-buffer data; ' +
      'use source=historical with projectId and sessionId for retained Runtime traces.',
    schema: getSpanTreeSchema,
    handler: getSpanTree as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_get_errors',
    description:
      'Get errors, warnings, escalations, and constraint failures. The default is live-buffer ' +
      'data; use source=historical with projectId and sessionId for retained Runtime evidence.',
    schema: getErrorsSchema,
    handler: getErrors as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_explain_decision',
    description:
      'Get a detailed explanation of a decision event with surrounding context. The default is ' +
      'live data; use source=historical with projectId and sessionId for retained Runtime decisions.',
    schema: explainDecisionSchema,
    handler: explainDecision as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_get_flow_graph',
    description:
      'Get the execution graph for scripted, reasoning, or supervisor agents. The default is ' +
      'live session context; use source=historical with projectId and sessionId for persisted ' +
      'session/spec/trace context. Returns JSON or Mermaid format.',
    schema: getFlowGraphSchema,
    handler: getFlowGraph as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  // Session subscription tools (for observing UI-created sessions)
  {
    name: 'debug_list_active_sessions',
    description:
      'Live-only: list active sessions from the server that can be subscribed to. Use this to ' +
      'find currently running sessions created by the UI; use debug_session_history for ended sessions.',
    schema: listActiveSessionsSchema,
    handler: listActiveSessions as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_session',
    description:
      "Live-only: subscribe to or unsubscribe from an existing session's trace events. " +
      "Use action='subscribe' to start receiving traces (buffered + live), " +
      "or action='unsubscribe' to stop. Use debug_list_active_sessions to find session IDs.",
    schema: sessionSchema,
    handler: session as (args: unknown, ctx: DebugContext) => Promise<string>,
  },

  // Documentation tools
  {
    name: 'debug_docs',
    description: `Get or search Agent ABL documentation from the platform. Connect for the full Studio index; embedded MCP guidance remains available offline. Use topic mcp/project-build-playbook for the end-to-end project sequence, a topic for full content, a query to search, or neither to list available topics.`,
    schema: docsSchema,
    handler: docs as (args: unknown, ctx: DebugContext) => Promise<string>,
  },

  // Analysis tools
  {
    name: 'debug_analyze_session',
    description: `Get automated analysis and diagnostics for a session. Returns:
- Summary statistics (event counts, duration, LLM calls)
- Current state (step, collected fields, missing fields)
- Detected issues (loops, errors, constraint violations, tool failures)
- Suggestions for fixing problems

Use this as a starting point for debugging - it identifies common issues automatically. The default
source=live uses local buffers; use source=historical with projectId and sessionId for retained
Runtime analysis after the session ends. Historical results include evidence metadata.`,
    schema: analyzeSessionSchema,
    handler: analyzeSession as (args: unknown, ctx: DebugContext) => Promise<string>,
  },

  // Harness CI tools
  {
    name: 'debug_harness_logs',
    description: `Download and parse Harness CI execution logs. Returns parsed, readable log lines.

Use this to get full build/test failure logs beyond what an eval-run status summary includes.

Common usage:
- Get test failure details: stage_id="build_test", step_id="unit_tests" or "integration_tests"
- Get Docker build errors: stage_id="docker_search_ai", step_id="build_image"
- Get security scan failures: stage_id="docker_codetool_sandbox", step_id="trivy_scan"

Use the filter parameter to search for specific errors (e.g., "ECONNREFUSED|mongo|redis").
Requires HARNESS_API_KEY environment variable.`,
    schema: harnessLogsSchema,
    handler: harnessLogs as unknown as (args: unknown, ctx: DebugContext) => Promise<string>,
  },

  // Platform management tools
  {
    name: 'platform_project_builder',
    description:
      'Describe the domain-neutral project-building contract, inspect a provider, inspect authoritative live project dependencies/readiness, or plan work. Workflow is the first provider; future features use the same registry and envelope.',
    schema: platformProjectBuilderSchema,
    outputSchema: PROJECT_BUILDER_OUTPUT_SCHEMA,
    annotations: PROJECT_BUILDER_TOOL_ANNOTATIONS,
    handler: platformProjectBuilder as ToolDefinition['handler'],
  },
  {
    name: 'platform_project_builder_operations',
    description:
      'List, read, inspect, resume, cancel, grant, and execute durable project-building operations through a registered domain provider. Uses authoritative Studio state and attempt-bound governed actions.',
    schema: platformProjectOperationsSchema,
    outputSchema: PROJECT_BUILDER_OUTPUT_SCHEMA,
    annotations: PROJECT_OPERATIONS_TOOL_ANNOTATIONS,
    handler: platformProjectOperations as ToolDefinition['handler'],
  },
  {
    name: 'platform_projects',
    description:
      'Manage projects on the platform. Actions: list (all projects), get (by projectId), create (with name/description), update (modify name/description/entryAgentName by projectId), delete (by projectId).',
    schema: platformProjectsSchema,
    handler: platformProjects as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_workflows',
    description:
      'Manage node-based workflows end-to-end (Studio API → runtime). Actions: list, get, create, update, publish, execute, create_tool (expose a workflow as a ProjectTool for agent use), delete, list_versions, activate_version, deactivate_version (publish freezes a version; it is not live until activated), list_executions, get_execution (execute returns only an executionId, so poll the run here), approve_step (resolve a human node, which otherwise blocks the run), list_triggers, create_trigger, update_trigger, delete_trigger, fire_trigger and webhook_urls (triggers are managed through these dedicated trigger actions rather than workflow create/update). Create supports every node type: start, end, function, condition, loop, delay, integration, human, data_entry, agent, tool, api. Edge sourceHandle rules: "on_success" for start/function/agent/tool/integration/api/delay/data_entry (+"on_failure" when config.onFailureEnabled); "on_approve"/"on_reject" for human; each condition id + "else" for condition; "on_complete"/"on_failure" for loop.',
    schema: platformWorkflowsSchema,
    handler: platformWorkflows as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_pipelines',
    description:
      'Author and operate project durable pipelines, including graph nodes and analytics manifests. Actions: list, get, nodes, triggers, templates, clone_template, create, update, activate, deactivate, test, list_runs, get_run, cancel_run, delete; project_runs, run_health, compare_runs, run_detail, output_schema and query_output read project-scoped observability and custom output rows. This is distinct from platform_workflows and Knowledge Base ingestion pipelines. Inspect node/trigger catalogs, clone a template or create a draft, activate, run, then read the run until terminal. Test starts an asynchronous run.',
    schema: platformPipelinesSchema,
    handler: platformPipelines as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_ingestion_pipelines',
    description:
      'Manage SearchAI ingestion flows inside one project Knowledge Base. Actions: list, create, update, validate, test_selection, fallback_status, publish, reindex, delete. Create copies the default flow into a draft; update flows, validate, publish, then inspect document and KB health. Publishing changes future ingestion; reindex is a separate confirmed bulk action. This is distinct from durable analytics pipelines.',
    schema: platformIngestionPipelinesSchema,
    handler: platformIngestionPipelines as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_analytics',
    description:
      'Read authorized project analytics and Insights without generating data. Actions: report (metrics, events, sessions, session-metrics, cost-breakdown, generations, tables), insights (timeseries, outcomes, contained-cost), pipeline_report (summary, breakdown, timeseries, conversations for a supported built-in pipelineType), evaluated_conversations. Use knownSource on sessions, session-metrics, built-in pipeline reports, or evaluated_conversations when separating production, evaluation, and synthetic populations. Limit/offset apply only to paged reports. For custom pipeline output use platform_pipelines:output_schema and query_output.',
    schema: platformAnalyticsSchema,
    handler: platformAnalytics as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_arch_sop',
    description:
      'Drive Studio Arch SOP-build sessions and retrieve durable historical evidence through the Studio API. Actions: create_session, get_session, list_sessions, get_journal, get_transcript, get_audit_timeline, upload_file, send_message, review_clarification, continue, create_project, recover, cancel. Use list_sessions to find ended sessions, get_session/get_journal/get_transcript/get_audit_timeline to inspect them after they end, and review_clarification with the exact interactionId/category/stage from the current review card.',
    schema: platformArchSopSchema,
    handler: platformArchSop as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_arch_auto_loop',
    description:
      "Drive Arch Auto Loop repair workflows through the Studio API. Actions: list, create (body.approvalMode: autopilot applies verified fixes on its own, copilot applies only fixes classified low risk, advisor applies nothing without approval; omit to keep a resumed run's mode), get, list_proposals (repair proposals with gate results explaining blocked/rejected candidates), set_approval_mode (change a live run's mode without creating a run; autopilot/copilot need optimization:apply), execute_action, record_decision for project-scoped Auto Loop runs.",
    schema: platformArchAutoLoopSchema,
    handler: platformArchAutoLoop as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_auth_profiles',
    description:
      'Manage project auth profiles without placing raw secrets in MCP context. Actions: list, get, create metadata, update metadata, validate, revoke, delete, providers, integrations, oauth_initiate. Complete secret entry or OAuth consent through the secure Studio flow returned by the platform.',
    schema: platformAuthProfilesSchema,
    handler: platformAuthProfiles as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_integrations',
    description:
      'Manage connector/integration connections that bind a connector to an auth profile. Actions: list, get, create, update, test, delete. Use platform_auth_profiles first when the connection requires authentication.',
    schema: platformIntegrationsSchema,
    handler: platformIntegrations as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_mcp_servers',
    description:
      'Provision MCP servers and turn discovered server tools into project tools. Actions: list, get, create, update, delete, test_connection, authorize, grant_status, disconnect, discover_preview, discover_import, list_tools, test_tool. Authentication is referenced by authProfileId; raw credentials are never accepted.',
    schema: platformMcpServersSchema,
    handler: platformMcpServers as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_agents',
    description:
      'Manage agents within a project. Actions: list, get, create (direct Studio POST), edit_dsl (Studio ACL and expectedSourceHash guarded edit), get_prompt_ref (Studio readback of pinned library prompt), set_prompt_ref (Studio ACL-guarded pin or clear), save_dsl (legacy Runtime compatibility write without per-agent ACL or source-hash guard). Read the current hash before edit_dsl; use direct actions, not project import, for agent changes. A prompt pin needs a prompt/version in the same project and takes effect in a later version build. Compilation happens during version creation.',
    schema: platformAgentsSchema,
    handler: platformAgents as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_feedback_templates',
    description:
      'Manage project feedback templates directly through Studio. Actions: list, get, references, create, update, delete (confirm required). Create a template before using FEEDBACK_TEMPLATE: <exact name> inside an agent RICH_CONTENT: FEEDBACK block. Read references before rename or delete; referenced authored working copies are guarded. A template alone does not display feedback.',
    schema: platformFeedbackTemplatesSchema,
    handler: platformFeedbackTemplates as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_prompt_library',
    description:
      'Manage project Prompt Library directly through Studio. Actions: list, get, create, update, delete, list_versions, create_version, get_version, update_version, promote_version, archive_version, references, test, experiment. Create a draft version, optionally test against a configured tenant model (provider cost), promote, then use platform_agents:set_prompt_ref and get_prompt_ref to pin and verify an agent before publishing/deploying. Draft and active versions can be pinned; archived versions cannot. Read references before archive/delete; lifecycle conflicts can return 409. Do not use project import for a prompt or agent edit.',
    schema: platformPromptLibrarySchema,
    handler: platformPromptLibrary as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_external_agents',
    description:
      'Manage project External Agent Registry directly through Studio. Actions: list, get, create, update, delete (confirm required), test_connection. Use an accessible authProfileId for authenticated endpoints; inline credentials are not accepted. The registry name must match an agent HANDOFF TO target exactly. Create starts asynchronous card discovery, so test connection and then verify a deployed handoff. Do not use project import for a registry edit.',
    schema: platformExternalAgentsSchema,
    handler: platformExternalAgents as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_alerts',
    description:
      'Manage project alert rules directly through Studio. Actions: metrics, list, create, update, delete (confirm required), test, history. Discover a metricId by subject first, then create a catalog-driven rule with email or AuthProfile-backed webhook delivery. Test evaluates the current metric and wouldFire only; inspect history and real notification events separately. No legacy SQL fields or raw secrets.',
    schema: platformAlertsSchema,
    handler: platformAlerts as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_omnichannel',
    description:
      'Manage project omnichannel policy and signed-webhook mobile notification integrations through Studio. Actions: get_settings, update_settings, audit, list_mobile, get_mobile, put_mobile, delete_mobile, health_mobile, test_mobile, rotate_mobile. Runtime feature gate and project grants remain authoritative. Use AuthProfile IDs and expectedConfigVersion for mobile writes; no live-session join, contact identity or provider-channel provisioning. Read back policy and mobile health after changes.',
    schema: platformOmnichannelSchema,
    handler: platformOmnichannel as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_knowledge_bases',
    description:
      'Manage project Knowledge Bases through Studio SearchAI. Actions: list, create, get, update, delete, health, activity, rebuild, list_sources, create_source, add_text, list_documents, delete_source. Create makes a linked SearchAI index and tool; use searchIndexId to add text or sources, then check document and KB health before binding the tool to an agent. Creating a web source only configures it; it does not start a crawl. Rebuild/delete require confirmation. No project import.',
    schema: platformKnowledgeBasesSchema,
    handler: platformKnowledgeBases as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_memory',
    description:
      'List project persistent-memory declarations from authored agent DSL. Action: list_declarations. Author MEMORY and REMEMBER through platform_agents:edit_dsl, then publish and test runtime recall in an authorized session. The sandbox-only memory value bridge is intentionally unavailable to ordinary MCP project bearers.',
    schema: platformMemorySchema,
    handler: platformMemory as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_inbox',
    description:
      'Operate project human-task Inbox through Studio. Actions: list, get, responses, assign, claim, resolve, notify_again. A human workflow node creates the task; inspect state and assignee visibility, claim before resolve, choose the authored decision, then read back final state. resolve and notify_again require confirmation.',
    schema: platformInboxSchema,
    handler: platformInbox as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_behavior_profiles',
    description:
      'Manage project Behaviour Profiles directly through Studio. Actions: list, get, create, update, delete. Raw DSL or structured profile input is validated by Studio. Inspect usedByAgents before rename/delete; reference a profile in agent DSL and build a new version for deployment. No import.',
    schema: platformBehaviorProfilesSchema,
    handler: platformBehaviorProfiles as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_guardrails',
    description:
      'Manage project Guardrail policies and selected workspace providers. Actions: list_policies, get_policy, create_policy, update_policy, activate_policy, delete_policy, list_providers, provider_impact, select_provider, deselect_provider, update_scanners. Inspect provider catalog/impact and authored rules; Runtime validates rules and active-policy conflicts. Destructive/activation actions require confirmation; verify enforcement in a deployed agent.',
    schema: platformGuardrailsSchema,
    handler: platformGuardrails as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_insights_generator',
    description:
      'Operate entitlement-gated synthetic Insights Generator. Actions: info, dry_run, save. Dry run returns a preview token and configDigest without analytics writes. Save requires both with the exact config and confirm=true, and writes new ClickHouse sessions; use only on an isolated project and verify Insights readback. Never retry an ambiguous save automatically.',
    schema: platformInsightsGeneratorSchema,
    handler: platformInsightsGenerator as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_versions',
    description:
      'Manage immutable agent versions. Actions: list, get, publish (current draft with raw-DSL hash guard), qualifications, audit, and diff. Legacy create/version-promote return migration guidance without HTTP calls.',
    schema: platformVersionsSchema,
    handler: platformVersions as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_deployments',
    description:
      'Manage deployments with typed version manifests. Actions: list, get, create, promote, rollback, restore, and retire. Rollback/restore/retire require explicit confirmation; qualification bypass requires a reason and existing server permission.',
    schema: platformDeploymentsSchema,
    handler: platformDeployments as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_sdk_channels',
    description:
      'Manage the public SDK bootstrap surface. Actions: list_keys, create_key (raw public key returned once), list_channels, create_channel (binds a web/mobile/API channel to a key and deployment environment).',
    schema: platformSdkChannelsSchema,
    handler: platformSdkChannels as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_tools',
    description:
      'Manage tools within a project. Actions: list (paginated tools; use page and limit to retrieve later pages), get (tool detail), create (new tool), update (modify tool), delete (remove tool), test (execute tool test with input and optional timeoutMs). Note: tool CRUD routes through the Studio API.',
    schema: platformToolsSchema,
    handler: platformTools as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'agent_tables',
    description:
      'Manage Agent Tables within a project. Actions: availability, list, describe, create, update, migrate, delete, insert, query, get_row, update_row, delete_row, upsert, reveal. Use availability first to diagnose TABLE_UNAVAILABLE. Delete actions require confirm=true.',
    schema: agentTablesSchema,
    handler: agentTables as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_import_export',
    description:
      'Import and export projects. Actions: export_preview (metadata preview), export (full project export as file map + manifest), import_preview (dry-run import showing changes), import (apply import). Import actions accept data.files, files, or a local folder/.zip path.',
    schema: platformImportExportSchema,
    handler: platformImportExport as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_validate_package',
    description:
      'Validate a local project folder/.zip or file map using platform-owned compiler and design diagnostics. Use in ABL repair/eval loops; returns normalized issues with suggested fixes.',
    schema: platformValidatePackageSchema,
    handler: platformValidatePackage as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_package_model',
    description:
      'Show what the platform compiler sees in a local project package: agents, tools, handoffs, memory variables, behavior profile references, flow steps, and unresolved refs.',
    schema: platformPackageModelSchema,
    handler: platformPackageModel as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_lint_abl',
    description:
      'Run ABL design and repair lint checks for empty RESPOND values, empty finalize steps, undeclared handoff-condition variables, side-effect tool chains, and tool+text reasoning risks.',
    schema: debugLintAblSchema,
    handler: debugLintAbl as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_why_transcript_failed',
    description:
      'Given a transcript JSON and exported package folder/.zip or file map, correlate transcript failure symptoms with ABL file/line diagnoses such as finalize -> COMPLETE -> RESPOND: "".',
    schema: debugWhyTranscriptFailedSchema,
    handler: debugWhyTranscriptFailed as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'debug_diagnose_transcript',
    description:
      'Alias for debug_why_transcript_failed. Given transcript JSON plus project files, returns correlated ABL file/line diagnoses.',
    schema: debugWhyTranscriptFailedSchema,
    handler: debugWhyTranscriptFailed as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_eval_personas',
    description:
      'Manage eval personas through the mounted Studio API paths under /api/projects/:projectId/evals/personas. Actions: list, get, create, update, delete, templates, generate.',
    schema: platformEvalPersonasSchema,
    handler: platformEvalPersonas as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_eval_scenarios',
    description:
      'Manage eval scenarios through /api/projects/:projectId/evals/scenarios. Actions: list, get, create, update, delete, generate.',
    schema: platformEvalScenariosSchema,
    handler: platformEvalScenarios as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_eval_evaluators',
    description:
      'Manage eval evaluators through /api/projects/:projectId/evals/evaluators. Actions: list, get, create, update, delete, templates.',
    schema: platformEvalEvaluatorsSchema,
    handler: platformEvalEvaluators as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_eval_sets',
    description:
      'Manage eval sets and discover execution targets through Studio. Actions: list, get, create, update, delete, targets. Use target for Working copy, environment, deployment, or exact agent-version selection.',
    schema: platformEvalSetsSchema,
    handler: platformEvalSets as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_eval_runs',
    description:
      'Manage eval runs for ABL repair loops. Actions: list, get, create, update, start, cancel, status, heatmap, cases, compare, preflight, quick. Create accepts a typed target run override; get/status return the locked tested configuration.',
    schema: platformEvalRunsSchema,
    handler: platformEvalRuns as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_config',
    description:
      'Manage project configuration. Actions: get_settings (project settings), update_settings (modify settings), get_runtime_config (fresh project-effective Runtime configuration; agent DSL may further override agent-scoped settings), get_llm_config (LLM configuration), update_llm_config (modify LLM config).',
    schema: platformConfigSchema,
    handler: platformConfig as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
  {
    name: 'platform_workspaces',
    description:
      'Manage workspaces (tenants). Actions: list (all workspaces the user belongs to, with active flag), switch (atomically authorize and switch the authenticated socket, credentials, and subsequent calls), current (show active workspace decoded from JWT). Responses include activeTarget and contextVersion; surface the active environment/workspace to the user after a switch.',
    schema: platformWorkspacesSchema,
    handler: platformWorkspaces as (args: unknown, ctx: DebugContext) => Promise<string>,
  },

  // Diagnostic tools
  {
    name: 'debug_diagnose',
    description:
      'Run diagnostic analysis on an agent or session. Returns config, findings, and suggestions. ' +
      'Provide sessionId for session diagnostics or agentName for agent config diagnostics. ' +
      'Set configOnly=true to inspect only config (model chain, credentials, tools) without running full diagnostics.',
    schema: diagnoseSchema,
    handler: diagnose as (args: unknown, ctx: DebugContext) => Promise<string>,
  },
];

/** The exact tool names and order published by the legacy-v1 profile. */
export const LEGACY_TOOL_NAMES = [
  'platform_connect',
  'debug_list_agents',
  'debug_load_agent',
  'debug_send_message',
  'debug_traces',
  'debug_session_history',
  'debug_resume_session',
  'debug_get_current_state',
  'debug_get_span_tree',
  'debug_get_errors',
  'debug_explain_decision',
  'debug_get_flow_graph',
  'debug_list_active_sessions',
  'debug_session',
  'debug_docs',
  'debug_analyze_session',
  'debug_harness_logs',
  'platform_project_builder',
  'platform_project_builder_operations',
  'platform_projects',
  'platform_workflows',
  'platform_arch_sop',
  'platform_arch_auto_loop',
  'platform_auth_profiles',
  'platform_integrations',
  'platform_mcp_servers',
  'platform_agents',
  'platform_versions',
  'platform_deployments',
  'platform_sdk_channels',
  'platform_tools',
  'agent_tables',
  'platform_import_export',
  'platform_validate_package',
  'platform_package_model',
  'debug_lint_abl',
  'debug_why_transcript_failed',
  'debug_diagnose_transcript',
  'platform_eval_personas',
  'platform_eval_scenarios',
  'platform_eval_evaluators',
  'platform_eval_sets',
  'platform_eval_runs',
  'platform_config',
  'platform_workspaces',
  'debug_diagnose',
] as const;

const LEGACY_TOOL_OVERRIDES: Readonly<
  Partial<Record<string, Partial<Pick<ToolDefinition, 'description' | 'schema' | 'inputSchema'>>>>
> = {
  debug_list_agents: {
    schema: legacyListAgentsSchema,
  },
  debug_load_agent: {
    schema: legacyLoadAgentSchema,
  },
  platform_versions: {
    schema: legacyPlatformVersionsSchema,
  },
  debug_docs: {
    description: `Get or search Agent ABL documentation from the platform. Requires platform_connect first. Provide 'topic' for full content, 'query' to search, or neither to list all available topics.`,
    schema: docsSchema,
  },
  platform_agents: {
    description:
      'Manage agents within a project. Actions: list (all agents in project), get (agent details including DSL), save_dsl (update agent DSL). Compilation happens implicitly during version creation.',
    schema: legacyPlatformAgentsSchema,
  },
  debug_session_history: {
    description:
      'List or retrieve retained Runtime session history using the historical offset-based contract.',
    schema: legacySessionHistorySchema,
    inputSchema: LEGACY_SESSION_HISTORY_INPUT_SCHEMA,
  },
  platform_eval_sets: {
    description:
      'Manage eval sets through /api/projects/:projectId/evals/sets. Actions: list, get, create, update, delete.',
    schema: legacyPlatformEvalSetsSchema,
  },
  platform_eval_runs: {
    description:
      'Manage eval runs for ABL repair loops. Actions: list, get, create, update, start, cancel, status, heatmap, cases, compare, preflight, quick.',
    schema: legacyPlatformEvalRunsSchema,
  },
  platform_config: {
    description:
      'Manage project configuration. Actions: get_settings (project settings), update_settings (modify settings), get_llm_config (LLM configuration), update_llm_config (modify LLM config).',
    schema: legacyPlatformConfigSchema,
  },
  debug_analyze_session: {
    description: `Get automated analysis and diagnostics for a live session. Returns summary statistics, current state, detected issues, and suggestions. Historical Runtime-backed analysis is available in current-v2 with source=historical.`,
    schema: legacyAnalyzeSessionSchema,
  },
  debug_traces: {
    description:
      'Get and search live trace events. Historical Runtime-backed trace search is available in current-v2 with source=historical.',
    schema: legacyTracesSchema,
  },
  debug_get_current_state: {
    description:
      'Get current live agent state. Historical Runtime-backed state is available in current-v2 with source=historical.',
    schema: legacyGetCurrentStateSchema,
  },
  debug_get_errors: {
    description:
      'Get errors and warnings from a live session. Historical Runtime-backed errors are available in current-v2 with source=historical.',
    schema: legacyGetErrorsSchema,
  },
  debug_get_span_tree: {
    description:
      'Get a span tree for a live session. Historical Runtime-backed span reconstruction is available in current-v2 with source=historical.',
    schema: legacyGetSpanTreeSchema,
  },
  debug_explain_decision: {
    description:
      'Explain decisions from a live session. Historical Runtime-backed decision traces are available in current-v2 with source=historical.',
    schema: legacyExplainDecisionSchema,
  },
  debug_get_flow_graph: {
    description:
      'Get a flow graph for a live session. Historical Runtime-backed flow context is available in current-v2 with source=historical.',
    schema: legacyGetFlowGraphSchema,
  },
  platform_arch_sop: {
    description:
      'Drive Studio Arch SOP-build sessions through the Studio API. Actions: create_session, get_session, upload_file, send_message, continue, create_project, recover, cancel. Use create_session for SOP/onboarding or in-project Arch sessions, upload_file to upload SOP/source files, send_message to submit SOP-build instructions or fileRefs, and create_project when Arch is ready to materialize the generated project.',
    schema: legacyPlatformArchSopSchema,
  },
  platform_arch_auto_loop: {
    description:
      'Drive Arch Auto Loop repair workflows through the Studio API. Actions: list, create, get, execute_action, record_decision for project-scoped Auto Loop runs.',
    schema: legacyPlatformArchAutoLoopSchema,
  },
};

/**
 * Historical discovery is an explicit compatibility profile, not a second
 * implementation. It reuses the current handlers while freezing the old
 * published schemas and descriptions for existing MCP clients.
 */
export const legacyTools: ToolDefinition[] = LEGACY_TOOL_NAMES.map((name) => {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Legacy MCP tool is missing from the current registry: ${name}`);
  return {
    ...tool,
    ...(LEGACY_TOOL_OVERRIDES[name] ?? {}),
  };
});

export function getTools(profile: ToolDiscoveryProfile = 'current-v2'): ToolDefinition[] {
  return profile === 'legacy-v1' ? legacyTools : tools;
}

/**
 * Get a tool by name
 */
export function getTool(
  name: string,
  profile: ToolDiscoveryProfile = 'current-v2',
): ToolDefinition | undefined {
  return getTools(profile).find((t) => t.name === name);
}

/** Return the versioned, per-tool contract surface published through MCP. */
export function getToolContracts(
  profile: ToolDiscoveryProfile = 'current-v2',
): PublishedToolContract[] {
  return getTools(profile).map((tool) => ({
    name: tool.name,
    inputSchema: effectiveInputSchema(tool),
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  }));
}

/**
 * Convert Zod schema to JSON Schema for MCP
 */
export function zodToJsonSchema(schema: z.ZodType<unknown>): Record<string, unknown> {
  // Simple conversion - handle common types
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, value] of Object.entries(shape)) {
      const zodValue = value as z.ZodType<unknown>;
      properties[key] = zodTypeToJsonSchema(zodValue);

      // Check if required (not optional)
      if (!(zodValue instanceof z.ZodOptional) && !(zodValue instanceof z.ZodDefault)) {
        required.push(key);
      }
    }

    return {
      type: 'object',
      properties,
      required: required.length > 0 ? required : undefined,
    };
  }

  if (schema instanceof z.ZodDiscriminatedUnion) {
    const options = schema.options as z.ZodType<unknown>[];
    return {
      type: 'object',
      oneOf: options.map((option) => zodToJsonSchema(option)),
    };
  }

  if (schema instanceof z.ZodUnion) {
    const options = schema.options as z.ZodType<unknown>[];
    return { anyOf: options.map((option) => zodTypeToJsonSchema(option)) };
  }

  return { type: 'object' };
}

/** The exact input schema published through MCP discovery. */
export function effectiveInputSchema(tool: ToolDefinition): JsonSchema {
  return tool.inputSchema ?? zodToJsonSchema(tool.schema);
}

function zodTypeToJsonSchema(schema: z.ZodType<unknown>): Record<string, unknown> {
  // Unwrap optional/default/nullable recursively until we get to the base type.
  //
  // ZodNullable must be unwrapped here or it matches none of the type branches below and falls
  // through to the terminal `type: 'string'`, which advertised every nullable field — including
  // object and record fields — to MCP clients as a string (ABLP-4691). Nullability is carried out
  // of the loop and re-applied as an explicit null branch so the published schema stays truthful.
  let innerSchema = schema;
  let nullable = false;

  while (true) {
    if (innerSchema instanceof z.ZodOptional) {
      innerSchema = innerSchema.unwrap();
    } else if (innerSchema instanceof z.ZodDefault) {
      innerSchema = innerSchema._def.innerType;
    } else if (innerSchema instanceof z.ZodNullable) {
      nullable = true;
      innerSchema = innerSchema.unwrap();
    } else {
      break;
    }
  }

  const description = (schema as z.ZodType<unknown> & { _def: { description?: string } })._def
    ?.description;

  const base: Record<string, unknown> = {};
  if (description) {
    base.description = description;
  }

  const resolved = describeZodType(innerSchema);
  // Keep the description at the top level rather than inside a branch, so a nullable field reads
  // the same way to a client as a non-nullable one.
  return nullable ? { ...base, anyOf: [resolved, { type: 'null' }] } : { ...base, ...resolved };
}

/** The non-nullable shape of one zod type. Callers own description and nullability. */
function describeZodType(innerSchema: z.ZodType<unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = {};

  if (innerSchema instanceof z.ZodString) {
    return { ...base, type: 'string' };
  }
  if (innerSchema instanceof z.ZodNumber) {
    return { ...base, type: 'number' };
  }
  if (innerSchema instanceof z.ZodBoolean) {
    return { ...base, type: 'boolean' };
  }
  if (innerSchema instanceof z.ZodArray) {
    return {
      ...base,
      type: 'array',
      items: zodTypeToJsonSchema(innerSchema.element),
    };
  }
  if (innerSchema instanceof z.ZodEnum) {
    return {
      ...base,
      type: 'string',
      enum: innerSchema.options,
    };
  }
  if (innerSchema instanceof z.ZodLiteral) {
    const value = innerSchema.value;
    return {
      ...base,
      const: value,
      type: value === null ? 'null' : typeof value,
    };
  }
  if (innerSchema instanceof z.ZodDiscriminatedUnion) {
    const options = innerSchema.options as z.ZodType<unknown>[];
    return {
      ...base,
      type: 'object',
      oneOf: options.map((option) => zodToJsonSchema(option)),
    };
  }
  if (innerSchema instanceof z.ZodUnion) {
    const options = innerSchema.options as z.ZodType<unknown>[];
    return {
      ...base,
      anyOf: options.map((option) => zodTypeToJsonSchema(option)),
    };
  }
  if (innerSchema instanceof z.ZodObject) {
    return { ...base, ...zodToJsonSchema(innerSchema) };
  }
  if (innerSchema instanceof z.ZodRecord) {
    return {
      ...base,
      type: 'object',
      additionalProperties: zodTypeToJsonSchema(innerSchema._def.valueType),
    };
  }

  return { ...base, type: 'string' };
}
