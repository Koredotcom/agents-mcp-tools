import {
  effectiveInputSchema,
  LEGACY_TOOL_NAMES,
  tools,
  type ToolDefinition,
} from '../tools/index.js';
import { getArchCapabilityForTool } from '../tools/persona.js';
import { createWorkflowDomainProvider } from '../project-building/domains/workflow.js';
import {
  ARCH_KNOWLEDGE_LIMITS,
  ARCH_KNOWLEDGE_SCHEMA_VERSION,
  type ArchKnowledgeCatalog,
  type FeatureDependency,
  type FeatureKnowledge,
  type OperationKnowledge,
  type OperationEvidenceLevel,
  type OperationSafety,
  type OperationScope,
  type ToolKnowledge,
} from './contracts.js';
import {
  OPERATION_CONFIDENCE_EVIDENCE,
  OPERATION_EVIDENCE_LEVEL_BY_OPERATION,
} from './confidence-evidence.js';
import {
  MUTATION_VERIFICATION_GUIDANCE,
  verificationGuidanceForOperation,
} from './verification-guidance.js';

interface FeatureDefinition {
  readonly title: string;
  readonly summary: string;
}

interface ToolSemantics {
  readonly featureId: keyof typeof FEATURE_DEFINITIONS;
  readonly scope: OperationScope;
  readonly requires?: readonly (keyof typeof FEATURE_DEFINITIONS)[];
  readonly limitations?: readonly string[];
}

type SafetyRules = Readonly<Record<OperationSafety, readonly string[]>>;

const FEATURE_DEFINITIONS = Object.freeze({
  'connection-context': {
    title: 'Connection and workspace context',
    summary: 'Authenticate, select an environment, and maintain the active workspace context.',
  },
  'live-agent-debug': {
    title: 'Live agent debugging',
    summary: 'Load agents, exchange messages, subscribe to sessions, and inspect live execution.',
  },
  'durable-observability': {
    title: 'Durable observability',
    summary: 'Inspect retained session history and produce bounded diagnostics.',
  },
  'documentation-ci': {
    title: 'Documentation and CI evidence',
    summary: 'Read public documentation and CI harness evidence.',
  },
  'governed-project-building': {
    title: 'Governed project building',
    summary: 'Discover authoritative domains, dependencies, readiness, and durable operations.',
  },
  'project-lifecycle': {
    title: 'Project lifecycle',
    summary: 'Create, inspect, update, list, and remove Agent Platform projects.',
  },
  'workflow-authoring': {
    title: 'Workflow authoring',
    summary: 'Create, validate, publish, execute, and expose workflows as tools.',
  },
  'durable-pipeline-authoring': {
    title: 'Durable project pipelines',
    summary:
      'Discover node and trigger contracts, create project pipelines, activate and inspect runs, including analytics manifests.',
  },
  'ingestion-pipeline-authoring': {
    title: 'Knowledge Base ingestion pipelines',
    summary:
      'Customize, validate, publish, and reindex SearchAI ingestion flows for a project Knowledge Base.',
  },
  'analytics-reading': {
    title: 'Project analytics',
    summary:
      'Read project metrics, sessions, Insights, and pipeline analytics with explicit population filters.',
  },
  'arch-automation': {
    title: 'Arch automation',
    summary: 'Run staged SOP and autonomous project-repair operations.',
  },
  'credentials-connectors': {
    title: 'Credentials and connectors',
    summary: 'Manage auth profiles, integrations, and MCP servers through opaque references.',
  },
  'agent-tool-authoring': {
    title: 'Agent and tool authoring',
    summary: 'Manage agent DSL, project tools, tables, and project configuration.',
  },
  'feedback-template-authoring': {
    title: 'Feedback template authoring',
    summary:
      'Create and maintain project feedback templates, inspect references, and link their exact names from agent DSL.',
  },
  'prompt-library-authoring': {
    title: 'Prompt Library authoring',
    summary:
      'Create project prompts and versions, compare and promote them, inspect references, and pin a version to an agent.',
  },
  'external-agent-registry': {
    title: 'External agent registry',
    summary:
      'Register project A2A agents, maintain endpoint and opaque authentication references, and test connectivity.',
  },
  'alert-authoring': {
    title: 'Alert authoring',
    summary:
      'Discover metrics, manage project alert rules, inspect evaluation history, and test a rule without delivering notifications.',
  },
  'omnichannel-authoring': {
    title: 'Omnichannel authoring',
    summary:
      'Manage project channel settings and signed mobile webhook integrations with health, test, and credential rotation.',
  },
  'knowledge-base-authoring': {
    title: 'Knowledge Base authoring',
    summary:
      'Create project Knowledge Bases and linked sources; inspect ingestion and bind the generated SearchAI tool to agents.',
  },
  'memory-authoring': {
    title: 'Memory authoring',
    summary: 'Inspect project memory declarations and author persistent memory rules in agent DSL.',
  },
  'inbox-operations': {
    title: 'Inbox operations',
    summary: 'Inspect and resolve authorized project human tasks produced by agents and workflows.',
  },
  'behavior-profile-authoring': {
    title: 'Behaviour Profile authoring',
    summary: 'Manage project profiles and their agent references.',
  },
  'guardrail-authoring': {
    title: 'Guardrail authoring',
    summary:
      'Manage project policies and selected workspace providers, then verify runtime enforcement.',
  },
  'insights-generation': {
    title: 'Insights Generator',
    summary:
      'Preview and explicitly save entitlement-gated synthetic analytics in an isolated project.',
  },
  'release-delivery': {
    title: 'Release and delivery',
    summary: 'Create versions, qualify and deploy manifests, and configure SDK channels.',
  },
  'portability-repair': {
    title: 'Portability and repair',
    summary: 'Import, export, validate, model, lint, and diagnose project packages.',
  },
  evaluations: {
    title: 'Evaluations',
    summary: 'Manage personas, scenarios, evaluators, sets, runs, and evaluation evidence.',
  },
} satisfies Record<string, FeatureDefinition>);

