/**
 * Embedded MCP fallback docs.
 *
 * Studio serves the full documentation bundle from GET /api/abl/docs. The MCP
 * package is distributed independently, so these focused topics keep the most
 * important platform contracts discoverable when the connected platform is
 * older, offline, or missing a newly documented route.
 */

export interface EmbeddedDocTopic {
  id: string;
  title: string;
  category: string;
}

const FALLBACK_SEARCH_STOP_WORDS: readonly string[] = [
  'a',
  'after',
  'and',
  'are',
  'between',
  'do',
  'does',
  'for',
  'how',
  'i',
  'in',
  'is',
  'it',
  'of',
  'one',
  'the',
  'to',
  'what',
  'when',
  'with',
];
const MIN_FALLBACK_SEARCH_TOKEN_LENGTH = 3;
const MIN_FALLBACK_SEARCH_TOKEN_MATCHES = 2;
const FALLBACK_SEARCH_EXCERPT_CONTEXT_CHARS = 80;
const FALLBACK_SEARCH_EXCERPT_TRAILING_CHARS = 180;

function fallbackSearchTokens(value: string): string[] {
  return [
    ...new Set<string>(
      value
        .toLowerCase()
        .split(/[^a-z0-9_]+/u)
        .filter(
          (token) =>
            token.length >= MIN_FALLBACK_SEARCH_TOKEN_LENGTH &&
            !FALLBACK_SEARCH_STOP_WORDS.includes(token),
        ),
    ),
  ];
}

