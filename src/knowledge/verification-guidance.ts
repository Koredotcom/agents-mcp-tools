import type { OperationReference, OperationSafety } from './contracts.js';

export interface OperationVerificationGuidance {
  readonly validatesWith: OperationReference;
  readonly requiredContext: readonly string[];
  readonly expectedEvidence: string;
}

type VerificationEntry = readonly [string, OperationVerificationGuidance];

const mutationEntries: VerificationEntry[] = [
  ...verify(
    ['platform_connect:invoke'],
    'platform_workspaces',
    'current',
    ['expected server/workspace identity'],
    'The active target and workspace match the requested environment.',
  ),
  ...verify(
    ['debug_load_agent:invoke'],
    'debug_get_current_state',
    'invoke',
    ['loaded session id'],
    'The current state belongs to the newly loaded debug session.',
  ),
  ...verify(
    ['debug_resume_session:invoke'],
    'debug_get_current_state',
    'invoke',
    ['resumed session id', 'sessionIdChanged flag'],
    'The current state belongs to the reattached session, using the returned session ID rather ' +
      'than the requested one when Runtime rebuilt the session under a new ID.',
  ),
  ...verify(
    ['debug_send_message:invoke'],
    'debug_traces',
    'invoke',
    ['active session id', 'sent message correlation'],
    'A trace records the sent message or its resulting agent turn.',
  ),
  ...verify(
    ['debug_session:subscribe', 'debug_session:unsubscribe'],
    'debug_list_active_sessions',
    'invoke',
    ['target session id'],
    'The active-session list reflects the requested subscription state.',
  ),
  ...verify(
    ['platform_project_builder:plan'],
    'platform_project_builder_operations',
    'read',
    ['operation id returned by plan'],
    'The durable operation exists with the planned goal and current version.',
  ),
  ...verify(
    [
      'platform_project_builder_operations:cancel',
      'platform_project_builder_operations:create_confirmation_grant',
      'platform_project_builder_operations:execute_action',
      'platform_project_builder_operations:resume',
    ],
    'platform_project_builder_operations',
    'read',
    ['operation id', 'operation version returned by the mutation'],
    'The durable operation status/version reflects the requested transition.',
  ),
  ...verify(
    ['platform_projects:create', 'platform_projects:update'],
    'platform_projects',
    'get',
    ['project id returned by the mutation'],
    'The project read reflects the requested persisted fields.',
  ),
  ...verify(
    ['platform_projects:delete'],
    'platform_projects',
    'list',
    ['deleted project id'],
    'The deleted project is absent from the accessible project list.',
  ),
  ...verify(
    ['platform_workflows:create', 'platform_workflows:update', 'platform_workflows:publish'],
    'platform_workflows',
    'get',
    ['workflow id returned by the mutation'],
    'The workflow read reflects the requested definition or published state.',
  ),
  ...verify(
    ['platform_workflows:create_tool'],
    'platform_tools',
    'get',
    ['project tool id returned by create_tool'],
    'The generated project tool exists and references the intended workflow.',
  ),
  ...verify(
    ['platform_workflows:delete'],
    'platform_workflows',
    'list',
    ['deleted workflow id'],
    'The deleted workflow is absent from the project workflow list.',
  ),
  ...verify(
    ['platform_workflows:activate_version', 'platform_workflows:deactivate_version'],
    'platform_workflows',
    'list_versions',
    ['workflow id', 'version label'],
    'The version list shows the intended version as active or inactive. Publishing alone does not activate a version.',
  ),
  ...verify(
    ['platform_workflows:approve_step'],
    'platform_workflows',
    'get_execution',
    ['workflow id', 'execution id'],
    'The execution has advanced past the human step instead of still waiting on approval.',
  ),
  ...verify(
    ['platform_workflows:resolve_human_task'],
    'platform_workflows',
    'list_human_tasks',
    ['task id'],
    'The resolved task is no longer pending and its workflow execution has advanced or terminalized.',
  ),
  ...verify(
    ['platform_workflows:create_trigger', 'platform_workflows:update_trigger'],
    'platform_workflows',
    'list_triggers',
    ['workflow id'],
    'The trigger list shows the intended trigger with the requested configuration.',
  ),
  ...verify(
    ['platform_workflows:delete_trigger'],
    'platform_workflows',
    'list_triggers',
    ['deleted trigger id'],
    'The deleted trigger is absent from the trigger list, so the workflow no longer fires on it.',
  ),
  ...verify(
    ['platform_workflows:fire_trigger'],
    'platform_workflows',
    'get_execution',
    ['workflow id', 'execution id returned by the fire'],
    'The fired trigger produced an execution that reached a terminal state; a fire that returns no execution id did not start a run.',
  ),
  ...verify(
    ['platform_workflows:execute'],
    'platform_workflows',
    'get',
    ['workflow id', 'original execution result'],
    'The workflow remains readable; execution success must come from the original non-replayed result, not this read.',
  ),
  ...verify(
    [
      'platform_pipelines:create',
      'platform_pipelines:clone_template',
      'platform_pipelines:update',
      'platform_pipelines:activate',
      'platform_pipelines:deactivate',
    ],
    'platform_pipelines',
    'get',
    ['project id', 'pipeline id'],
    'The project pipeline definition and lifecycle status match the requested state.',
  ),
  ...verify(
    ['platform_pipelines:test'],
    'platform_pipelines',
    'get_run',
    ['project id', 'run id returned by test'],
    'The asynchronous test run reaches a terminal status with the expected output or a diagnosed failure.',
  ),
  ...verify(
    ['platform_pipelines:cancel_run'],
    'platform_pipelines',
    'get_run',
    ['project id', 'run id'],
    'The run reports cancelled or a documented terminal outcome.',
  ),
  ...verify(
    ['platform_pipelines:delete'],
    'platform_pipelines',
    'list',
    ['project id', 'pipeline id'],
    'The pipeline is absent from the active project list.',
  ),
  ...verify(
    [
      'platform_ingestion_pipelines:create',
      'platform_ingestion_pipelines:update',
      'platform_ingestion_pipelines:publish',
    ],
    'platform_ingestion_pipelines',
    'list',
    ['project id', 'Knowledge Base id', 'pipeline id'],
    'The Knowledge Base pipeline has the expected flows, validation state, and active status.',
  ),
  ...verify(
    ['platform_ingestion_pipelines:delete'],
    'platform_ingestion_pipelines',
    'list',
    ['project id', 'Knowledge Base id', 'pipeline id'],
    'The custom pipeline is absent and the default fallback remains available.',
  ),
  ...verify(
    ['platform_ingestion_pipelines:reindex'],
    'platform_knowledge_bases',
    'activity',
    ['project id', 'Knowledge Base id', 'batch id returned by reindex'],
    'Ingestion activity and document health show the reindex batch outcome.',
  ),
  ...verify(
    ['platform_ingestion_pipelines:validate', 'platform_ingestion_pipelines:test_selection'],
    'platform_ingestion_pipelines',
    'list',
    ['project id', 'Knowledge Base id', 'original validation or selection result'],
    'The requested Knowledge Base is still readable; validity or selected flow comes from the original result.',
  ),
  ...verify(
    [
      'platform_arch_sop:cancel',
      'platform_arch_sop:continue',
      'platform_arch_sop:create_project',
      'platform_arch_sop:create_session',
      'platform_arch_sop:recover',
      'platform_arch_sop:review_clarification',
      'platform_arch_sop:send_message',
      'platform_arch_sop:upload_file',
    ],
    'platform_arch_sop',
    'get_session',
    ['Arch session id'],
    'The session phase, messages, files, project link, or terminal state reflects the requested mutation.',
  ),
  ...verify(
    [
      'platform_arch_auto_loop:create',
      'platform_arch_auto_loop:execute_action',
      'platform_arch_auto_loop:record_decision',
      'platform_arch_auto_loop:set_approval_mode',
    ],
    'platform_arch_auto_loop',
    'get',
    ['auto-loop run id'],
    'The run status and approval mode reflect the requested creation, action, decision, or mode change.',
  ),
  ...verify(
    [
      'platform_auth_profiles:create',
      'platform_auth_profiles:oauth_initiate',
      'platform_auth_profiles:revoke',
      'platform_auth_profiles:update',
    ],
    'platform_auth_profiles',
    'get',
    ['auth profile id returned or supplied'],
    'The profile status and non-secret metadata reflect the requested transition; OAuth initiation also requires the original authorization result.',
  ),
  ...verify(
    ['platform_auth_profiles:delete'],
    'platform_auth_profiles',
    'list',
    ['deleted auth profile id'],
    'The deleted profile is absent from the project profile list.',
  ),
  ...verify(
    ['platform_auth_profiles:validate'],
    'platform_auth_profiles',
    'get',
    ['auth profile id', 'original non-replayed validation result'],
    'The profile remains readable; live credential validation is proven only by the original confirmed validation result.',
  ),
  ...verify(
    ['platform_integrations:create', 'platform_integrations:update'],
    'platform_integrations',
    'get',
    ['integration id returned or supplied'],
    'The integration read reflects the requested connector/profile binding.',
  ),
  ...verify(
    ['platform_integrations:delete'],
    'platform_integrations',
    'list',
    ['deleted integration id'],
    'The deleted integration is absent from the project integration list.',
  ),
  ...verify(
    ['platform_integrations:test'],
    'platform_integrations',
    'get',
    ['integration id', 'original non-replayed connection test result'],
    'The integration remains readable; external connectivity is proven only by the original confirmed test result.',
  ),
  ...verify(
    ['platform_mcp_servers:create', 'platform_mcp_servers:update'],
    'platform_mcp_servers',
    'get',
    ['MCP server id returned or supplied'],
    'The server read reflects the requested transport and opaque auth-profile references.',
  ),
  ...verify(
    ['platform_mcp_servers:authorize', 'platform_mcp_servers:disconnect'],
    'platform_mcp_servers',
    'grant_status',
    ['MCP server id'],
    'The authorization/grant status reflects the requested connection transition.',
  ),
  ...verify(
    ['platform_mcp_servers:discover_import'],
    'platform_mcp_servers',
    'list_tools',
    ['MCP server id'],
    'The imported server-tool list contains the selected discovered tools.',
  ),
  ...verify(
    ['platform_mcp_servers:test_connection'],
    'platform_mcp_servers',
    'get',
    ['MCP server id', 'original non-replayed connection test result'],
    'The server configuration remains readable; live connectivity is proven only by the original confirmed test result.',
  ),
  ...verify(
    ['platform_mcp_servers:discover_preview'],
    'platform_mcp_servers',
    'get',
    ['MCP server id', 'original non-replayed discovery preview'],
    'The server configuration remains readable; discovered tools are proven only by the original confirmed preview response.',
  ),
  ...verify(
    ['platform_mcp_servers:test_tool'],
    'platform_mcp_servers',
    'list_tools',
    ['MCP server id', 'tool name', 'original non-replayed test result'],
    'The server still exposes the selected tool; execution success is proven only by the original governed test result and must not be inferred from this read.',
  ),
  ...verify(
    ['platform_mcp_servers:delete'],
    'platform_mcp_servers',
    'list',
    ['deleted MCP server id'],
    'The deleted MCP server is absent from the project server list.',
  ),
  ...verify(
    ['platform_agents:create'],
    'platform_agents',
    'get',
    ['agent name returned by create'],
    'The created agent is readable with the requested name and project scope before its DSL is saved.',
  ),
  ...verify(
    ['platform_agents:save_dsl'],
    'platform_agents',
    'get',
    ['agent id or name'],
    'The agent read returns the saved DSL revision or source hash.',
  ),
  ...verify(
    ['platform_agents:edit_dsl'],
    'platform_agents',
    'get',
    ['project id', 'agent name', 'sourceHash returned by guarded edit'],
    'The agent read returns the edited DSL and the new sourceHash. A stale-hash or denied edit is not a saved revision.',
  ),
  ...verify(
    ['platform_feedback_templates:create', 'platform_feedback_templates:update'],
    'platform_feedback_templates',
    'get',
    ['project id', 'template id returned by the mutation'],
    'The template read shows the requested persisted definition in the intended project.',
  ),
  ...verify(
    ['platform_feedback_templates:delete'],
    'platform_feedback_templates',
    'get',
    ['project id', 'deleted template id'],
    'The independent template read returns 404 after deletion; one paginated list page is insufficient proof.',
  ),
  ...verify(
    ['platform_agents:set_prompt_ref'],
    'platform_agents',
    'get_prompt_ref',
    ['project id', 'agent name', 'previous prompt id when clearing'],
    'The Studio-backed agent read shows the saved prompt/version and resolvedHash, or null after clear. On an ambiguous PATCH error, read before retrying.',
  ),
  ...verify(
    ['platform_prompt_library:create', 'platform_prompt_library:update'],
    'platform_prompt_library',
    'get',
    ['project id', 'prompt id returned or supplied'],
    'The independent prompt read shows the requested metadata. After ambiguous create-with-initialVersion, also list versions before retrying.',
  ),
  ...verify(
    [
      'platform_prompt_library:create_version',
      'platform_prompt_library:update_version',
      'platform_prompt_library:promote_version',
      'platform_prompt_library:archive_version',
    ],
    'platform_prompt_library',
    'get_version',
    ['project id', 'prompt id', 'version id'],
    'The version read shows the intended template/status. After ambiguous promotion, read both target and previous active versions before retrying.',
  ),
  ...verify(
    ['platform_prompt_library:delete'],
    'platform_prompt_library',
    'get',
    ['project id', 'deleted prompt id'],
    'The independent prompt read returns 404 after deletion; a single list page is insufficient proof.',
  ),
  ...verify(
    ['platform_prompt_library:test', 'platform_prompt_library:experiment'],
    'platform_prompt_library',
    'list',
    ['project id', 'original non-replayed model result and usage'],
    'The project prompt list remains readable; model execution is proven only by the original result and usage, not this read or a repeated model call.',
  ),
  ...verify(
    [
      'platform_knowledge_bases:create',
      'platform_knowledge_bases:update',
      'platform_knowledge_bases:rebuild',
    ],
    'platform_knowledge_bases',
    'get',
    ['project id', 'knowledge base id'],
    'The Knowledge Base read shows the linked index and requested metadata; rebuild additionally needs health/activity and indexed document evidence.',
  ),
  ...verify(
    ['platform_knowledge_bases:delete'],
    'platform_knowledge_bases',
    'get',
    ['project id', 'deleted knowledge base id'],
    'An independent Knowledge Base read returns 404 after deletion.',
  ),
  ...verify(
    ['platform_knowledge_bases:create_source'],
    'platform_knowledge_bases',
    'list_sources',
    ['linked SearchAI index id', 'source id'],
    'The source appears on the linked index; later indexing health is separate.',
  ),
  ...verify(
    ['platform_knowledge_bases:add_text'],
    'platform_knowledge_bases',
    'list_documents',
    ['project id', 'linked SearchAI index id', 'returned document id'],
    'The document appears on the linked index; inspect processing status and Knowledge Base health before claiming it is searchable.',
  ),
  ...verify(
    ['platform_knowledge_bases:delete_source'],
    'platform_knowledge_bases',
    'list_sources',
    ['linked SearchAI index id', 'deleted source id'],
    'The source is absent from the complete paginated source list.',
  ),
  ...verify(
    [
      'platform_inbox:assign',
      'platform_inbox:claim',
      'platform_inbox:resolve',
      'platform_inbox:notify_again',
    ],
    'platform_inbox',
    'get',
    ['project id', 'task id', 'caller identity'],
    'The authorized task read shows its new state; notification delivery additionally needs original send result or delivery evidence.',
  ),
  ...verify(
    ['platform_behavior_profiles:create', 'platform_behavior_profiles:update'],
    'platform_behavior_profiles',
    'get',
    ['project id', 'profile name'],
    'The profile read shows the validated DSL and current agent references.',
  ),
  ...verify(
    ['platform_behavior_profiles:delete'],
    'platform_behavior_profiles',
    'get',
    ['project id', 'deleted profile name'],
    'An independent profile read returns 404 after deletion.',
  ),
  ...verify(
    [
      'platform_guardrails:create_policy',
      'platform_guardrails:update_policy',
      'platform_guardrails:activate_policy',
    ],
    'platform_guardrails',
    'get_policy',
    ['project id', 'policy id'],
    'The policy read shows the requested rules and active state; runtime enforcement needs a deployed-agent test.',
  ),
  ...verify(
    ['platform_guardrails:delete_policy'],
    'platform_guardrails',
    'get_policy',
    ['project id', 'deleted policy id'],
    'An independent policy read returns 404 after deletion.',
  ),
  ...verify(
    [
      'platform_guardrails:select_provider',
      'platform_guardrails:deselect_provider',
      'platform_guardrails:update_scanners',
    ],
    'platform_guardrails',
    'list_providers',
    ['project id', 'workspace provider id'],
    'Project provider selection and effective scanner overrides reflect the requested state.',
  ),
  ...verify(
    ['platform_insights_generator:dry_run', 'platform_insights_generator:save'],
    'platform_insights_generator',
    'info',
    ['project id', 'preview token', 'original non-replayed report'],
    'Dry run is proven by its report with written=false. Save is proven by its report with written=true and independent Insights query; info alone does not prove row visibility.',
  ),
  ...verify(
    ['platform_external_agents:create', 'platform_external_agents:update'],
    'platform_external_agents',
    'get',
    ['project id', 'external agent id returned or supplied'],
    'The registry entry has the requested endpoint and auth profile reference. Discovery may still be running; test connectivity separately.',
  ),
  ...verify(
    ['platform_external_agents:delete'],
    'platform_external_agents',
    'get',
    ['project id', 'deleted external agent id'],
    'An independent read returns 404 after deletion.',
  ),
  ...verify(
    ['platform_external_agents:test_connection'],
    'platform_external_agents',
    'get',
    ['project id', 'external agent id', 'original non-replayed test result'],
    'The registry entry remains readable; connectivity is proven only by the original test response, not this read.',
  ),
  ...verify(
    ['platform_alerts:create', 'platform_alerts:update'],
    'platform_alerts',
    'list',
    ['project id', 'alert id returned or supplied'],
    'The project rule list contains the alert with the requested metric, condition, and destinations.',
  ),
  ...verify(
    ['platform_alerts:delete'],
    'platform_alerts',
    'list',
    ['project id', 'deleted alert id'],
    'The project rule list no longer contains the deleted alert.',
  ),
  ...verify(
    ['platform_alerts:test'],
    'platform_alerts',
    'history',
    ['project id', 'alert id', 'original non-replayed test result'],
    'The original result proves evaluation only; history is contextual evidence and does not prove notification delivery.',
  ),
  ...verify(
    ['platform_omnichannel:update_settings'],
    'platform_omnichannel',
    'get_settings',
    ['project id', 'requested settings patch'],
    'The project settings read reflects the saved patch, accounting for server effective defaults.',
  ),
  ...verify(
    ['platform_omnichannel:put_mobile', 'platform_omnichannel:rotate_mobile'],
    'platform_omnichannel',
    'get_mobile',
    ['project id', 'integration key', 'returned configuration version'],
    'The mobile integration read shows the intended endpoint or auth profile reference and new version.',
  ),
  ...verify(
    ['platform_omnichannel:delete_mobile'],
    'platform_omnichannel',
    'get_mobile',
    ['project id', 'deleted integration key'],
    'An independent read returns 404 after deletion.',
  ),
  ...verify(
    ['platform_omnichannel:test_mobile'],
    'platform_omnichannel',
    'health_mobile',
    ['project id', 'integration key', 'original non-replayed test result'],
    'Health provides current status; the original test response is the evidence for that test, not proof of a live mobile conversation.',
  ),
  ...verify(
    ['platform_versions:create'],
    'platform_versions',
    'get',
    ['version id returned by create'],
    'The immutable version manifest exists with the expected source hash.',
  ),
  ...verify(
    ['platform_versions:promote', 'platform_versions:publish'],
    'platform_versions',
    'audit',
    ['version id'],
    'The version audit records the requested governed lifecycle transition.',
  ),
  ...verify(
    [
      'platform_deployments:create',
      'platform_deployments:promote',
      'platform_deployments:restore',
      'platform_deployments:retire',
      'platform_deployments:rollback',
    ],
    'platform_deployments',
    'get',
    ['deployment id returned or supplied'],
    'The deployment status/environment/version manifest reflects the requested transition.',
  ),
  ...verify(
    ['platform_sdk_channels:create_key'],
    'platform_sdk_channels',
    'list_keys',
    ['public API key id returned by create_key'],
    'The new public key appears in the project key list.',
  ),
  ...verify(
    ['platform_sdk_channels:create_channel'],
    'platform_sdk_channels',
    'list_channels',
    ['SDK channel id returned by create_channel'],
    'The new channel appears with the requested environment and public-key binding.',
  ),
  ...verify(
    ['platform_tools:create', 'platform_tools:update'],
    'platform_tools',
    'get',
    ['project tool id returned or supplied'],
    'The project tool read reflects the requested definition.',
  ),
  ...verify(
    ['platform_tools:delete'],
    'platform_tools',
    'list',
    ['deleted project tool id'],
    'The deleted tool is absent from the project tool list.',
  ),
  ...verify(
    ['platform_tools:test'],
    'platform_tools',
    'get',
    ['project tool id', 'original non-replayed test result'],
    'The project tool still exists; execution success is proven only by the original governed test result and must not be inferred from this read.',
  ),
  ...verify(
    ['agent_tables:create', 'agent_tables:migrate', 'agent_tables:update'],
    'agent_tables',
    'describe',
    ['table name'],
    'The table schema/metadata reflects the requested definition or migration.',
  ),
  ...verify(
    ['agent_tables:delete'],
    'agent_tables',
    'list',
    ['deleted table name'],
    'The deleted table is absent from the project table list.',
  ),
  ...verify(
    ['agent_tables:insert', 'agent_tables:upsert'],
    'agent_tables',
    'query',
    ['table name', 'inserted unique key or returned row id'],
    'A query returns the inserted/upserted row values.',
  ),
  ...verify(
    ['agent_tables:update_row'],
    'agent_tables',
    'get_row',
    ['table name', 'row id'],
    'The row read returns the updated values and version.',
  ),
  ...verify(
    ['agent_tables:delete_row'],
    'agent_tables',
    'get_row',
    ['table name', 'deleted row id'],
    'The row read returns an authoritative not-found result.',
  ),
  ...verify(
    ['platform_import_export:import'],
    'platform_import_export',
    'export_preview',
    ['target project id', 'accepted import preview digest and expected asset/change manifest'],
    'The post-import export projection matches the accepted preview for every imported asset and dependency; project readability alone is insufficient.',
  ),
  ...assetVerification('platform_eval_personas', ['create', 'generate', 'update']),
  ...assetVerification('platform_eval_scenarios', ['create', 'generate', 'update']),
  ...assetVerification('platform_eval_evaluators', ['create', 'update']),
  ...assetVerification('platform_eval_sets', ['create', 'update']),
  ...verify(
    [
      'platform_eval_runs:cancel',
      'platform_eval_runs:create',
      'platform_eval_runs:quick',
      'platform_eval_runs:start',
      'platform_eval_runs:update',
    ],
    'platform_eval_runs',
    'status',
    ['evaluation run id returned or supplied'],
    'The run status reflects the requested lifecycle transition.',
  ),
  ...verify(
    ['platform_config:update_llm_config'],
    'platform_config',
    'get_llm_config',
    ['project id'],
    'The LLM configuration read reflects the requested update.',
  ),
  ...verify(
    ['platform_config:update_settings'],
    'platform_config',
    'get_settings',
    ['project id'],
    'The project settings read reflects the requested update.',
  ),
  ...verify(
    ['platform_config:set_model_selection'],
    'platform_config',
    'get_model_selection',
    ['project id'],
    'The selected bindings and default match the requested selection at the new revision.',
  ),
  ...verify(
    ['platform_workspaces:switch'],
    'platform_workspaces',
    'current',
    ['target workspace id'],
    'The active workspace matches the requested target.',
  ),
];