const FEATURE_DEPENDENCIES = Object.freeze([
  dependency(
    'live-agent-debug',
    'connection-context',
    'requires',
    'code-corroborated',
    'Live WebSocket tools require an authenticated connection.',
    evidence('handler', 'debug_load_agent', 'invoke'),
  ),
  dependency(
    'durable-observability',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Historical session reads are project scoped.',
    evidence('handler', 'debug_session_history', 'list'),
  ),
  dependency(
    'governed-project-building',
    'project-lifecycle',
    'requires',
    'authoritative-live',
    'Live dependency reports resolve an authorized project.',
    evidence('protocol-test', 'platform_project_builder_operations', 'dependency_report'),
  ),
  dependency(
    'workflow-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Workflow routes are project scoped.',
    evidence('handler', 'platform_workflows', 'list'),
  ),
  dependency(
    'workflow-authoring',
    'credentials-connectors',
    'optional',
    'authoritative-live',
    'Workflow tool bindings may consume auth profiles and integrations.',
    evidence('protocol-test', 'platform_project_builder_operations', 'dependency_report'),
  ),
  dependency(
    'arch-automation',
    'governed-project-building',
    'consumes',
    'code-corroborated',
    'Arch automation consumes staged project-building operations.',
    evidence('handler', 'platform_arch_sop', 'create_project'),
  ),
  dependency(
    'credentials-connectors',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Integration and MCP server resources are project scoped.',
    evidence('handler', 'platform_integrations', 'list'),
  ),
  dependency(
    'agent-tool-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Agent, tool, table, and configuration resources are project scoped.',
    evidence('handler', 'platform_agents', 'list'),
  ),
  dependency(
    'agent-tool-authoring',
    'credentials-connectors',
    'optional',
    'authoritative-live',
    'Project tools may bind integrations or imported MCP tools.',
    evidence('protocol-test', 'platform_project_builder_operations', 'dependency_report'),
  ),
  dependency(
    'feedback-template-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Feedback templates are project-scoped resources.',
    evidence('handler', 'platform_feedback_templates', 'list'),
  ),
  dependency(
    'agent-tool-authoring',
    'feedback-template-authoring',
    'optional',
    'code-corroborated',
    'Only agents with FEEDBACK_TEMPLATE in a RICH_CONTENT: FEEDBACK block depend on a same-project template with that exact name.',
    evidence('handler', 'platform_feedback_templates', 'references'),
  ),
  dependency(
    'prompt-library-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Prompt Library items and versions are project-scoped resources.',
    evidence('handler', 'platform_prompt_library', 'list'),
  ),
  dependency(
    'agent-tool-authoring',
    'prompt-library-authoring',
    'optional',
    'code-corroborated',
    'Only agents pinned to a Prompt Library version depend on it; Studio resolves the version and source hash.',
    evidence('handler', 'platform_agents', 'set_prompt_ref'),
  ),
  dependency(
    'external-agent-registry',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'External agent entries are project scoped.',
    evidence('handler', 'platform_external_agents', 'list'),
  ),
  dependency(
    'external-agent-registry',
    'credentials-connectors',
    'optional',
    'code-corroborated',
    'Authenticated external agents use an opaque auth profile reference, never an inline secret.',
    evidence('handler', 'platform_external_agents', 'create'),
  ),
  dependency(
    'agent-tool-authoring',
    'external-agent-registry',
    'optional',
    'code-corroborated',
    'Agent transfer to a registered external agent requires a reachable registry entry and separate handoff configuration.',
    evidence('handler', 'platform_external_agents', 'test_connection'),
  ),
  dependency(
    'alert-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Alert metrics, rules, and history are project scoped.',
    evidence('handler', 'platform_alerts', 'list'),
  ),
  dependency(
    'alert-authoring',
    'credentials-connectors',
    'optional',
    'code-corroborated',
    'Webhook delivery can use a configured credential reference; a rule test evaluates the metric without sending a notification.',
    evidence('handler', 'platform_alerts', 'test'),
  ),
  dependency(
    'omnichannel-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Omnichannel settings and mobile integrations are project scoped.',
    evidence('handler', 'platform_omnichannel', 'get_settings'),
  ),
  dependency(
    'omnichannel-authoring',
    'credentials-connectors',
    'optional',
    'code-corroborated',
    'Signed mobile webhook integrations use an opaque auth profile reference.',
    evidence('handler', 'platform_omnichannel', 'put_mobile'),
  ),
  dependency(
    'omnichannel-authoring',
    'release-delivery',
    'optional',
    'code-corroborated',
    'SDK channel keys and deployment are separate prerequisites for serving a built agent through a client channel.',
    evidence('handler', 'platform_sdk_channels', 'create_channel'),
  ),
  dependency(
    'knowledge-base-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Knowledge Bases and linked SearchAI indexes are project-scoped.',
    evidence('handler', 'platform_knowledge_bases', 'create'),
  ),
  dependency(
    'durable-pipeline-authoring',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Durable pipeline definitions and runs are project scoped.',
    evidence('handler', 'platform_pipelines', 'list'),
  ),
  dependency(
    'ingestion-pipeline-authoring',
    'knowledge-base-authoring',
    'requires',
    'code-corroborated',
    'An ingestion pipeline belongs to an existing Knowledge Base.',
    evidence('handler', 'platform_ingestion_pipelines', 'list'),
  ),
  dependency(
    'analytics-reading',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Analytics queries require project read authorization and a bounded population.',
    evidence('handler', 'platform_analytics', 'report'),
  ),
  dependency(
    'analytics-reading',
    'durable-pipeline-authoring',
    'optional',
    'code-corroborated',
    'Custom pipeline analytics require an activated analytics manifest and produced output.',
    evidence('handler', 'platform_pipelines', 'activate'),
  ),
  dependency(
    'agent-tool-authoring',
    'knowledge-base-authoring',
    'optional',
    'code-corroborated',
    'An agent must bind the generated SearchAI tool to use indexed Knowledge Base content.',
    evidence('handler', 'platform_knowledge_bases', 'get'),
  ),
  dependency(
    'memory-authoring',
    'agent-tool-authoring',
    'requires',
    'code-corroborated',
    'Memory declarations and REMEMBER rules live in authored agent DSL.',
    evidence('handler', 'platform_memory', 'list_declarations'),
  ),
  dependency(
    'inbox-operations',
    'workflow-authoring',
    'optional',
    'code-corroborated',
    'Human workflow nodes may create Inbox tasks that can be claimed and resolved.',
    evidence('handler', 'platform_inbox', 'list'),
  ),
  dependency(
    'behavior-profile-authoring',
    'agent-tool-authoring',
    'optional',
    'code-corroborated',
    'Agents can reference a project Behaviour Profile; a new version carries later edits.',
    evidence('handler', 'platform_behavior_profiles', 'get'),
  ),
  dependency(
    'guardrail-authoring',
    'release-delivery',
    'optional',
    'code-corroborated',
    'Active policies and provider selection must be verified against deployed agent behavior.',
    evidence('handler', 'platform_guardrails', 'list_policies'),
  ),
  dependency(
    'insights-generation',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Synthetic analytics are written into an entitled project.',
    evidence('handler', 'platform_insights_generator', 'info'),
  ),
  dependency(
    'release-delivery',
    'agent-tool-authoring',
    'requires',
    'code-corroborated',
    'Version manifests capture authored agent/tool configuration.',
    evidence('handler', 'platform_versions', 'publish'),
  ),
  dependency(
    'release-delivery',
    'workflow-authoring',
    'optional',
    'code-corroborated',
    'Deployment manifests may include a workflow version.',
    evidence('handler', 'platform_deployments', 'create'),
  ),
  dependency(
    'portability-repair',
    'project-lifecycle',
    'optional',
    'code-corroborated',
    'Import preview and apply target a project; local validation can run without one.',
    evidence('handler', 'platform_import_export', 'import_preview'),
  ),
  dependency(
    'evaluations',
    'project-lifecycle',
    'requires',
    'code-corroborated',
    'Evaluation assets and runs are project scoped.',
    evidence('handler', 'platform_eval_runs', 'list'),
  ),
  dependency(
    'evaluations',
    'release-delivery',
    'optional',
    'code-corroborated',
    'Evaluation preflight and runs may validate deployable versions.',
    evidence('handler', 'platform_eval_runs', 'preflight'),
  ),
] satisfies readonly FeatureDependency[]);