export const ABL_DOCS: Record<string, string> = {
  'abl/flow-lifecycle': `# FLOW Retry and Lifecycle Contract

This embedded page is the offline MCP fallback for the connected Studio topic
\`abl-reference/flow\`. The connected topic is the authoritative full reference.

Use \`MAX_ATTEMPTS\` with \`ON_EXHAUSTED\` to bound unsuccessful attempts that
may span customer messages. Runtime consumes an attempt for failed required
GATHER input, an authored ON_INPUT retry that returns to the protected step, or
a reasoning customer turn that ends without satisfying EXIT_WHEN. Successfully
leaving the retry cycle clears the counter. The counter survives session
serialization and is isolated to the active agent thread.

\`MAX_TURNS\` is different: it limits reasoning/model/tool cycles inside one
Runtime invocation (one customer turn). It never ends a zone across customer
messages. Pair both limits when one customer message may require several
model/tool cycles but the conversation must stop after a bounded number of
unsuccessful customer messages.

\`EXIT_WHEN\` is evaluated after the reasoning iteration returns. \`always\` is
the built-in unconditional sentinel (equivalent to \`true\`) on every condition
surface, so \`EXIT_WHEN: always\` exits the zone on the same turn and follows
THEN; the THEN target's RESPOND is the authoritative text and the zone reply is
appended. Only the bare identifier is the sentinel; never name a session
variable \`always\`. A goal-only zone (no PRESENT) whose THEN path cycles straight
back into it re-executes on the empty re-entry, so an unconditional exit runs to
the FLOW iteration ceiling; add a PRESENT or a deterministic wait step.

\`\`\`abl
FLOW:
  resolve_request:
    REASONING: true
    GOAL: "Resolve the customer's request."
    EXIT_WHEN: resolution_ready == true
    MAX_TURNS: 5
    MAX_ATTEMPTS: 3
    ON_EXHAUSTED: escalate_to_human
    THEN: present_resolution
\`\`\`

For deterministic input retries, an explicit self-transition consumes an
ON_INPUT retry and creates a new step occurrence. Entry actions such as SET,
CLEAR, LOG, and DO run again for that occurrence. Restoring a session that is
merely parked on the step continues the existing occurrence and does not rerun
those actions.

\`\`\`abl
FLOW:
  confirm_transfer:
    REASONING: false
    MAX_ATTEMPTS: 3
    ON_EXHAUSTED: cancel_transfer
    RESPOND: "Type confirm or cancel."
    ON_INPUT:
      - IF: input == "confirm"
        THEN: execute_transfer
      - IF: input == "cancel"
        THEN: cancel_transfer
      - ELSE:
        RESPOND: "Please type confirm or cancel."
        THEN: confirm_transfer
\`\`\`

A promptless ON_INPUT step is legal. Add ELSE when every message must be
consumed. Without ELSE, unmatched input remains parked on the same step and the
compiler emits a warning.

\`execution.max_flow_iterations\` counts accepted step-to-step transitions
cumulatively across customer messages and restored sessions. Runtime refuses the
next nonterminal transition that would exceed the limit. Terminal completion and
an intercepted handoff remain allowed at the exact ceiling; parent and child
agent threads use independent counters.`,
  'mcp/platform-contract': `# Platform Contract for MCP Repair Tools

The MCP package can inspect local folders, zip archives, or import payloads without requiring callers to manually build a file map.

Package inputs accepted by repair tools:
- path: absolute or relative path to a project folder or .zip file.
- files: object mapping relative file paths to UTF-8 file content.
- data.files: import-style payload file map. This is normalized the same way as files.

Normalization rules:
- Backslashes are converted to forward slashes.
- Absolute paths, null bytes, and .. path traversal are rejected.
- Common archive wrappers, including nested wrappers such as repo-main/src/, are stripped when they contain project.json, abl.lock, or a supported package content directory.
- Supported content directories include agents, tools, behavior_profiles, config, core, connections, prompts, guardrails, workflows, evals, search, channels, vocabulary, locales, deployments, and environment.
- Skipped directories: .git, node_modules, dist, build, .turbo, __MACOSX.
- Skipped files: .DS_Store.
- Limits: 500 files and 1 MB per file in local MCP assembly.

Recommended Arch loop:
1. Build a new project with platform_projects. Use platform_agents, platform_feedback_templates, platform_prompt_library, platform_external_agents, platform_alerts, platform_omnichannel, platform_tools, and platform_config for direct resource edits. Use platform_import_export only for a whole project package creation/portability flow.
2. Optimize with platform_validate_package, platform_package_model, and debug_lint_abl.
3. Evaluate with platform_eval_* tools to run persona/scenario/evaluator/set/run workflows.
4. Debug with platform_connect, debug_traces, debug_get_errors, and debug_why_transcript_failed.
5. Analyze with debug_diagnose and debug_analyze_session, then patch and repeat until validation/evals are clean.`,

  'mcp/feedback-templates': `# Feedback Templates and Agent Editing

This embedded page is the offline MCP fallback for the connected Studio topic
\`abl-reference/rich-content-and-expressions\`. The connected topic is the full reference.

Use \`platform_feedback_templates\` to create, list, get, update, inspect references, and delete
project feedback templates. The template name is an exact, same-project DSL reference. Creating a
template alone does not display feedback. In an agent's feedback block, author:

\`\`\`abl
RICH_CONTENT:
  FEEDBACK:
    FEEDBACK_TEMPLATE: Post_Chat_NPS
\`\`\`

Create an agent with \`platform_agents:create\` (direct Studio POST). Read it with
\`platform_agents:get\` to obtain \`sourceHash\`, then use \`platform_agents:edit_dsl\`
with \`expectedSourceHash\` (explicit null for a new draft). The guarded edit uses Studio's
project and per-agent permissions and returns 409 on a stale revision. The older
\`save_dsl\` action remains for compatibility but writes through Runtime without Studio's
per-agent edit ACL or source-hash guard. Use \`edit_dsl\` for new edits.

Read \`references\` before rename or delete; the server refuses a change that breaks a
currently authored working copy. Published versions are outside that reference scan. Build a
version with project context so the compiler resolves the exact template name; an unknown name
fails the contextual build. Use project import only when importing a whole project package.`,

  'mcp/prompt-library': `# Prompt Library and Agent Pins

This embedded page is the offline MCP fallback for the connected Studio Prompt Library
feature. Studio and Runtime own permissions, version lifecycle, and prompt resolution.

For a library-backed agent in a new project:
1. Use \`platform_prompt_library:create\` with prompt metadata and an optional initial draft version,
   or use \`create_version\` on an existing prompt. Versions contain the Handlebars template.
2. Optionally use \`test\` or \`experiment\` with a configured \`tenantModelId\`; these calls may
   incur provider cost and prove only an ephemeral model result.
3. Use \`promote_version\` when the draft is ready. Draft and active versions can be pinned to an
   agent; archived versions cannot. Promotion/archive can return 409 if a draft agent or runtime
   filler config still references the affected active version.
4. Direct-create an agent with parseable DSL using \`platform_agents:create\`, then call
   \`platform_agents:set_prompt_ref\` with \`{promptId,versionId}\`. Call
   \`platform_agents:get_prompt_ref\` to read the saved ref and server-resolved hash. Passing
   \`promptRef:null\` clears it. A prompt does not affect an agent until pinned and a new agent
   version is built. Existing deployments keep their compiled prompt.
5. Read \`platform_prompt_library:references\` before archive/delete. It reports draft agents,
   agent versions and runtime filler refs; the server guard is authoritative. Publish/deploy the
   agent version and evaluate a real session separately.

Use project import only for a whole project package, never to create/edit one prompt or agent.
The older \`platform_agents:get\` reads Runtime agent data and does not show the library ref; use
\`get_prompt_ref\` for that verification. If a create-with-initialVersion, promotion or agent pin
returns an ambiguous error, read the prompt/versions or agent ref before retrying. The current
Runtime has no enforced 200-version cap despite an older feature-spec goal. Project runtime
\`filler.promptRef\` is a separate configuration path, not set by this tool.`,

  'mcp/project-completion': `# External Agents, Alerts, and Omnichannel

These are direct, project-scoped Studio operations. Use \`platform_projects:create\` once for
a new project, then call each feature tool to author its own resource. Do not import a
whole package for an agent edit or any single resource change.

External agents: create an entry with \`platform_external_agents:create\` using a stable name,
endpoint, protocol, and either \`authType:none\` or an existing opaque \`authProfileId\`.
Creation starts asynchronous card discovery; read the entry and call \`test_connection\`
when it is ready. A registry entry alone does not configure a live agent transfer. Configure
the calling agent's handoff separately, then run a real session test. Do not pass inline
credentials or assume a successful registry write proves reachability.

Alerts: first call \`platform_alerts:metrics\` for the target subject to discover allowed
metric IDs. Author a rule with that metric, condition, threshold, and typed email or webhook
destinations. Use an AuthProfile reference when a webhook requires authentication. Read the
rule list after a write. \`test\` evaluates the metric against current data but does not
deliver a notification. Read \`history\` for evaluations; prove notification delivery in a
separate live check.

Omnichannel: call \`platform_omnichannel:get_settings\` before patching policy. When no
settings document exists, Runtime may return effective defaults; an older Studio proxy may
return null for Runtime 404. Use \`update_settings\` to persist a deliberate patch. For a
signed mobile webhook, call \`put_mobile\` with an HTTPS endpoint and an AuthProfile reference;
read back the integration and use \`health_mobile\` or \`test_mobile\`. Use
\`expectedConfigVersion\` when updating, rotating, or deleting an existing integration.
\`rotate_mobile\` and \`delete_mobile\` require explicit confirmation. Mobile integration
configuration does not create an SDK channel, deploy an agent, or prove a live conversation.
Provider-specific channels and live session join are separate capabilities.

For a complete project, resolve credentials and agent dependencies first, build and deploy
versions, configure channel keys, then exercise the agent and destination end to end. Use
readback after each mutation; on an ambiguous error read state before deciding whether to retry.`,

  'mcp/project-build-playbook': `# Build a Complete Project with Arch MCP

This is the offline, client-neutral summary of the connected Studio topic
\`guides/arch-mcp-project-build\`. Claude, Codex, and other MCP clients use the same published
tool schemas. Read \`arch://guidance/v1/manifest\` (schemaVersion \`"1"\`), relevant
feature/tool details and \`plan-platform-operation\` before a multi-feature build. If the
client does not expose MCP resources or prompts, use \`debug_docs\` and tool descriptions.
Treat catalog support as executable only when implemented or verified; evidence level is test
maturity, not proof of the current project's state. Read \`validatesWith\` after each write.

Recommended order:
1. \`platform_connect\`, \`platform_workspaces:current\`, then
   \`platform_projects:create\` and \`get\`. For a guided SOP, use \`platform_arch_sop\` as
   an alternative project-creation path and inspect its resulting project.
2. Configure models with \`platform_config\`. Create AuthProfile metadata with
   \`platform_auth_profiles\`; complete secret or OAuth consent in secure Studio. Then create
   and test \`platform_integrations\` and \`platform_mcp_servers\` as needed. MCP-server
   tool discovery/import is distinct from whole-project import.
3. Build \`agent_tables\`, \`platform_tools\`, and \`platform_workflows\` if required. Publish
   and activate a workflow version separately; inspect execution IDs and human tasks.
   Use \`platform_knowledge_bases\` to create a KB, its linked sources, and inspect health before
   binding the generated SearchAI tool. Use \`platform_memory:list_declarations\` after authored
   MEMORY/REMEMBER rules; fact values require a runtime session.
4. Create \`platform_prompt_library\` versions, feedback templates, and external-agent
   registry entries before agent DSL references them. Test/pin a prompt version with
   \`platform_agents:set_prompt_ref\` and read it with \`get_prompt_ref\`. Use a feedback
   template's exact name in \`RICH_CONTENT: FEEDBACK\`; external-agent registry names must
   match handoff targets. A registry entry does not prove a live handoff.
5. Use \`platform_agents:create\`, read its source hash, then \`edit_dsl\` with
   \`expectedSourceHash\`. Set the project entry agent. Do not use project import or the
   older unguarded \`save_dsl\` for a normal agent edit.
6. Configure omnichannel policy/mobile webhooks, catalog-driven alert rules, and SDK keys
   and channels where needed. Alert test-fire does not send notifications; mobile health does
   not prove a conversation. Provider-specific channel provisioning lacks a direct MCP tool.
   Use \`platform_behavior_profiles\` before agent profile references, \`platform_guardrails\`
   for project policy and provider selection, and \`platform_inbox\` for authorized human tasks.
7. Use \`platform_versions:publish\` and read qualifications; \`create\` and \`promote\`
   are unsupported legacy actions. Create a typed \`platform_deployments\` manifest, read
   it back, then promote only after the intended environment is verified.
8. Run \`platform_eval_*\` preflight/runs/case review and a real session through the deployed
   channel. Inspect debug traces/history. Use \`platform_arch_auto_loop\` for governed repair.
   On an entitled isolated QA project, \`platform_insights_generator\` can dry-run and then
   explicitly save synthetic analytics with its preview token and configDigest.

See \`debug_docs\` topic \`mcp/complete-project-surfaces\` for the new feature boundaries.
For analytics and both custom pipeline families, read \`mcp/analytics-pipelines\` and
the connected \`guides/arch-mcp-analytics-pipelines\` topic.

After every mutation, use \`verify-platform-operation\` and its stated readback; do not blindly
retry ambiguous writes. \`platform_import_export:import\` is for an entire project package,
not a single resource edit. Live notification delivery, external transfer, mobile conversation
and provider channels require distinct verification.

Performance: read the manifest and only the relevant feature/tool detail during a normal build;
the full operations index is for broad discovery or audits. Prefer direct gets and
paged lists to repeated full scans. Keep writes to the same resource sequential. Use bounded
concurrent reads, stop on 429 until the tenant budget recovers, and read state before retrying a
timed-out write. Poll workflow/eval status at an interval rather than replaying execute/start.
Prompt tests and experiments call models; run only needed variants and account for provider cost.`,

  'mcp/import-contract': `# Import Preview and Apply Contract

Import endpoints are mounted under Studio project routes:
- POST /api/projects/:projectId/import/preview
- POST /api/projects/:projectId/import/apply

Payload fields:
- files: required file map after local MCP assembly.
- layers: optional array of supported layer names. Unsupported names return INVALID_LAYERS.
- deleteUnmatched: optional boolean. false maps to merge; true maps to replace.
- bindingResolutions: optional object keyed by resolution id.
- previewDigest: apply acknowledgement digest from preview.
- acknowledgedIssueIds: non-blocking preview issue ids acknowledged by the caller.

Apply acknowledgement rules:
- Blocking preview issues must be fixed before apply.
- Non-blocking issues require acknowledgement.
- For a new package, omit project.json and let the platform generate it. If project.json is
  included, it must be a complete platform-exported v2 manifest; a sparse object containing only
  format_version or entry_agent is not a valid v2 project manifest.
- The safe apply payload includes previewDigest and all non-blocking issue ids.
- platform_import_export auto-previews and auto-acknowledges non-blocking issues when confirm: true and no complete manual acknowledgement is supplied.
- Partial manual acknowledgement is treated as stale by default and replaced by a fresh preview unless autoAcknowledgeNonBlocking is false.

platform_validate_package with projectId returns importPreview details:
- previewDigest
- acknowledgedIssueIdsNeeded
- requiresAcknowledgement
- acknowledgementReady
- canApply
- missingAcknowledgementIssueIdCount
- suggestedApplyArgs

Use suggestedApplyArgs with platform_import_export import when you want explicit manual apply control.`,

  'mcp/behavior-profiles': `# Behavior Profile Package Contract

Agents attach standalone behavior profiles with:

USE BEHAVIOR_PROFILE: profile_name

Behavior profile files should be standalone ABL documents, typically under:

behavior_profiles/<name>.behavior_profile.abl

project.json should declare behavior profiles by name with a path, for example:

{
  "behavior_profiles": {
    "shared_voice": {
      "name": "shared_voice",
      "path": "behavior_profiles/shared_voice.behavior_profile.abl",
      "priority": 10,
      "when_summary": "Always available",
      "used_by": ["SupportAgent"]
    }
  }
}

The snippet above is only the behavior_profiles section to merge into a complete exported v2
project.json. Do not send a sparse project.json containing only format_version, entry_agent, or
behavior_profiles. For a new MCP-created project, omit project.json and let the platform generate
the manifest; include project.json only when starting from a complete platform export. Current
platforms normalize older sparse manifests for compatibility, but MCP authors should not generate
new packages in that legacy shape.

Compiler/import expectations:
- The profile document must exist in the package files.
- The agent USE BEHAVIOR_PROFILE name must match a declared/available profile.
- Preview diagnostics may report PROFILE_NOT_FOUND when the profile is referenced but not supplied as a package file.
- Behavior profile documents compile before agent attachment; invalid profile DSL is a package validation issue.

Repair workflow:
1. Use platform_package_model to list behaviorProfiles, profile references, and unresolvedRefs.
2. If an agent references a missing profile, add the profile file and project.json declaration or remove the USE BEHAVIOR_PROFILE line.
3. Use debug_lint_abl and platform_validate_package to catch syntax, dependency, and design issues before import apply.`,

  'mcp/complete-project-surfaces': `# Complete Project Surfaces via MCP

For any MCP client, inspect arch://guidance/v1/manifest and only the feature/tool details needed for the current stage. Use direct project tools for individual resources; platform_import_export is for complete exported project packages. After a write, read the affected resource before claiming it is saved. A 429 is an upstream request limit, not a new MCP retry loop; wait for Retry-After when returned. Never blindly retry an ambiguous write. A handled model failure makes debug_send_message report a failed turn; an authored ON_ERROR response to a validation error can still complete as an answered turn.

Knowledge Bases: platform_knowledge_bases:create creates a KB with a linked SearchAI index and tool. Read the returned searchIndexId; use add_text for inline policy/FAQ content, then list_documents and inspect KB health/activity until processing finishes. create_source with sourceType=web only creates a configuring source; it does not start a crawl. ID-based KB and source-index actions perform one ownership read to verify projectId. An indexed document and an actual agent retrieval need separate proof. Delete and rebuild require confirm=true.

Memory: platform_memory:list_declarations reads persistent-memory declarations derived from agent DSL. Author MEMORY and REMEMBER through platform_agents:edit_dsl with expectedSourceHash. A declaration alone does not store a value; run a session and verify remember/recall. Runtime's /api/v1/memory bridge requires a sandbox JWT and is unavailable to ordinary MCP project bearers.

Inbox: platform_inbox lists and gets caller-visible project human tasks, reads per-assignee responses, assigns, claims, resolves, and notifies again. A workflow or agent human node must produce a task first. Claim before resolving; use its authored decision/outcome. Read final task and workflow execution. Resolve/notify_again require confirm=true. The older platform_workflows actions still list and resolve workflow human tasks.

Behaviour Profiles: platform_behavior_profiles creates and edits validated raw or structured project profiles. Read usedByAgents before rename/delete; use USE BEHAVIOR_PROFILE: <exact name> in agent DSL, then build a new agent version. Direct profile edits do not import a package.

Guardrails: platform_guardrails lists and changes project policies and selected workspace providers. A rule needs guardrailName, kind=input/output/both and, for override=define, an executable check CEL expression, provider, or llmCheck. Example: {guardrailName:"block_password_request",kind:"input",check:"input.contains(\\"password\\")",action:"block"}. Runtime may discard incomplete rules, so read back the exact rule array before activation. Create a draft policy, activate with confirm=true, and test a matching turn with debug_traces showing the rule name. Inspect provider catalog and impact before deselection or scanner tuning. CRUD success alone is insufficient.

Insights Generator: platform_insights_generator:info checks entitlement and caps. dry_run returns a preview token and configDigest with written=false. save requires that token, the exact same config/digest and confirm=true; it adds synthetic ClickHouse sessions to the selected project. Use an isolated QA project. Save can partially write; inspect the original report/error and Insights query before any retry.

Already-supported stages: platform_prompt_library versions -> platform_agents:set_prompt_ref/get_prompt_ref -> new agent version; platform_feedback_templates exact name -> RICH_CONTENT: FEEDBACK; platform_integrations plus AuthProfile/test; platform_alerts metric catalog -> rule/test/history; platform_versions:publish -> platform_deployments:create with any published agent version in agentVersionManifest -> get/readback and deployed runtime verification.`,

  'mcp/analytics-pipelines': `# Analytics and Pipelines with Arch MCP

Connected full guide: guides/arch-mcp-analytics-pipelines. Inspect the live schema and arch://guidance/v1/tools/{toolName} before writing.

There are three distinct build surfaces: platform_workflows for agent automation/human approvals; platform_pipelines for durable project data and analytics graphs; platform_ingestion_pipelines for a SearchAI Knowledge Base's extraction/chunking/enrichment/embedding/indexing flows. Do not use project import for a single pipeline edit.

platform_analytics is read-only: report gives metrics/events/sessions/cost/generations/table catalog, insights gives timeseries/outcomes/contained-cost, pipeline_report supports only Runtime's built-in pipeline types, and evaluated_conversations counts distinct evaluated sessions. Choose knownSource=production, eval or synthetic when separating populations. An empty report may mean no data for the selected period.

For a durable custom pipeline: discover nodes/triggers/templates, create a project draft, update a valid graph and optional analytics manifest, activate, start a test with an active trigger ID, then poll get_run or run_detail. Use project_runs/run_health/compare_runs for run evidence. Custom output is read with output_schema then query_output using a bounded time range; built-in pipeline_report does not query custom output. A manifest registration without output rows is not data proof.

For KB ingestion: create/get the KB, list its pipelines, create a named draft copied from the default, update flows, validate, test_selection, check fallback_status, publish with confirm=true. Publishing affects future ingestion. Reindex is a separate confirmed bulk action for existing documents; it can outlast a proxy deadline, so read pipeline and document state before any retry. Inspect documents and KB health/activity, then verify retrieval in an agent session.

platform_insights_generator creates synthetic QA sessions only after info, dry_run, and a confirmed save on an isolated entitled project. It is not an analytics reader. Avoid parallel writes to the same resource, read back after ambiguous timeouts, honor upstream 429 Retry-After, and page bounded output reads.`,

  'mcp/abl-repair-loop': `# Arch ABL Repair and Eval Loop

Arch's MCP tools are designed for iterative ABL repair, not only import troubleshooting.

Suggested workflow:
1. platform_package_model: inspect what the compiler sees.
2. debug_lint_abl: find design risks such as empty RESPOND, empty finalize steps, undeclared handoff-condition variables, side-effect tool chains, and tool-call plus customer-text reasoning risks.
3. debug_why_transcript_failed (or alias debug_diagnose_transcript): correlate transcript symptoms to ABL file/line causes, including finalize -> COMPLETE -> RESPOND: "".
4. platform_validate_package: run platform validation and import preview when projectId is available.
5. platform_eval_personas, platform_eval_scenarios, platform_eval_evaluators, platform_eval_sets, and platform_eval_runs: generate or run eval assets.
6. platform_eval_runs with action "cases": drill from a failing heatmap cell into diagnosticTranscript, conversation, traceEvents, toolCalls, trajectory, and evaluator scores.
7. Patch the local package and repeat until validation and evals agree.

The key debugging question is: what does the compiler see?

Use platform_package_model for:
- agents
- tools
- handoffs and delegates
- memory variables
- behavior profile references
- compiled flow steps
- constraint observability: raw constraint bullets, parsed constraint AST, inert parser warnings, compiled IR constraints, and runtime-check phases
- unresolved references
- compiler diagnostics

Constraint contract facts surfaced by package model and validation:
- rawConstraints counts authored CONSTRAINTS bullets.
- parsedConstraints counts only REQUIRE/WARN/LIMIT/RESTRICT entries parsed into the AST.
- inertConstraintWarnings identifies plain CONSTRAINTS bullets that are ignored by the constraints compiler.
- compiledRuntimeConstraints counts entries that reached compiled ir.constraints.constraints.
- phaseSemantics.labelsOnly is true: always: and named phases are readability labels today, not lifecycle hooks.
- runtimeChecks shows the semantic runtime surfaces: state-context checks, before_tool_call checkpoints, before_response checkpoints, and after_tool_result checks.

Tool contract facts:
- side_effects plus confirmation controls user approval flow; it is not an authorization policy.
- identity_tier_required is the current identity gate. Generic tool requires/effects authorization policy is not modeled here.`,

  'mcp/agent-tables': `# Agent Tables for Arch MCP

Agent Tables are typed, durable, queryable project data stores backed by the platform. Arch exposes them through the agent_tables MCP tool and should use agent_tables(action: "availability") first when a user reports TABLE_UNAVAILABLE.

Best-fit use cases:
- Use Agent Tables when an agent needs durable structured rows it can query, update, and reuse over time: customer preferences, support tickets, bookings/orders, product catalogs, case queues, workflow state, and disruption/exception tracking.
- Use project scope for shared catalogs, configuration, and operational queues; end_user scope for per-customer preferences, orders, and tickets across channels; session scope for short-lived scratch rows in one conversation.
- Do not use Agent Tables for a single memory value (use FactStore/REMEMBER), entity-extraction value lists (use Lookup Tables), full-text/vector/document search (use SearchAI or Knowledge Bases), large blobs/files (use attachments/object storage), or analytics/aggregations (use analytics/SearchAI).

Availability gates, in order:
1. Global emergency switch: if blocked, Agent Tables is intentionally off for the runtime.
2. Infrastructure: Agent Tables exists only when the runtime has Postgres data and DDL connections configured. Do not surface connection strings.
3. Tenant/project config: the tenant entitlement and project overrides must resolve to enabled.
4. Environment: never blocks. Dev, staging, and production deployments, and the public Tools API calling into any of them, read and write the same production rows, so a write through a dev deployment changes production data. Only Studio debug and eval/synthetic sessions are isolated, each in its own per-session overlay. Table schemas exist only in the production catalog.

Storage model:
- The physical store is a fixed at_* schema; a user table is catalog metadata plus rows.
- Data is tenant/project isolated. Scope keys are derived by the server, never supplied by the caller.
- Sensitive values are encrypted/redacted; reveal requires explicit permission and is audited.

Table model:
- A table has name, displayName, optional description, scope, schemaVersion, and columns.
- Scopes are project, end_user, and session. Project scope is shared by the project. End-user scope is per contact/customer identity. Session scope is one conversation/scratch space.
- Workflow tool nodes can use project-scoped table tools directly. End-user or session tables must go through an agent session with identity.

Column model:
- Types: string, integer, number, boolean, datetime, enum, reference, json.
- Flags: required, indexed, unique, sensitive.
- Indexed fields may be filtered/sorted. Unique implies indexed. Sensitive excludes unique. JSON excludes indexed and unique. Reference columns require reference metadata and are not for sensitive values.
- Additive schema changes bump schemaVersion. Add column and add index are supported. Destructive drop/retype/enum changes are blocked unless a future migration path explicitly supports them.
- TABLE_SCHEMA_VERSION_MISMATCH means the tool binding/deployment must be refreshed against the current schema version.

Tool binding model:
- Agent tools use type: table and bind a table, scope, schema version pins, and allowed operations.
- Empty operations means read-only get/query/count.
- Write operations include insert, update, upsert, delete, bulkInsert, bulkUpsert, bulkDelete.
- The caller supplies values, filters, row IDs, rowVersion, and query parameters only. The caller must never supply tenantId, projectId, environment, contactId, sessionId, scopeKey, tableId, runIdKey, SQL state, or physical storage identifiers.

Query rules and SQL:
- Structured query supports filters, predicate trees, sort, limit, cursor, and count.
- SQL text is accepted only when query evolution is enabled. The parser compiles bounded SELECT/INSERT/UPDATE/DELETE into table IR before execution.
- SQL templates must use placeholders for caller values and must not accept raw caller SQL.
- Filtering/sorting on unindexed columns is rejected. Sensitive columns allow constrained equality lookup paths only when enabled and authorized.

MCP tool actions:
- availability: explain whether Agent Tables is usable and name the blocking gate.
- list/describe: inspect table definitions, columns, scopes, schemaVersion, and capabilities.
- create/update/migrate/delete: manage table definitions. Delete requires confirm=true.
- insert/query/get_row/update_row/delete_row/upsert/reveal: manage project-scoped row data through Runtime APIs. Delete row requires confirm=true; reveal requires sensitive reveal permission.

Safety rules:
- Never expose Postgres URLs, tokens, raw sqlstate, key material, or physical at_* internals to the user.
- Never expose decrypted sensitive values except through the explicit reveal action after Runtime authorization and audit.
- Prefer least privilege operations. Do not add write/delete operations to an agent table tool unless the user explicitly needs mutation.
- Use availability before attempting mutation when the environment or project enablement is unknown.`,
};