export const MUTATION_VERIFICATION_GUIDANCE: Readonly<
  Record<string, OperationVerificationGuidance>
> = buildMutationVerification(mutationEntries);

export function verificationGuidanceForOperation(
  operationId: string,
  safety: OperationSafety,
): OperationVerificationGuidance {
  if (safety !== 'read') {
    const guidance = MUTATION_VERIFICATION_GUIDANCE[operationId];
    if (!guidance) throw new Error(`Missing mutation verification guidance for ${operationId}`);
    return guidance;
  }
  const separator = operationId.lastIndexOf(':');
  return {
    validatesWith: {
      tool: operationId.slice(0, separator),
      action: operationId.slice(separator + 1),
    },
    requiredContext: [],
    expectedEvidence:
      'The read returns an authoritative successful response for its requested scope.',
  };
}

function assetVerification(tool: string, writableActions: readonly string[]): VerificationEntry[] {
  return [
    ...verify(
      writableActions.map((action) => `${tool}:${action}`),
      tool,
      'get',
      ['asset id returned or supplied'],
      'The evaluation asset read reflects the created, generated, or updated definition.',
    ),
    ...verify(
      [`${tool}:delete`],
      tool,
      'list',
      ['deleted asset id'],
      'The deleted evaluation asset is absent from the project list.',
    ),
  ];
}

function verify(
  operationIds: readonly string[],
  tool: string,
  action: string,
  requiredContext: readonly string[],
  expectedEvidence: string,
): VerificationEntry[] {
  return operationIds.map((operationId) => [
    operationId,
    { validatesWith: { tool, action }, requiredContext, expectedEvidence },
  ]);
}

export function buildMutationVerification(
  entries: readonly VerificationEntry[],
): Readonly<Record<string, OperationVerificationGuidance>> {
  const result: Record<string, OperationVerificationGuidance> = {};
  for (const [operationId, guidance] of entries) {
    if (result[operationId]) throw new Error(`Duplicate mutation verification ${operationId}`);
    result[operationId] = guidance;
  }
  return Object.freeze(result);
}