const TOOL_SEMANTICS = Object.freeze({
  platform_connect: semantics('connection-context', 'global'),
  platform_workspaces: semantics('connection-context', 'workspace'),
  debug_list_agents: semantics('live-agent-debug', 'global', { requires: ['connection-context'] }),
  debug_load_agent: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_send_message: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_traces: semantics('live-agent-debug', 'operation', { requires: ['connection-context'] }),
  debug_resume_session: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_get_current_state: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_get_span_tree: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_get_errors: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_explain_decision: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_get_flow_graph: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_list_active_sessions: semantics('live-agent-debug', 'global', {
    requires: ['connection-context'],
  }),
  debug_session: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_analyze_session: semantics('live-agent-debug', 'operation', {
    requires: ['connection-context'],
  }),
  debug_session_history: semantics('durable-observability', 'project'),
  debug_diagnose: semantics('durable-observability', 'operation'),
  debug_docs: semantics('documentation-ci', 'global'),
  debug_harness_logs: semantics('documentation-ci', 'project'),
  platform_project_builder: semantics('governed-project-building', 'project'),
  platform_project_builder_operations: semantics('governed-project-building', 'operation'),
  platform_projects: semantics('project-lifecycle', 'tenant'),
  platform_workflows: semantics('workflow-authoring', 'project'),
  platform_pipelines: semantics('durable-pipeline-authoring', 'project', {
    limitations: [
      'A successful test starts a run; inspect terminal run state. Analytics manifest registration occurs on activation.',
    ],
  }),
  platform_ingestion_pipelines: semantics('ingestion-pipeline-authoring', 'project', {
    limitations: [
      'Publishing affects future ingestion. Reindex is a separate bulk operation; inspect KB document health afterward.',
    ],
  }),
  platform_analytics: semantics('analytics-reading', 'project', {
    limitations: [
      'pipeline_report supports the Runtime built-in pipeline types only. Custom pipeline output uses platform_pipelines:output_schema and query_output. Choose knownSource to separate production, evaluation and synthetic populations.',
    ],
  }),
  platform_arch_sop: semantics('arch-automation', 'operation'),
  platform_arch_auto_loop: semantics('arch-automation', 'operation'),
  platform_auth_profiles: semantics('credentials-connectors', 'project', {
    limitations: ['Never pass raw secrets outside dedicated secret-collection flows.'],
  }),
  platform_integrations: semantics('credentials-connectors', 'project'),
  platform_mcp_servers: semantics('credentials-connectors', 'project'),
  platform_agents: semantics('agent-tool-authoring', 'project'),
  platform_feedback_templates: semantics('feedback-template-authoring', 'project', {
    limitations: [
      'A template alone does not display feedback; attach its exact name in agent DSL and build with project context. Reference lookup covers authored working copies, not every published version.',
    ],
  }),
  platform_prompt_library: semantics('prompt-library-authoring', 'project', {
    limitations: [
      'A prompt does not change an agent until a version is pinned with platform_agents:set_prompt_ref and a new agent version is built. Test/experiment calls may incur provider cost.',
    ],
  }),
  platform_external_agents: semantics('external-agent-registry', 'project', {
    limitations: [
      'Creation starts asynchronous discovery. Test connectivity and configure live transfer separately; do not send inline credentials.',
    ],
  }),
  platform_alerts: semantics('alert-authoring', 'project', {
    limitations: [
      'Only catalog metric IDs and typed destinations are accepted. A rule test evaluates its metric but does not deliver a notification.',
    ],
  }),
  platform_omnichannel: semantics('omnichannel-authoring', 'project', {
    limitations: [
      'A settings read may return effective defaults when no document exists. Mobile webhook health/test do not prove a live client conversation; SDK and provider channels are separate.',
    ],
  }),
  platform_knowledge_bases: semantics('knowledge-base-authoring', 'project', {
    limitations: [
      'Creation provisions a linked index/tool but does not prove source ingestion or agent retrieval; inspect health and test after deployment.',
    ],
  }),
  platform_memory: semantics('memory-authoring', 'project', {
    limitations: [
      'Only declarations are exposed. Sandbox-authorized memory values cannot be read or changed with an MCP project bearer.',
    ],
  }),
  platform_inbox: semantics('inbox-operations', 'project', {
    limitations: [
      'Tasks are caller-visible under project and assignee permissions; resolution must use the authored decision.',
    ],
  }),
  platform_behavior_profiles: semantics('behavior-profile-authoring', 'project', {
    limitations: [
      'Studio guards authored agent references; inspect published versions separately before destructive changes.',
    ],
  }),
  platform_guardrails: semantics('guardrail-authoring', 'project', {
    limitations: [
      'Policy creation and provider selection do not prove enforcement. Verify the active policy in a deployed agent.',
    ],
  }),
  platform_insights_generator: semantics('insights-generation', 'project', {
    limitations: [
      'Save writes new synthetic analytics and may partially succeed; never retry an ambiguous write automatically.',
    ],
  }),
  platform_tools: semantics('agent-tool-authoring', 'project'),
  agent_tables: semantics('agent-tool-authoring', 'project'),
  platform_config: semantics('agent-tool-authoring', 'project'),
  platform_versions: semantics('release-delivery', 'project'),
  platform_deployments: semantics('release-delivery', 'project'),
  platform_sdk_channels: semantics('release-delivery', 'project'),
  platform_import_export: semantics('portability-repair', 'project'),
  platform_validate_package: semantics('portability-repair', 'project'),
  platform_package_model: semantics('portability-repair', 'global'),
  debug_lint_abl: semantics('portability-repair', 'global'),
  debug_why_transcript_failed: semantics('portability-repair', 'global'),
  debug_diagnose_transcript: semantics('portability-repair', 'global'),
  platform_eval_personas: semantics('evaluations', 'project'),
  platform_eval_scenarios: semantics('evaluations', 'project'),
  platform_eval_evaluators: semantics('evaluations', 'project'),
  platform_eval_sets: semantics('evaluations', 'project'),
  platform_eval_runs: semantics('evaluations', 'project'),
} satisfies Record<string, ToolSemantics>);