export const DOC_TOPICS: EmbeddedDocTopic[] = [
  {
    id: 'abl/flow-lifecycle',
    title: 'FLOW Retry and Lifecycle Contract',
    category: 'ABL Fallback',
  },
  { id: 'mcp/platform-contract', title: 'MCP Platform Contract', category: 'MCP Fallback' },
  {
    id: 'mcp/feedback-templates',
    title: 'Feedback Templates and Agent Editing',
    category: 'MCP Fallback',
  },
  { id: 'mcp/prompt-library', title: 'Prompt Library and Agent Pins', category: 'MCP Fallback' },
  {
    id: 'mcp/project-completion',
    title: 'External Agents, Alerts, and Omnichannel',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/project-build-playbook',
    title: 'Build a Project with Arch MCP',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/complete-project-surfaces',
    title: 'Complete Project Surfaces via MCP',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/analytics-pipelines',
    title: 'Analytics and Pipelines with Arch MCP',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/import-contract',
    title: 'Import Preview and Apply Contract',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/behavior-profiles',
    title: 'Behavior Profile Package Contract',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/abl-repair-loop',
    title: 'Arch ABL Repair and Eval Loop',
    category: 'MCP Fallback',
  },
  {
    id: 'mcp/agent-tables',
    title: 'Agent Tables MCP Guide',
    category: 'MCP Fallback',
  },
];