const TOOL_OPERATION_SAFETY = Object.freeze({
  platform_connect: rules([], [], ['invoke']),
  debug_list_agents: rules(['invoke']),
  debug_load_agent: rules([], ['invoke']),
  debug_send_message: rules([], ['invoke']),
  debug_traces: rules(['invoke']),
  debug_session_history: rules(['list', 'get']),
  debug_resume_session: rules([], ['invoke']),
  debug_get_current_state: rules(['invoke']),
  debug_get_span_tree: rules(['invoke']),
  debug_get_errors: rules(['invoke']),
  debug_explain_decision: rules(['invoke']),
  debug_get_flow_graph: rules(['invoke']),
  debug_list_active_sessions: rules(['invoke']),
  debug_session: rules([], [], ['subscribe', 'unsubscribe']),
  debug_docs: rules(['invoke']),
  debug_analyze_session: rules(['invoke']),
  debug_harness_logs: rules(['invoke']),
  debug_diagnose: rules(['invoke']),
  platform_project_builder: projectBuilderRules(['describe', 'inspect', 'plan']),
  platform_project_builder_operations: projectBuilderRules([
    'list',
    'read',
    'dependency_report',
    'readiness_report',
    'resume',
    'cancel',
    'create_confirmation_grant',
    'execute_action',
  ]),
  platform_projects: rules(['list', 'get'], ['create', 'update'], [], [], ['delete']),
  platform_workflows: rules(
    [
      'list',
      'get',
      'list_versions',
      'list_executions',
      'get_execution',
      'list_human_tasks',
      'list_triggers',
      'webhook_urls',
    ],
    [
      'create',
      'update',
      'execute',
      'create_tool',
      'activate_version',
      'deactivate_version',
      'approve_step',
      'resolve_human_task',
      'create_trigger',
      'update_trigger',
      'fire_trigger',
    ],
    [],
    ['publish'],
    ['delete', 'delete_trigger'],
  ),
  platform_pipelines: rules(
    [
      'list',
      'get',
      'nodes',
      'triggers',
      'templates',
      'list_runs',
      'get_run',
      'project_runs',
      'run_health',
      'compare_runs',
      'run_detail',
      'output_schema',
      'query_output',
    ],
    ['create', 'clone_template', 'update'],
    [],
    ['test', 'activate', 'deactivate'],
    ['cancel_run', 'delete'],
  ),
  platform_ingestion_pipelines: rules(
    ['list', 'fallback_status'],
    ['create', 'update'],
    [],
    ['validate', 'test_selection', 'publish', 'reindex'],
    ['delete'],
  ),
  platform_analytics: rules(['report', 'insights', 'pipeline_report', 'evaluated_conversations']),
  platform_arch_sop: rules(
    ['get_session', 'list_sessions', 'get_journal', 'get_transcript', 'get_audit_timeline'],
    [
      'create_session',
      'upload_file',
      'send_message',
      'review_clarification',
      'continue',
      'create_project',
      'recover',
    ],
    [],
    [],
    ['cancel'],
  ),
  platform_arch_auto_loop: rules(
    ['list', 'get', 'list_proposals'],
    ['create', 'set_approval_mode', 'record_decision'],
    [],
    ['execute_action'],
  ),
  platform_auth_profiles: rules(
    ['list', 'get', 'providers', 'integrations'],
    ['create', 'update', 'oauth_initiate'],
    [],
    ['validate'],
    ['revoke', 'delete'],
  ),
  platform_integrations: rules(['list', 'get'], ['create', 'update'], [], ['test'], ['delete']),
  platform_mcp_servers: rules(
    ['list', 'get', 'grant_status', 'list_tools'],
    ['create', 'update', 'authorize', 'discover_import'],
    [],
    ['test_connection', 'discover_preview', 'test_tool'],
    ['delete', 'disconnect'],
  ),
  platform_agents: rules(
    ['list', 'get', 'get_prompt_ref'],
    ['create', 'save_dsl', 'edit_dsl', 'set_prompt_ref'],
  ),
  platform_feedback_templates: rules(
    ['list', 'get', 'references'],
    ['create', 'update'],
    [],
    [],
    ['delete'],
  ),
  platform_prompt_library: rules(
    ['list', 'get', 'list_versions', 'get_version', 'references'],
    ['create', 'update', 'create_version', 'update_version', 'promote_version'],
    [],
    ['test', 'experiment'],
    ['delete', 'archive_version'],
  ),
  platform_external_agents: rules(
    ['list', 'get'],
    ['create', 'update'],
    [],
    ['test_connection'],
    ['delete'],
  ),
  platform_alerts: rules(
    ['metrics', 'list', 'history'],
    ['create', 'update'],
    [],
    ['test'],
    ['delete'],
  ),
  platform_omnichannel: rules(
    ['get_settings', 'audit', 'list_mobile', 'get_mobile', 'health_mobile'],
    ['update_settings', 'put_mobile'],
    [],
    ['test_mobile'],
    ['delete_mobile', 'rotate_mobile'],
  ),
  platform_knowledge_bases: rules(
    ['list', 'get', 'health', 'activity', 'list_sources', 'list_documents'],
    ['create', 'update', 'create_source', 'add_text'],
    [],
    ['rebuild'],
    ['delete', 'delete_source'],
  ),
  platform_memory: rules(['list_declarations']),
  platform_inbox: rules(
    ['list', 'get', 'responses'],
    ['assign', 'claim'],
    [],
    ['notify_again', 'resolve'],
  ),
  platform_behavior_profiles: rules(['list', 'get'], ['create', 'update'], [], [], ['delete']),
  platform_guardrails: rules(
    ['list_policies', 'get_policy', 'list_providers', 'provider_impact'],
    ['create_policy', 'update_policy', 'select_provider', 'update_scanners'],
    [],
    ['activate_policy'],
    ['delete_policy', 'deselect_provider'],
  ),
  platform_insights_generator: rules(['info'], [], [], ['dry_run', 'save']),
  platform_versions: rules(
    ['list', 'get', 'diff', 'qualifications', 'audit'],
    ['create'],
    [],
    ['promote', 'publish'],
  ),
  platform_deployments: rules(
    ['list', 'get'],
    ['create'],
    [],
    ['promote', 'rollback', 'restore', 'retire'],
  ),
  platform_sdk_channels: rules(['list_keys', 'list_channels'], ['create_key', 'create_channel']),
  platform_tools: rules(['list', 'get'], ['create', 'update'], [], ['test'], ['delete']),
  agent_tables: rules(
    ['availability', 'list', 'describe', 'query', 'get_row', 'reveal'],
    ['create', 'update', 'migrate', 'insert', 'update_row', 'upsert'],
    [],
    [],
    ['delete', 'delete_row'],
  ),
  platform_import_export: rules(['export_preview', 'export', 'import_preview'], ['import']),
  platform_validate_package: rules(['invoke']),
  platform_package_model: rules(['invoke']),
  debug_lint_abl: rules(['invoke']),
  debug_why_transcript_failed: rules(['invoke']),
  debug_diagnose_transcript: rules(['invoke']),
  platform_eval_personas: rules(
    ['list', 'get', 'templates'],
    ['create', 'update', 'generate'],
    [],
    [],
    ['delete'],
  ),
  platform_eval_scenarios: rules(
    ['list', 'get'],
    ['create', 'update', 'generate'],
    [],
    [],
    ['delete'],
  ),
  platform_eval_evaluators: rules(
    ['list', 'get', 'templates'],
    ['create', 'update'],
    [],
    [],
    ['delete'],
  ),
  platform_eval_sets: rules(['list', 'get', 'targets'], ['create', 'update'], [], [], ['delete']),
  platform_eval_runs: rules(
    ['list', 'get', 'status', 'heatmap', 'cases', 'compare', 'preflight'],
    ['create', 'update', 'start', 'quick'],
    [],
    [],
    ['cancel'],
  ),
  platform_config: rules(
    [
      'get_settings',
      'get_runtime_config',
      'get_llm_config',
      'get_model_options',
      'get_model_selection',
    ],
    ['update_settings', 'update_llm_config', 'set_model_selection'],
  ),
  platform_workspaces: rules(['list', 'current'], [], ['switch']),
} satisfies Record<string, SafetyRules>);

let defaultCatalog: ArchKnowledgeCatalog | undefined;
let defaultCatalogDefinitions: readonly ToolDefinition[] | undefined;

export function createArchKnowledgeCatalog(
  definitions: readonly ToolDefinition[] = tools,
): ArchKnowledgeCatalog {
  if (
    definitions === tools &&
    defaultCatalog &&
    defaultCatalogDefinitions?.length === definitions.length &&
    defaultCatalogDefinitions.every((tool, index) => tool === definitions[index])
  ) {
    return defaultCatalog;
  }

  const definitionNames = definitions.map(({ name }) => name);
  const semanticNames = Object.keys(TOOL_SEMANTICS);
  const isLegacyProfile =
    definitionNames.length === LEGACY_TOOL_NAMES.length &&
    definitionNames.every((name, index) => name === LEGACY_TOOL_NAMES[index]);
  assertSameSet(
    'tool knowledge',
    definitionNames,
    isLegacyProfile
      ? semanticNames.filter(
          (name) =>
            ![
              'platform_feedback_templates',
              'platform_prompt_library',
              'platform_external_agents',
              'platform_alerts',
              'platform_omnichannel',
              'platform_knowledge_bases',
              'platform_memory',
              'platform_inbox',
              'platform_behavior_profiles',
              'platform_guardrails',
              'platform_insights_generator',
              'platform_pipelines',
              'platform_ingestion_pipelines',
              'platform_analytics',
            ].includes(name),
        )
      : semanticNames,
  );
  const derivedOperationIds = definitions.flatMap((definition) =>
    extractToolActions(definition).map((action) => `${definition.name}:${action}`),
  );
  const activeConfidenceEvidence = Object.fromEntries(
    Object.entries(OPERATION_CONFIDENCE_EVIDENCE).filter(([id]) =>
      derivedOperationIds.includes(id),
    ),
  ) as typeof OPERATION_CONFIDENCE_EVIDENCE;
  assertSameSet(
    'operation confidence evidence',
    derivedOperationIds,
    Object.keys(activeConfidenceEvidence),
  );

  const toolKnowledge = definitions.map((tool) =>
    buildToolKnowledge(tool, activeConfidenceEvidence),
  );
  const operations = toolKnowledge.flatMap(({ operations: entries }) => entries);
  const activeFeatureIds = new Set(toolKnowledge.map(({ featureId }) => featureId));
  const activeDependencies = FEATURE_DEPENDENCIES.filter(
    ({ from, to }) => activeFeatureIds.has(from) && activeFeatureIds.has(to),
  );
  assertSameSet(
    'mutation verification guidance',
    operations.filter(({ safety }) => safety !== 'read').map(({ id }) => id),
    Object.keys(MUTATION_VERIFICATION_GUIDANCE).filter((id) => derivedOperationIds.includes(id)),
  );
  validateOperationKnowledge(operations, activeConfidenceEvidence);
  validateFeatureDependencies(operations, activeDependencies);

  const features = Object.entries(FEATURE_DEFINITIONS)
    .filter(([id]) => activeFeatureIds.has(id))
    .map(([id, definition]) => {
      const feature: FeatureKnowledge = {
        id,
        ...definition,
        dependencies: activeDependencies.filter(({ from }) => from === id),
        tools: toolKnowledge.filter(({ featureId }) => featureId === id).map(({ name }) => name),
      };
      if (feature.tools.length === 0) throw new Error(`Feature has no published tools: ${id}`);
      return deepFreeze(feature);
    });

  enforceCount('features', features.length, ARCH_KNOWLEDGE_LIMITS.maxFeatures);
  enforceCount('tools', toolKnowledge.length, ARCH_KNOWLEDGE_LIMITS.maxTools);
  enforceCount('operations', operations.length, ARCH_KNOWLEDGE_LIMITS.maxOperations);
  enforceCount('dependencies', activeDependencies.length, ARCH_KNOWLEDGE_LIMITS.maxDependencies);

  const catalog: ArchKnowledgeCatalog = deepFreeze({
    schemaVersion: ARCH_KNOWLEDGE_SCHEMA_VERSION,
    generatedFrom: 'runtime-tool-registry',
    features,
    tools: toolKnowledge,
    operations,
    dependencies: [...activeDependencies],
  });
  if (definitions === tools) {
    defaultCatalog = catalog;
    defaultCatalogDefinitions = [...definitions];
  }
  return catalog;
}