export function searchDocumentation(query: string): Array<{
  id: string;
  topic: string;
  title: string;
  category: string;
  excerpt: string;
}> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  const queryTokens = fallbackSearchTokens(normalized);
  const results: Array<{
    id: string;
    topic: string;
    title: string;
    category: string;
    excerpt: string;
    score: number;
  }> = [];

  for (const topic of DOC_TOPICS) {
    const content = ABL_DOCS[topic.id] ?? '';
    const normalizedTitle = topic.title.toLowerCase();
    const normalizedContent = content.toLowerCase();
    const titleMatch = normalizedTitle.includes(normalized);
    const exactContentIndex = normalizedContent.indexOf(normalized);
    const matchedTokens = queryTokens.filter(
      (token) => normalizedTitle.includes(token) || normalizedContent.includes(token),
    );
    const requiredTokenMatches = Math.min(MIN_FALLBACK_SEARCH_TOKEN_MATCHES, queryTokens.length);
    if (
      !titleMatch &&
      exactContentIndex === -1 &&
      (requiredTokenMatches === 0 || matchedTokens.length < requiredTokenMatches)
    ) {
      continue;
    }

    const firstMatchedToken = matchedTokens.find((token) => normalizedContent.includes(token));
    const contentIndex =
      exactContentIndex !== -1
        ? exactContentIndex
        : firstMatchedToken
          ? normalizedContent.indexOf(firstMatchedToken)
          : -1;
    const start =
      contentIndex === -1 ? 0 : Math.max(0, contentIndex - FALLBACK_SEARCH_EXCERPT_CONTEXT_CHARS);
    const end =
      contentIndex === -1
        ? Math.min(content.length, FALLBACK_SEARCH_EXCERPT_TRAILING_CHARS)
        : Math.min(
            content.length,
            contentIndex +
              (exactContentIndex !== -1 ? normalized.length : (firstMatchedToken?.length ?? 0)) +
              FALLBACK_SEARCH_EXCERPT_TRAILING_CHARS,
          );
    results.push({
      id: topic.id,
      topic: topic.id,
      title: topic.title,
      category: topic.category,
      excerpt: `${start > 0 ? '...' : ''}${content.slice(start, end).trim()}${end < content.length ? '...' : ''}`,
      score: (titleMatch ? 100 : 0) + (exactContentIndex !== -1 ? 50 : 0) + matchedTokens.length,
    });
  }

  return results
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
    .map(({ score: _score, ...result }) => result);
}