export function extractToolActions(tool: ToolDefinition): readonly string[] {
  const schema = effectiveInputSchema(tool);
  const actions = new Set<string>();
  collectActions(schema, actions);
  return actions.size === 0 ? ['invoke'] : [...actions].sort();
}

function collectActions(value: unknown, target: Set<string>): void {
  if (!isRecord(value)) return;
  const properties = isRecord(value.properties) ? value.properties : undefined;
  const action = properties && isRecord(properties.action) ? properties.action : undefined;
  if (action) {
    if (typeof action.const === 'string') target.add(action.const);
    if (Array.isArray(action.enum)) {
      for (const entry of action.enum) if (typeof entry === 'string') target.add(entry);
    }
  }
  for (const branchName of ['oneOf', 'anyOf', 'allOf']) {
    const branches = value[branchName];
    if (Array.isArray(branches)) for (const branch of branches) collectActions(branch, target);
  }
}

function buildToolKnowledge(
  tool: ToolDefinition,
  confidenceEvidence: typeof OPERATION_CONFIDENCE_EVIDENCE,
): ToolKnowledge {
  const semantic = TOOL_SEMANTICS[tool.name as keyof typeof TOOL_SEMANTICS];
  if (!semantic) throw new Error(`Missing tool knowledge for ${tool.name}`);
  const actions = extractToolActions(tool);
  const operations = actions.map((action) => {
    const id = `${tool.name}:${action}`;
    const confidence = confidenceEvidence[id];
    if (!confidence) throw new Error(`Missing operation confidence evidence for ${id}`);
    const protocolVerified = confidence.protocolTestRef !== undefined;
    const evidenceLevel: OperationEvidenceLevel =
      OPERATION_EVIDENCE_LEVEL_BY_OPERATION[id] ?? 'handler-only';
    const explicitlyUnsupported =
      id === 'platform_versions:create' || id === 'platform_versions:promote';
    const safety = resolveSafety(tool.name, action);
    const verification = verificationGuidanceForOperation(id, safety);
    const operation: OperationKnowledge = {
      id,
      tool: tool.name,
      action,
      featureId: semantic.featureId,
      capability: getArchCapabilityForTool(tool.name),
      scope: semantic.scope,
      safety,
      support: explicitlyUnsupported
        ? 'unsupported'
        : protocolVerified
          ? 'verified'
          : 'implemented',
      confidenceBasis: protocolVerified ? 'protocol-verified' : 'implementation-backed',
      evidenceLevel,
      requires: [
        ...new Set([...(semantic.requires ?? []), ...featureRequirements(semantic.featureId)]),
      ],
      validatesWith: verification.validatesWith,
      verificationRequiredContext: verification.requiredContext,
      verificationExpectedEvidence: verification.expectedEvidence,
      limitations: semantic.limitations ?? [],
      evidence: [
        { kind: 'tool-registry', tool: tool.name, ref: `registry:${tool.name}` },
        { kind: 'input-schema', tool: tool.name, action, ref: `schema:${id}` },
        { kind: 'handler', tool: tool.name, action, ref: `handler:${id}` },
        { kind: 'focused-test', tool: tool.name, action, ref: confidence.focusedTestRef },
        ...(confidence.protocolTestRef
          ? [
              {
                kind: 'protocol-test' as const,
                tool: tool.name,
                action,
                ref: confidence.protocolTestRef,
              },
            ]
          : []),
      ],
    };
    return deepFreeze(operation);
  });
  return deepFreeze({
    name: tool.name,
    description: tool.description,
    featureId: semantic.featureId,
    capability: getArchCapabilityForTool(tool.name),
    operations,
  });
}

function resolveSafety(tool: string, action: string): OperationSafety {
  const rule = TOOL_OPERATION_SAFETY[tool as keyof typeof TOOL_OPERATION_SAFETY];
  if (!rule) throw new Error(`Missing safety knowledge for ${tool}`);
  const matches = (Object.entries(rule) as Array<[OperationSafety, readonly string[]]>).filter(
    ([, actions]) => actions.includes(action),
  );
  if (matches.length !== 1) throw new Error(`Safety knowledge drift for ${tool}:${action}`);
  return matches[0][0];
}

function featureRequirements(featureId: keyof typeof FEATURE_DEFINITIONS): readonly string[] {
  return FEATURE_DEPENDENCIES.filter(
    ({ from, kind }) => from === featureId && kind === 'requires',
  ).map(({ to }) => to);
}

export function validateOperationKnowledge(
  operations: readonly OperationKnowledge[],
  confidenceEvidence: typeof OPERATION_CONFIDENCE_EVIDENCE = OPERATION_CONFIDENCE_EVIDENCE,
): void {
  const ids = new Set(operations.map(({ id }) => id));
  if (ids.size !== operations.length) throw new Error('Duplicate operation knowledge id');
  for (const operation of operations) {
    const evidenceKinds = new Set(operation.evidence.map(({ kind }) => kind));
    for (const evidence of operation.evidence) {
      if (
        evidence.tool !== operation.tool ||
        (evidence.action && evidence.action !== operation.action)
      ) {
        throw new Error(`Evidence does not resolve to ${operation.id}`);
      }
    }
    for (const required of ['tool-registry', 'input-schema', 'handler', 'focused-test'] as const) {
      if (!evidenceKinds.has(required))
        throw new Error(`Missing ${required} evidence for ${operation.id}`);
    }
    const confidence = confidenceEvidence[operation.id];
    if (!confidence) throw new Error(`Missing confidence inventory for ${operation.id}`);
    if (
      !operation.evidence.some(
        ({ kind, ref }) => kind === 'focused-test' && ref === confidence.focusedTestRef,
      )
    ) {
      throw new Error(`Focused evidence is stale for ${operation.id}`);
    }
    if (operation.support === 'verified' && !evidenceKinds.has('protocol-test')) {
      throw new Error(`Verified operation lacks protocol evidence: ${operation.id}`);
    }
    if (operation.evidenceLevel === 'mcp-protocol' && !evidenceKinds.has('protocol-test')) {
      throw new Error(`MCP protocol evidence is missing: ${operation.id}`);
    }
    if (
      operation.evidenceLevel === 'runtime-integration' &&
      !evidenceKinds.has('runtime-integration')
    ) {
      throw new Error(`Runtime integration evidence is missing: ${operation.id}`);
    }
    if (operation.evidenceLevel === 'deployed-e2e' && !evidenceKinds.has('deployed-e2e')) {
      throw new Error(`Deployed E2E evidence is missing: ${operation.id}`);
    }
    if (
      (operation.support === 'verified') !== (operation.confidenceBasis === 'protocol-verified') ||
      (confidence.protocolTestRef !== undefined) !== evidenceKinds.has('protocol-test')
    ) {
      throw new Error(`Confidence basis drift for ${operation.id}`);
    }
    if (
      confidence.protocolTestRef &&
      !operation.evidence.some(
        ({ kind, ref }) => kind === 'protocol-test' && ref === confidence.protocolTestRef,
      )
    ) {
      throw new Error(`Protocol evidence is stale for ${operation.id}`);
    }
    const target = `${operation.validatesWith.tool}:${operation.validatesWith.action}`;
    if (!ids.has(target)) {
      throw new Error(`Unknown verification operation ${target} referenced by ${operation.id}`);
    }
    if (!operation.verificationExpectedEvidence.trim()) {
      throw new Error(`Missing verification outcome guidance for ${operation.id}`);
    }
  }
}

export function validateFeatureDependencies(
  operations: readonly OperationKnowledge[],
  dependencies: readonly FeatureDependency[] = FEATURE_DEPENDENCIES,
  knownFeatureIds: readonly string[] = Object.keys(FEATURE_DEFINITIONS),
): void {
  const featureIds = new Set(knownFeatureIds);
  const operationIds = new Set(operations.map(({ id }) => id));
  const ids = new Set<string>();
  for (const edge of dependencies) {
    if (!featureIds.has(edge.from) || !featureIds.has(edge.to)) {
      throw new Error(`Dangling feature dependency ${edge.from} -> ${edge.to}`);
    }
    if (edge.from === edge.to) throw new Error(`Self dependency ${edge.from}`);
    if (edge.evidence.length === 0)
      throw new Error(`Dependency lacks evidence ${edge.from} -> ${edge.to}`);
    for (const item of edge.evidence) {
      const operationId = `${item.tool}:${item.action ?? 'invoke'}`;
      if (
        !operationIds.has(operationId) ||
        (item.kind !== 'handler' && item.kind !== 'protocol-test')
      ) {
        throw new Error(`Invalid dependency evidence ${operationId}`);
      }
    }
    if (
      edge.authority === 'authoritative-live' &&
      !edge.evidence.some(({ kind }) => kind === 'protocol-test')
    ) {
      throw new Error(`Live dependency lacks protocol evidence ${edge.from} -> ${edge.to}`);
    }
    const id = `${edge.from}:${edge.to}:${edge.kind}`;
    if (ids.has(id)) throw new Error(`Duplicate feature dependency ${id}`);
    ids.add(id);
  }
  const adjacency = new Map<string, string[]>();
  for (const edge of dependencies) {
    const targets = adjacency.get(edge.from) ?? [];
    targets.push(edge.to);
    adjacency.set(edge.from, targets);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error(`Feature dependency cycle detected at ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const target of adjacency.get(id) ?? []) visit(target);
    visiting.delete(id);
    visited.add(id);
  };
  for (const featureId of featureIds) visit(featureId);
}

function enforceCount(label: string, value: number, maximum: number): void {
  if (value > maximum) throw new Error(`${label} exceeds ${maximum}`);
}

function assertSameSet(
  label: string,
  actual: readonly string[],
  expected: readonly string[],
): void {
  const actualSet = new Set(actual);
  const expectedSet = new Set(expected);
  const missing = expected.filter((value) => !actualSet.has(value));
  const extra = actual.filter((value) => !expectedSet.has(value));
  if (missing.length || extra.length || actualSet.size !== actual.length) {
    throw new Error(`${label} drift: missing=[${missing.join(',')}], extra=[${extra.join(',')}]`);
  }
}

function semantics(
  featureId: keyof typeof FEATURE_DEFINITIONS,
  scope: OperationScope,
  options: Omit<ToolSemantics, 'featureId' | 'scope'> = {},
): ToolSemantics {
  return { featureId, scope, ...options };
}

function rules(
  read: readonly string[],
  write: readonly string[] = [],
  idempotentWrite: readonly string[] = [],
  grantGatedWrite: readonly string[] = [],
  destructiveWrite: readonly string[] = [],
): SafetyRules {
  return {
    read,
    write,
    idempotent_write: idempotentWrite,
    grant_gated_write: grantGatedWrite,
    destructive_write: destructiveWrite,
  };
}

function projectBuilderRules(actions: readonly string[]): SafetyRules {
  const providerModes = new Map(
    createWorkflowDomainProvider().actions.map(({ id, mode }) => [
      id.slice('workflow:'.length),
      mode,
    ]),
  );
  const grouped: Record<OperationSafety, string[]> = {
    read: [],
    write: [],
    idempotent_write: [],
    grant_gated_write: [],
    destructive_write: [],
  };
  for (const action of actions) {
    const mode = providerModes.get(action);
    if (!mode) throw new Error(`Workflow provider lacks project-builder action ${action}`);
    grouped[mode].push(action);
  }
  return grouped;
}

function dependency(
  from: keyof typeof FEATURE_DEFINITIONS,
  to: keyof typeof FEATURE_DEFINITIONS,
  kind: FeatureDependency['kind'],
  authority: FeatureDependency['authority'],
  description: string,
  firstEvidence: FeatureDependency['evidence'][number],
  ...additionalEvidence: Array<FeatureDependency['evidence'][number]>
): FeatureDependency {
  return {
    from,
    to,
    kind,
    authority,
    description,
    evidence: [firstEvidence, ...additionalEvidence],
  };
}

function evidence(
  kind: 'handler' | 'protocol-test',
  tool: string,
  action: string,
): FeatureDependency['evidence'][number] {
  return { kind, tool, action, ref: `${kind}:dependency:${tool}:${action}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}
