# packages/mcp-debug — Agent Learnings

## 2026-10-08 — Guidance ships as a skill set, installed all-or-nothing (ABLP-6025)

**Category**: guidance | skills | installer | compatibility
**Learning**: `skills/` holds one directory per skill; `listBundledSkills` discovers every directory with a `SKILL.md`, and each skill gets its own hash-owned `.arch-mcp-guidance.json`. `installAllGuidance` plans every skill before the first write and removes skills it wrote if a later write fails; `uninstallAllGuidance` validates every Arch-owned skill before removing any; by default it also covers Arch-owned skills a newer package no longer bundles, and it skips (and reports) same-named directories without an Arch manifest instead of failing. The CLI rejects unknown or `--flag=value` arguments, because an ignored `--skill` typo would widen the command to every skill. That keeps the packaged "every failure is non-mutating" contract for the whole set. Re-running `install` upgrades an earlier version's skill in place only when its owned files are unchanged, its client/scope match, and the directory holds no files Arch did not install; the old copy is kept in a sibling backup until every skill in the call is written. Uninstall tolerates owned files that are already missing, so an interrupted uninstall can be re-run. The single-skill `installGuidance`/`uninstallGuidance` API stays, defaulting to `arch-platform`, and manifest file keys sort by code point so existing `arch-platform` manifests keep their shape. Skill content ships in a public npm package: no customer names, incident identifiers or Jira keys (guarded by `guidance-skill-set.test.ts`).
**Files**: `src/guidance-installer.ts`, `bin/arch-mcp-guidance.ts`, `skills/arch-*/`, `src/__tests__/guidance-skill-set.test.ts`, `src/__tests__/guidance-package.e2e.test.ts`
**Impact**: Add a skill by adding `skills/<name>/SKILL.md` (frontmatter `name` equal to the directory), `agents/openai.yaml` and optional `references/`; update `EXPECTED_SKILLS` in both guidance tests and route to it from `arch-agent-guide`. Keep every task skill's `## Output contract` and glossary requirement. The set covers the router, explain-session, experience-contract, topology, context-budget, latency-cost, voice-design (with a preview-features reference), eval-catalog (with a comprehensive-evals reference), release-check, tool-design, workflow-design and knowledge-search.

## 2026-09-24 — Direct project resources are distinct from package import

**Category**: MCP | authoring | compatibility | feedback
**Learning**: Project import is a whole-package operation and can replace unrelated project state. Agent creation uses the Studio project agents POST; an opt-in `edit_dsl` uses Studio PUT with an explicit `expectedSourceHash` and existing per-agent ACL. The older Runtime `save_dsl` action remains callable for compatibility but lacks those guards. Feedback templates have six direct Studio-backed actions; the template's exact `name` is referenced under `RICH_CONTENT: FEEDBACK` in agent DSL, and a template alone does not render a survey. The reference scan covers authored working copies, not all published versions.
**Files**: `src/tools/platform-agents.ts`, `src/tools/platform-feedback-templates.ts`, `src/knowledge/catalog.ts`, `src/docs/index.ts`
**Impact**: Add future project resource adapters as typed direct actions, keep legacy-v1 discovery frozen, and test direct route effects plus knowledge/dependency guidance. Do not recommend import for single-resource edits or claim release-wide reference coverage from the working-copy lookup.

## 2026-09-08 — Live trace retention must be explicit (ABLP-4531)

**Category**: MCP | traces | bounded-buffer | compatibility
**Learning**: `debug_traces` reads bounded live buffers, not durable history. The
response therefore keeps `total` scoped to retained matches and adds a
`retention` object (`max_size`, `retained_count`, `evicted_count`, and
`is_truncated`). Top-level `is_truncated` is true when either paging or ring
eviction makes the result incomplete. Search and recent reads are both
newest-first so offsets have one ordering contract. Preserve the existing input
schema and legacy response keys when extending this metadata.
**Files**: `src/client/event-buffer.ts`, `src/store/trace-store.ts`, `src/tools/traces.ts`

**Impact**: Do not describe a bounded MCP read as complete after ring eviction,
and do not infer a durable total from the retained buffer size. Intentional
buffer clears reset eviction state.

## 2026-09-07 — Debug tool response/schema contracts are locked in four places (ABLP-4531)

**Category**: MCP | contract | tests
**Learning**: Changing a debug tool's input schema or response shape trips four
locked contract gates that must be updated together, or CI fails:

1. `knowledge-discovery.test.ts` `CURRENT_V2_CONTRACT_SHA256` — a per-tool
   schema sha256 map (schema change → update that tool's digest).
2. `session-history.mcp.test.ts` `LEGACY_DISCOVERY_SHA256` — sha256 over the
   legacy tool list minus `debug_session_history` (any tool schema change → new digest).
3. `operation-confidence.contract.test.ts` snapshot — records each tool's
   response `outcomeKeys` (response-shape change → `vitest -u`).
4. `session-history.mcp.test.ts` "locks representative empty ... results" —
   hard-codes `debug_traces` empty output; add new keys there too.
   The digests are intentionally not hand-computable; read the assertion's
   `Received` value and paste it in. `debug_traces` and `debug_get_current_state`
   now bound/paginate their output (offset + total + is_truncated; state byte-capped
   with typed truncation markers) — do not "simplify" the bounding away.
   **Files**: `src/tools/traces.ts`, `src/tools/state.ts`,
   `src/__tests__/traces-pagination.test.ts`, `src/__tests__/state-bounding.test.ts`

## 2026-09-10 — Analyzer rules must read the plan, not only queue acceptance (ABLP-4432)

**Category**: MCP | analyzer | multi-intent | observability-gap
**Learning**: `analyzeQueuedDispatches` keys on `multi_intent_queue_accepted`, so it only sees work
that reached queue _acceptance_. A specialist the model planned but that never got accepted emits no
acceptance event, so the analyzer honestly returned `issues: []` on a turn that dropped a customer
request. Runtime already emits the planning evidence — `multi_intent_plan_built`
(`targetCount`, `targets[]`), `multi_intent_queued` (`queuedIntents[]`), `multi_intent_queue_seeded`
(`queueEntries[]`), `multi_intent_target_resolved` — and none of it was consumed; those four names
were not even in `TraceEventType`. No Runtime change was required.
**Files**: `src/tools/analysis-rules.ts`, `src/types.ts`, `src/__tests__/analysis-rules.test.ts`

**Impact**: When adding an orchestration rule, check which lifecycle stage its trigger event sits
at; a rule anchored downstream of the failure cannot observe it. Exclude targets already covered by
a neighbouring rule (acceptance vs plan) so one dropped task yields one issue. `debug_traces`
`types` is `z.array(z.string())`, not an enum, so adding `TraceEventType` members does not churn the
four locked contract digests.

## Package Info

- **Package name**: `@koreai/arch-mcp-tools` (NOT `@abl/mcp-debug`)
- **Build**: `tsc` (standard TypeScript compilation)
- **Test**: `vitest` — tests in `src/__tests__/`

## Gotchas

- The npm package name is `@koreai/arch-mcp-tools`, not what the directory name suggests. Use this for `pnpm build --filter=`.
- `fetchWithTimeout` default is 5s — fine for health checks, but too aggressive for auth endpoints on remote servers. Always pass explicit timeouts for auth/token calls (15s recommended).
- `deriveStudioUrl()` in platform-projects.ts rewrites runtime URLs to Studio URLs for project CRUD. If the URL can't be parsed, it should return the original URL unchanged, not fall back to localhost.
- Studio API helpers must keep remote server URLs on the connected origin (for example `https://agents-dev.kore.ai`) and only rewrite explicit local runtime ports to `5173`.
- The `platform-projects.ts` file may be concurrently modified (schema additions). Re-read before editing.
- Credential secret creation must use exclusive file creation (`openSync` with `wx`) and fall back to the existing file on `EEXIST`; otherwise first-run concurrent device auth can encrypt credentials with a secret that gets overwritten by another process.

## Patterns

- Auth cascade: explicit token -> stored credentials -> device auth (RFC 8628)
- `fetchWithTimeout(url, options, timeoutMs)` — third param is timeout in ms, defaults to 5000
- Prefer injected HTTP operations in tool tests instead of `vi.mock('../utils/fetch.js')`; `platformTools`, `debug_docs`, `platformValidatePackage`, `platformImportExport`, package repair tools, eval tools, and `auth-client` have mock-free injected seams that record URL/options/timeout while the production defaults still call the real fetch and credential utilities.
- `platform_workspaces` tests should inject credential read/write dependencies through the tool handler instead of mocking `src/client/credentials.ts`; keep global `fetch` as the external HTTP boundary.
- Credential-store tests should use temp `XDG_CONFIG_HOME`/`HOME` directories and real files instead of mocking `node:fs`; the credential path helpers resolve environment variables at call time.
- WebSocket client tests can use an in-process `WebSocketServer` on `127.0.0.1:0` to validate subprotocols, sends, and dispatch without mocking the `ws` package.

## 2026-09-24 — Battle QA Must Follow Through to Runtime Evidence

**Category**: MCP contracts | live QA
**Learning**: An HTTP 200 can hide failure: Prompt Library test returns `success:true` with zero successful panes, and Runtime can send fallback text with an `agent_error_handled` trace. Convert those cases to explicit MCP failures. SearchAI source creation does not ingest a web page; inline text requires document ingestion plus document/KB health checks. Runtime silently discards incomplete guardrail rules, so MCP must require `guardrailName` and an executable check and read back the persisted rule array. A policy block is proven by a trace naming the rule, while an indexed KB requires processing and retrieval proof.
**Evidence**: `docs/sdlc-logs/arch-mcp-battle-2026-09-24/installed-mcp-run.jsonl` and `report.md`.

## 2026-09-07 — A Tool Result Must Match What Happened

**Category**: contract | error-handling | observability
**Learning**: Two failure modes made this package report outcomes it had not verified. (1) A failed HTTP
call set the top-level `error` to the bare status line and left the cause in `body.error`; agent callers
report the top-level string, so `STAGING_FAILED: two records share the same unique key` reached a
customer as "generic IMPORT_FAILED, the platform is broken". (2) `debug_send_message` answered
`success: true` whenever a response frame arrived, so a runtime turn that ended in a fallback apology
after `execution.failed` looked identical to a real answer — which also silenced every
`successField: true` assertion in the QA suite. Derive the reported outcome from evidence the client
already holds (the response body, the session trace events), and bound turn attribution to the current
message.
**Files**: `src/tools/upstream-error-detail.ts`, `src/tools/turn-outcome.ts`,
`src/tools/platform-import-export.ts`, `src/tools/interaction.ts`
**Impact**: `debug_send_message` now always returns `turnStatus`, and `success` is `false` for a turn the
runtime failed — a deliberate contract change; update envelope assertions and the
operation-confidence snapshot in the same edit. Apply `buildUpstreamErrorMessage` to the remaining
tools that still return only a status line (the MCPQA-006 family).

## 2026-09-02 — Analyzer Fixes Need Clean-Installed Artifact Proof

**Category**: release | observability | compatibility
**Learning**: Source-level chronology tests do not prove the version launched by `npx` or an MCP
client. ABLP-4519 reproduced the old negative-duration calculation in published 1.5.0 while the
reviewed 1.5.1 source was already correct. Chronology-sensitive release regressions must execute the
handler from the suite's clean-installed tarball and bind the observation to the MCP-advertised
package version.
**Files**: `src/__tests__/guidance-package.e2e.test.ts`, `src/tools/analysis.ts`,
`src/tools/persona.ts`
**Impact**: Preserve newest-first trace browsing and the ABLP-4441 timestamp normalization. Add
artifact-level assertions to the existing suite-scoped pack/install fixture rather than creating a
parallel build or changing duration arithmetic to hide a stale release.

## 2026-09-02 — Offline MCP Docs Need Scenario Retrieval, Not Exact Phrases

**Category**: docs | fallback | search | runtime
**Learning**: The standalone MCP package cannot assume connected Studio docs are
available. High-impact ABL lifecycle contracts need a compact embedded fallback,
and fallback search must rank multi-token natural questions instead of requiring
one exact substring. Preserve Studio as the authoritative full reference while
testing connected, disconnected, exact-term, and natural-language retrieval.
**Files**: `src/docs/index.ts`, `src/__tests__/docs.test.ts`
**Impact**: New embedded topics should remain source-backed and narrow, include
the connected Studio topic identifier, and prove at least 85% four-metric
coverage for changed fallback-search logic.

## 2026-07-20 — Generic MCP Discovery Mirrors A Domain Registry

**Category**: project-builder | MCP | resources | prompts | compatibility
**Learning**: Public project building has exactly two generic top-level tools. Static describe,
provider resources, and prompts derive from the immutable provider registry; live project resources
and tool actions renegotiate Studio contract 1.1 on every request and then use the provider's
allow-listed route adapter. Workflow is the first production provider, not a branch in the shared
server. JSON text and structured envelopes must remain semantically identical.
**Files**: `src/tools/platform-project-builder.ts`, `src/project-building/studio-transport.ts`,
`src/project-building/discovery.ts`, `src/server.ts`
**Impact**: Add future capabilities by registering a provider and authoritative Studio reporter.
Do not add feature-specific top-level orchestration tools, cache capability negotiation across
origins/tokens, probe project routes after an ambiguous capability response, or alter legacy string
tool results.

## 2026-05-17 — Distributed MCP Must Stay Thin

**Category**: architecture
**Learning**: The MCP package is distributed outside the platform and must not depend on private workspace compiler/import packages for ABL package diagnostics. Put compiler-backed validation, design linting, transcript diagnosis, and compiler-model introspection behind Studio API endpoints, then keep MCP tools as path/file-map readers plus HTTP wrappers.
**Files**: `src/tools/platform-validate-package.ts`, `src/tools/platform-package-model.ts`, `src/tools/debug-lint-abl.ts`, `src/tools/debug-why-transcript-failed.ts`, `src/utils/package-files.ts`, `src/utils/studio-api.ts`
**Impact**: Future MCP diagnostics should prefer server-owned endpoints and include clear 404 hints for old platform versions. The MCP layer should help operators loop over traces, eval output, and ABL patches without reimplementing compiler/design-analysis logic client-side. Do not import `@abl/compiler`, `@abl/core`, or `@agent-platform/project-io` into this package just to mirror platform behavior.

## 2026-06-02 — Local Runtime Health Uses `/health/live`

**Category**: health-probes | compatibility
**Learning**: `runtimeHealthCheck()` is a localhost reachability check for operator feedback, not a dependency readiness check. It should call Runtime `/health/live` and expect the minimal liveness payload (`{ status: "live" }`) instead of depending on `/health` diagnostics.
**Files**: `src/client/http-client.ts`, `src/tools/connect.ts`, `src/__tests__/http-client.test.ts`, `src/__tests__/connect.test.ts`, `src/__tests__/fetch.test.ts`
**Impact**: Future MCP connection tooling should keep remote URLs on the auth/WebSocket path and use `/health/live` only for local fast-fail checks; do not parse build or dependency details from public probes.

## 2026-06-24 — Standalone Trace Union Needs Analytics Additions

**Category**: trace-registry | compatibility
**Learning**: The distributed MCP debug package intentionally inlines trace event unions for standalone publishability. When shared-kernel adds a runtime-emitted trace domain such as analytics, add the literal to `src/types.ts` so trace filters and event buffers accept the new event without requiring private workspace imports.
**Files**: `src/types.ts`
**Impact**: Future shared-kernel trace-domain additions need a quick MCP debug propagation pass unless the package has moved to a generated/public trace contract.

## 2026-06-25 — URL Scheme Rewrites Must Be Scheme-Anchored

**Category**: security | url | compatibility
**Learning**: `deriveUrls()` should rewrite only URL schemes (`http:`/`https:`/`ws:`/`wss:`), not arbitrary leading text. This preserves support for local and remote Runtime URLs while avoiding broad string replacements that static analysis correctly treats as risky.
**Files**: `src/utils/url.ts`
**Impact**: Future URL helpers in the distributed MCP package should use `URL` parsing or scheme-anchored replacements and keep invalid/unparseable inputs flowing through existing compatibility behavior.

## 2026-06-27 — Eval Preflight Sanitizer Must Track Studio

**Category**: evals | compatibility | preflight
**Learning**: The MCP eval tools may receive raw preflight diagnostics from
older Studio deployments, so its standalone sanitizer must keep parity with
Studio's public check vocabulary. Map internal `judge_token_split_schema` to
`usage_telemetry` and `voice_runner` to `voice_eval_execution` before returning
operator-facing JSON.
**Files**: `src/utils/eval-preflight-sanitizer.ts`,
`src/__tests__/platform-evals.test.ts`
**Impact**: Future eval preflight checks need duplicate sanitizer updates in
Studio and MCP until both consume a shared public contract. Treat raw table,
column, provider, tenant, and env-var text as non-public.

## 2026-06-27 — Model Availability Preflight Sanitizer Parity

**Category**: evals | compatibility | preflight
**Learning**: `provider_model_availability` is an internal Pipeline Engine
check for cases where model resolution succeeds but the live provider would
reject the selected model. MCP maps it to Studio's public
`model_configuration` category and strips retired model IDs/provider names from
older/raw Studio preflight responses.
**Files**: `src/utils/eval-preflight-sanitizer.ts`,
`src/__tests__/platform-evals.test.ts`
**Impact**: Keep MCP public readiness output in lockstep with Studio. Any
Pipeline Engine preflight check that includes operational IDs, provider names,
schema names, env vars, or tenant/project details needs explicit sanitizer
coverage here.

## 2026-06-30 — Credential Tests Must Own HOME Before Imports

**Category**: testing | credentials | isolation
**Learning**: Credential path helpers can capture macOS `HOME`-derived config
locations during module import. Credential-store tests that exercise real files
should create a temp HOME/XDG root before dynamically importing credential
helpers, then clean that same root between tests.
**Files**: `src/__tests__/credentials.test.ts`
**Impact**: Future MCP credential tests should avoid importing credential
modules at file top level when asserting filesystem isolation. Use real temp
files rather than platform mocks, but make the temp HOME lifetime file-scoped
so `env-paths` and related helpers cannot read a developer's stored
credentials.

## 2026-07-02 — Studio API Calls Need Same-Origin Headers

**Category**: studio-api | csrf | mcp | compatibility
**Learning**: Server-side MCP tools that POST to Studio APIs should send an
`Origin` header matching the derived Studio origin. Local Runtime URLs still
rewrite to the local Studio port via `deriveStudioUrl()`, while remote
deployments keep their connected origin. This satisfies Studio's browser CSRF
guard without weakening proxy policy or adding per-tool exceptions.
**Files**: `src/utils/studio-api.ts`,
`src/__tests__/studio-api.test.ts`,
`src/__tests__/package-repair-tools.test.ts`,
`src/__tests__/platform-validate-package.test.ts`,
`src/__tests__/platform-tools.test.ts`
**Impact**: Future tools that use Studio mutation or package-analysis APIs
should call `buildStudioHeaders(ctx, studioBase)` instead of hand-building
headers. Rebuild the package after source edits; long-lived MCP server
processes may still need restart before live probes pick up the new `dist`.

## 2026-07-20 — Lifecycle MCP Tools Mirror the Public CLI Contract

**Category**: lifecycle | distribution | compatibility
**Learning**: The canonical published package is `@koreai/arch-mcp-tools`; the older `@koredotcom/agents-mcp-tools` name in this file's historical package-info section is stale. This distributed package must remain standalone, so its existing `platform_versions` and `platform_deployments` adapters mirror the CLI's public Runtime contract without importing private workspace CLI code. Publish derives the same raw-DSL SHA-256 guard; deployment writes use the same typed manifest shape and confirmation policy.
**Files**: `src/tools/platform-versions.ts`, `src/tools/platform-deployments.ts`, `src/tools/index.ts`
**Impact**: Keep adapters thin and route-owned: retain returned version/deployment identifiers, never invent automatic rollback, and add parity tests whenever Runtime version or deployment Zod contracts change.

## 2026-07-20 — Public Builder Contracts Need Process-Level Compatibility Proof

**Category**: testing | mcp | studio | compatibility | isolation
**Learning**: A distributed MCP project-builder contract needs three distinct
proof layers: package contract/coverage tests, a spawned built MCP process that
crosses real Studio HTTP auth/project middleware, and a release lane against a
real immutable prior Studio version. For v1.1 the prior baseline is tag
`Artemis_1.1.0` at commit
`0f4d97e3fe66cff58614be7ef38158db4d635c23`; its missing builder route must
normalize to `STUDIO_CAPABILITY_UNKNOWN` without raw-body or primitive-tool
fallback. Only an explicit lower-version capability response is
`STUDIO_UPGRADE_REQUIRED`. Keep current and prior Studio persistence isolated, poll readiness,
fail fast, and clean only runner-owned PIDs/worktrees.
Use the explicit `--studio-url` process option when compatibility Studio runs on a port other than
the local 5173 default; this override applies to the project-builder Studio transport without
changing legacy primitive routing.
**Files**: `src/__tests__/project-builder.mcp.e2e.test.ts`,
`scripts/run-project-builder-e2e.mjs`,
`scripts/run-old-studio-compat.mjs`, `scripts/run-actor-upgrade-compat.mjs`
**Impact**: Future public MCP additions should pin an immutable server baseline,
retain JSON-text compatibility beside structured content, and prove actor
isolation at the authoritative Studio query boundary rather than only inside
the MCP adapter.

## 2026-07-24 — Project Inspection Is Not Operation Inspection

**Category**: project-builder | compatibility | release-evidence
**Learning**: `platform_project_builder(action="inspect", domain="project")` must inventory
authoritative project resources before any durable operation exists. Domain reporters need a
read-only project inventory path; they must not require, select, or persist a workflow-builder
operation just to inspect the project. Operation-specific dependency/readiness reports still use
the visible operation. Real-process tests also need explicit live-call budgets because Studio
cold-compiles routes and routinely exceeds Vitest's five-second unit default.
**Files**: `apps/studio/src/lib/arch-ai/workflow-builder/dependency-service.ts`,
`apps/studio/src/lib/arch-ai/project-builder/workflow-domain-reporter.ts`,
`src/__tests__/project-builder.mcp.e2e.test.ts`
**Impact**: Future providers should implement project inventory separately from durable operation
state, return `not_evaluated` rather than fabricated readiness when no operation exists, and keep
bounded release-lane timeouts explicit.

## 2026-07-24 — Immutable Lanes Need Ordered Bootstrap

**Category**: testing | compatibility | release-evidence
**Learning**: A frozen install is not enough to run an immutable monorepo worktree when workspace
packages publish `dist` entry points. Compatibility runners need an ordered, argv-only bootstrap
list so they can install the pinned lockfile, build Runtime's transitive workspace dependencies,
and prepare Studio's required distributions before starting services. Keep the singular bootstrap
command as a compatibility alias. Use a non-watch old Runtime command so startup validation
failures terminate and the runner can fail fast.
**Files**: `scripts/project-builder-runner-lib.mjs`, `scripts/run-old-studio-compat.mjs`,
`scripts/run-actor-upgrade-compat.mjs`, `scripts/README.md`
**Impact**: Future immutable provider lanes can add deterministic preparation steps without shell
composition, while preserving pinned-commit verification, bounded readiness, and runner-owned
cleanup.

## 2026-08-19 — Historical Tools Need a Verified Prior-Version Contract Intersection

**Category**: compatibility | MCP | runtime
**Learning**: A public MCP filter must not be sent to an older supported Runtime that silently
ignores it. Define the public v1 query surface as the source-verified current/prior intersection,
reject current-only fields with a strict MCP schema before HTTP, and assert filter semantics in the
immutable lane. When the generic Zod discovery converter cannot express bounds, defaults, or strict
objects, use a tool-local precomputed JSON Schema through a narrow optional registry field so legacy
tool discovery remains byte/deep-compatible.
**Files**: `src/tools/session-history.ts`, `src/tools/index.ts`, `src/server.ts`,
`scripts/session-history-runner-lib.mjs`
**Impact**: Future Runtime-backed MCP tools must prove that every advertised filter has the same
meaning on every supported server version; route existence alone is not compatibility evidence.

## 2026-07-24 — Compatibility and Actor-Upgrade Baselines Differ

**Category**: testing | migrations | compatibility
**Learning**: The immutable prior-Studio capability baseline can predate a feature, but an
actor-upgrade fixture must use the last immutable commit that still exposes the old write API. For
workflow-builder actor enforcement that commit is
`baa4271749e2e06e19d32835cb27c5ec5eee9443`; the Artemis capability baseline has no workflow-build
route. Keep runner-owned Mongo/Redis alive while old Studio stops, registered migrations run, and
current Studio starts. The upgrade database also needs the old release's genuine migration ledger:
a fresh database presents all historical migrations as pending and must not bypass forward-only
approval policy just to reach the feature migration.
**Files**: `scripts/project-builder-runner-lib.mjs`,
`scripts/run-actor-upgrade-compat.mjs`, `scripts/README.md`
**Impact**: Future upgrade lanes must distinguish protocol compatibility from data-upgrade
baselines, preserve transition infrastructure, and start from a release-owned migrated snapshot or
equivalent supported old-version initialization.

## 2026-08-05 — Command Readiness Success Tests Need Process-Startup Headroom

**Category**: testing | compatibility | process-readiness
**Learning**: A command-readiness success test must not assume a fresh Node subprocess can spawn
and exit within 100 ms. Under low-memory serialized pre-push load, a correct `process.exit(0)` probe
can exceed that threshold. Use the runner's bounded five-second probe window for the success path,
while retaining a short non-zero-exit row to prove readiness still times out with the expected
error code.
**Files**: `src/__tests__/project-builder-runner-lib.test.mjs`,
`scripts/project-builder-runner-lib.mjs`
**Impact**: Future process-runner tests should distinguish deterministic timeout behavior from
machine scheduling latency; tiny deadlines belong on injected probes, not real subprocess starts.

## 2026-07-22 — Environment and Workspace Changes Are Atomic Context Transitions

**Category**: auth | credentials | websocket | isolation
**Learning**: Serialize `platform_connect` and `platform_workspaces` transitions on
the shared debug context. Keep the published URL/token and old WebSocket live while
authenticating a candidate socket, then atomically persist scoped credentials, and
only then promote the candidate, publish the HTTP context, and clear session/trace
stores. A handshake or credential failure must only abort the unpublished candidate;
it must not require reconstructing the old connection. Fence WebSocket
callbacks and reconnect timers by connection generation so a superseded socket
cannot repopulate cleared context. Accept switched/refreshed credentials only when
the JWT tenant and subject match the requested tenant and current principal; never
inherit refresh/email metadata across server origins or subjects. MFA/SSO workspace
policy must resume through a purpose-bound device grant on the derived Studio API,
not a browser-cookie redirect returned by the tenant-switch endpoint.
**Files**: `src/client/auth-client.ts`, `src/client/credentials.ts`,
`src/client/websocket-client.ts`, `src/tools/connect.ts`,
`src/tools/platform-workspaces.ts`, `src/tools/workspace-switch-contract.ts`,
`src/utils/context-transition.ts`, `src/utils/platform-context.ts`
**Impact**: Future connection/workspace changes must return identity-aware
`activeTarget` plus `contextVersion`, require explicit `force=true` before changing
an active environment, and use dependency injection plus an in-process
`WebSocketServer` for candidate/generation regressions. Do not use internal module
`vi.mock` calls for these tests.

## 2026-07-22 — Remote Auth and Context Contracts Are Resource-Bounded

**Category**: auth | websocket | resource-safety | concurrency
**Learning**: Read remote auth/workspace bodies through a byte-bounded stream before
JSON parsing, cap workspace cardinality and every identity string, and require a
finite future JWT `exp` before persisting or publishing a switched context. WebSocket
candidate buffers need explicit message and byte bounds; a prepared replacement commit
must throw when promotion is no longer safe so callers can roll credentials back.
Refresh transitions must be single-flight per credential identity and tenant, then
compare-and-swap against the latest persisted context before saving.
**Files**: `src/utils/bounded-response.ts`, `src/tools/workspace-switch-contract.ts`,
`src/tools/platform-workspaces.ts`, `src/client/auth-client.ts`,
`src/client/websocket-client.ts`
**Impact**: Auth and workspace responses must define explicit byte/cardinality bounds
and validate contracts before allocation or mutation. Treat credential, transport,
and workspace updates as one rollback-capable transition.

# Arch MCP Tools — Guide for AI Agents

> Release target: `@koreai/arch-mcp-tools@1.5.0`. This is a substantial `1.x` feature release,
> not a breaking SemVer major. Package `1.5.0` continues to consume knowledge schema `v1`; always
> read `arch://guidance/v1/manifest` and fall back to legacy operations when that schema is absent
> or incompatible. Do not infer publication from repository versioning alone—the production npm
> promotion remains the release authority.

You are an AI agent (Claude Code, Codex, or similar) with access to the
**`arch-agent-platform`** MCP server, provided by the `@koreai/arch-mcp-tools`
package. It lets you **build, evaluate, optimize, debug, and analyze** projects on
the Kore.ai Agent Platform. This guide tells you how to drive the tools well.

> The tool surface is "Arch" — the personified operator for the platform. The MCP
> server key is `arch-agent-platform` and tools are prefixed `platform_*` and `debug_*`.

## Golden rules

1. **Connect first.** Call `platform_connect` before any other tool. Nothing else
   works until the WebSocket is connected and authenticated.
2. **Ask which environment if it isn't set.** If no `serverUrl` is passed and the
   `AGENTS_URL` env var is unset, ask the user which environment to use — do not guess:
   | Environment | URL |
   | ----------- | -------------------------------- |
   | Production | `https://agents.kore.ai` |
   | Dev | `https://agents-dev.kore.ai` |
   | Staging | `https://agents-staging.kore.ai` |
   | QA | `https://agents-qa.kore.ai` |
   | Local Studio | `http://localhost:5173` |
   For local Studio testing, set `AGENTS_URL=http://localhost:5173` in the MCP
   server env or pass `serverUrl: "http://localhost:5173"` to `platform_connect`.
   Treat localhost as a per-session override, not a production default.
3. **Auth is automatic.** `platform_connect` tries, in order: an explicit `authToken` →
   stored credentials (scoped to the server and principal) → device auth (opens a browser and
   polls until approved, in the same call). You rarely need to pass a token.
4. **Errors are terminal — report them as-is.** If a tool fails, surface the error to
   the user. Do **not** invent workarounds, retry with raw REST/HTTP calls, or fabricate
   results. The MCP server is the only supported path.
5. **Keep context visible.** Surface `activeTarget` after connect, token refresh, or
   workspace switch so the user can verify environment, workspace, and principal.
   Never change an active environment without explicit `force=true`.

## Tool families

**Build** — create and change projects, agents, tools, config, versions, deployments:
`platform_projects`, `platform_agents`, `platform_tools`, `platform_workflows`,
`platform_auth_profiles`, `platform_integrations`, `platform_mcp_servers`, `platform_config`,
`platform_versions`, `platform_deployments`, `platform_import_export`,
`platform_workspaces`, `platform_sdk_channels`, `agent_tables`.

**Evaluate** — generate eval assets and run eval workflows:
`platform_eval_personas`, `platform_eval_scenarios`, `platform_eval_evaluators`,
`platform_eval_sets`, `platform_eval_runs`, `debug_harness_logs`.

**Optimize** — validate packages and inspect what the compiler sees:
`platform_validate_package`, `platform_package_model`, `debug_lint_abl`,
`debug_why_transcript_failed`, `debug_diagnose_transcript`.

**Debug** — connect to live sessions, trace failures, inspect execution state:
`platform_connect`, `debug_list_agents`, `debug_load_agent`, `debug_send_message`,
`debug_get_current_state`, `debug_traces`, `debug_get_span_tree`,
`debug_explain_decision`, `debug_get_flow_graph`, `debug_get_errors`,
`debug_list_active_sessions`, `debug_session`.

**Analyze** — explain docs, diagnostics, and health signals:
`debug_docs`, `debug_diagnose`, `debug_analyze_session`.

See `README.md` for the full per-tool description table.

## Playbooks (recommended tool sequences)

**Debug a failing conversation**

1. `platform_connect`
2. `debug_list_active_sessions` (find the session) or `debug_load_agent` (start a fresh one)
3. `debug_send_message` to reproduce
4. `debug_traces` / `debug_get_span_tree` to see what happened
5. `debug_get_errors` and `debug_explain_decision` to localize the cause
6. `debug_diagnose` or `debug_why_transcript_failed` for a correlated root-cause + fix

**Build or modify an agent**

1. `platform_connect`
2. `platform_projects` (pick/create the project)
3. `platform_agents` (`get` the DSL, then `save_dsl` your change) and `platform_tools` as needed
4. `platform_validate_package` / `platform_package_model` to confirm it compiles cleanly
5. `platform_versions` (`publish` with the current draft hash guard) → `platform_deployments` (typed create/promote/rollback/restore/retire)

**Build a workflow-backed agent project**

1. `platform_connect` → `platform_projects`
2. `platform_auth_profiles` (metadata/OAuth) → `platform_integrations` or `platform_mcp_servers`
3. `platform_mcp_servers(discover_preview → discover_import)` when MCP tools are required
4. `platform_workflows(create → publish → create_tool)`
5. `platform_agents(get → save_dsl)` to add the returned ProjectTool signature, then `platform_versions(create)` to compile it
6. `platform_tools(test)` and `platform_workflows(execute)` before deployment

Never put raw secrets in MCP tool arguments. `platform_auth_profiles(create)` may create only
`authType: "none"`; credential-bearing creation must return a secure Studio handoff. Complete secret
entry and OAuth consent through the secure Studio flow, then use opaque profile IDs in MCP calls.

**Public project-builder contract invariants**

- Keep this published package standalone. Public MCP ontology and presentation contracts live here; private Arch/harness schemas are build-time parity sources, not runtime dependencies.
- Live dependency graphs, readiness, operation state, grants, resume, and repair remain authoritative in Studio workflow-builder services. Do not reconstruct them by fanning out across primitive MCP tools.
- Add structured content and output schemas alongside JSON-in-text responses until legacy-client compatibility evidence supports a migration.
- Enforce creator-operation hiding at the authoritative Studio service/query boundary; the MCP adapter must not be the only cross-user isolation layer.

**Run an evaluation**

1. `platform_connect`
2. `platform_eval_personas` / `platform_eval_scenarios` / `platform_eval_evaluators` (assets)
3. `platform_eval_sets(action="targets")` to discover executable and disabled targets, then
   `platform_eval_sets` to create/update the suite with the selected typed `target`
4. `platform_eval_runs(action="create", target=...)` for an optional run-only override, then
   `start`, poll `status`, and read `get` / `heatmap` / cases for locked-target evidence

**Repair a project to a behavior target (SOP → ABL convergence)**

Offline-first loop — steer by _layer movement_, not the average score:

1. Normalize the SOP into per-scenario contracts (expected path, required context, tool order, fixtures, expected outcome, must-nots).
2. `platform_validate_package` / `platform_package_model` / `debug_lint_abl` — prove static safety **and** producer→consumer graph completeness on every reachable path.
3. `debug_load_agent` → `debug_send_message` → `debug_traces` / `debug_get_span_tree` — focused runtime transcripts for the target layer.
4. `debug_diagnose` / `debug_why_transcript_failed` — root-cause; classify the owner (SOP / tool / generation / model / prompt / validation / eval / judge / runtime).
5. Patch the **smallest** ABL surface that moves one layer via `platform_agents(save_dsl)` — surgical/lossless, source-backed, generic for the family.
6. Re-validate, re-run focused transcripts, then `platform_eval_runs` full matrix only when structurally safe. **Lock** the improved layer before expanding.

Golden repair rules: native `INTENTS`+`intent.category`+`HANDOFF` (never `GATHER routing_category`); bind every tool input to a proven producer; gate write tools behind policy + confirmation; render responses from typed outcome fields; accept a patch only if a target layer improves with no safety/runtime regression. **Full methodology: [`REPAIR-PLAYBOOK.md`](REPAIR-PLAYBOOK.md).**

## Reading results

- **Traces** (`debug_traces`) are the source of truth for what executed — filter by
  type, agent, text, error, or session.
- **Span tree** (`debug_get_span_tree`) shows the execution hierarchy; use it to see
  where time or control flow went.
- **Flow graph** (`debug_get_flow_graph`) renders the state machine (JSON or Mermaid) —
  useful for explaining routing, handoffs, and gather steps.
- **Decisions** (`debug_explain_decision`) explain _why_ the agent chose a branch.

## Install (for the user)

Add to `.mcp.json` or `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "arch-agent-platform": {
      "command": "npx",
      "args": ["-y", "@koreai/arch-mcp-tools"]
    }
  }
}
```

To pin an environment, add an `env` block with `AGENTS_URL` set to one of the URLs above.

## 2026-08-06 — MCP Publish Mirrors Companion-Aware Runtime Hashing

**Category**: lifecycle | versioning | compatibility | parity
**Learning**: When `platform_versions publish` derives its guard, it must prefer the non-empty `sourceHash` returned by Runtime and fall back to raw-DSL SHA-256 only for older agent responses. Explicit caller-supplied hashes continue to bypass the agent GET.
**Files**: `src/tools/platform-versions.ts`, `src/__tests__/platform-versions.test.ts`
**Impact**: Add parity rows whenever Runtime changes the agent-detail or publish concurrency contract; the distributed MCP adapter must stay standalone but behaviorally aligned with the CLI.

## 2026-08-19 — Durable History Must Stay Separate From Live Debug State

**Category**: tracing | compatibility | isolation | resource safety
**Learning**: Runtime already owns authorized durable session listing and merged memory/ClickHouse trace pages. Arch MCP historical access should be an additive, explicit read-only tool. Do not infer history from an empty local buffer, alter existing debug-tool contracts, or hydrate durable events into the bounded live `TraceStore`. Preserve Runtime page ordering across offset pagination, distinguish project-wide platform/API-key access from owner-scoped SDK-session access, and bound remote response count, bytes, and time.
**Files**: `src/tools/traces.ts`, `src/tools/subscription.ts`, `src/client/http-client.ts`, `src/client/event-buffer.ts`, `src/tools/session-history.ts`
**Impact**: Historical MCP adapters must remain standalone, project-scoped, failure-transparent, and compatible with old clients and mixed Runtime versions.

## 2026-08-19 — History Test Lanes Separate MCP Auth From Runtime SDK Auth

**Category**: testing | authentication | compatibility
**Learning**: The Arch MCP context currently carries bearer JWT/API-key credentials only. Do not claim an MCP SDK-session lane without adding explicit credential lifecycle and `X-SDK-Token` plumbing. Keep SDK ownership as a Runtime route regression; prove MCP client neutrality with standards SDK clients over in-memory and built stdio transports. For durable history, new integration/E2E authority requires real Mongo, Redis, and ClickHouse rather than relying only on HTTP storage shims.
**Files**: `src/client/http-client.ts`, `src/__tests__/project-builder-mcp-discovery.test.ts`, `src/__tests__/project-builder.mcp.e2e.test.ts`
**Impact**: Test specs must map credential type to an actually supported transport and distinguish route regression evidence from end-to-end MCP evidence.

## 2026-08-19 — Public History Reads Need Transport and Envelope Bounds

**Category**: resource safety | MCP contracts | errors
**Learning**: For historical reads, use one additive `getBoundedJson` path with a single deadline across headers and body, an incremental byte cap, and typed malformed-JSON errors that retain the received HTTP status. Normalize only the history envelope, preserve Runtime page order, and keep the generic GET/parser behavior unchanged for existing callers.
**Files**: `src/client/http-client.ts`, `src/utils/bounded-response.ts`, `src/tools/session-history.ts`, `src/server.ts`
**Impact**: Future remote MCP reads must prove declared and chunked over-limit behavior, late-body timeout, sanitized diagnostics, exact discovery bounds, and legacy caller compatibility.

## 2026-08-20 — Public Operation Knowledge Must Be Derived and Fail Soft

**Category**: knowledge | MCP contracts | compatibility | packaging
**Learning**: Derive public Arch operations from the same effective input schema used by `tools/list`; keep semantic ownership exhaustive and validate every operation, dependency, safety mode, evidence record, and verification reference against code. Provider-owned project-builder action modes remain authoritative. Construct and cache the catalog lazily for guidance reads so drift cannot disable legacy MCP behavior. Client guidance must be an explicit, hash-owned installation from the packed canonical skill—normal MCP startup never writes client files.
**Files**: `src/tools/index.ts`, `src/knowledge/`, `src/guidance-installer.ts`, `src/server.ts`, `skills/arch-platform/`
**Impact**: Future tool/action changes must update the validated knowledge census, the 45-tool compatibility digest, provider safety parity, bounded guidance projections, and clean-package installer tests in the same change.

## 2026-08-20 — Confidence And Verification Are Operation-Scoped Contracts

**Category**: knowledge | confidence | verification | testing
**Learning**: File existence or a tool-wide smoke test is not evidence that every action works. Keep an explicit `tool:action` confidence inventory independent from safety/schema metadata, and bind each actionable entry to a passing behavior contract that checks its handler outcome and exact transport effects (or to a stronger focused/protocol suite). Only operations with explicit protocol evidence may claim protocol-verified support. Verification guidance must also be keyed by `tool:action`: select a follow-up that can observe that action's result, name the identifiers/context it needs, and state the evidence required to claim success. A descriptive read cannot prove a row mutation, tool execution, live-external validation, or multi-asset import.
**Files**: `src/knowledge/confidence-evidence.ts`, `src/knowledge/verification-guidance.ts`, `src/__tests__/operation-confidence.contract.test.ts`, `src/__tests__/knowledge-catalog.test.ts`
**Impact**: Adding or changing an action requires its behavior evidence, safety/approval classification, and operation-specific verification contract in the same change; publication fails on any census drift.

## 2026-08-20 — RC Publication Must Preserve Full Version And Nested Npm Semantics

**Category**: release | packaging | compatibility | testing
**Learning**: The dev release rewrite must apply the complete prerelease version to both
`package.json` and MCP server metadata so initialization and installer ownership manifests describe
the artifact actually installed. An outer `npm publish --dry-run` exports
`npm_config_dry_run=true` into lifecycle tests; clean-package E2E must explicitly set it to `false`
for nested `npm pack` and `npm install` commands or npm reports a filename without creating the
tarball.
**Files**: `tools/release-mcp-tools.sh`, `src/tools/persona.ts`,
`src/__tests__/persona.test.ts`, `src/__tests__/guidance-package.e2e.test.ts`,
`src/__tests__/release-script.test.ts`
**Impact**: Every release candidate dry run must pass the same package/server version-parity and
clean-installed process tests as production before npm publication is allowed. Cleanup must fail
visibly and retain its recovery directory if any temporarily rewritten source file cannot be
restored.

## 2026-08-13 — Device Denial Is Terminal for MCP Polling

**Category**: auth | device-flow | compatibility
**Learning**: Runtime emits RFC 8628 `access_denied` after a persisted browser denial. The MCP auth client must stop polling immediately and return an actionable `platform_connect` restart message; treating denial like a transient error can hide the user's decision or waste the grant timeout.
**Files**: `src/client/auth-client.ts`, `src/__tests__/auth-client.test.ts`
**Impact**: Add an explicit terminal consumer branch and regression whenever Runtime introduces a device-token error code. Retry only documented transient outcomes.

## 2026-08-21 — Workflow Source Is Opaque At Its Structured Protocol Path

**Category**: workflow | fidelity | credentials | compatibility
**Learning**: Preserve parseable, credential-free workflow function source byte-for-byte only at
the deterministic `nodes[*].config.code` path. Use syntax-tree inspection instead of
natural-language scanning: valid identifiers and ordinary prose remain untouched, while detected,
high-confidence credential literals in sensitive assignments/properties/functions, common header
setters, static concatenations, and comments are rejected on input and redacted on output. This is
defense-in-depth for static literals, not runtime secret inference. Malformed source fails closed.
Structured credential keys remain protected. Keep the
writable workflow canvas contract aligned across MCP, Runtime, and Mongo, including `parentId`,
`targetHandle`, variable namespaces, and nullable input/output schemas.
**Files**: `src/utils/sanitize.ts`, `src/utils/workflow-source.ts`,
`src/tools/platform-workflows.ts`, `src/project-building/domains/workflow.ts`
**Impact**: Workflow contract additions require additive schema and round-trip coverage at every
serialization boundary. Older Runtime deployments may ignore newly forwarded optional fields, so
release validation must distinguish MCP-package fidelity from platform-deployment fidelity.

## 2026-09-01 — Loaded Debug Session IDs Own Their WebSocket Transport

**Category**: debugging | lifecycle | isolation | resource safety
**Learning**: Runtime intentionally binds one loaded Web Debug session to one WebSocket and
terminalizes the prior binding when that socket loads again. An MCP session store may retain
multiple returned IDs only if each MCP-created load has a dedicated authenticated WebSocket and all
session-bound tools resolve that transport by ID. Keep the shared control socket for connection and
subscription operations. Clear every dedicated socket after committed token/environment/workspace
changes and on shutdown; bound retained connections with atomic-on-success LRU eviction and an
inactivity TTL. Never fall back to the control socket for a missing owned-session transport.
**Files**: `src/client/session-connection-registry.ts`, `src/tools/agents.ts`,
`src/tools/interaction.ts`, `src/tools/state.ts`, `src/tools/connect.ts`,
`src/tools/platform-workspaces.ts`, `src/server.ts`
**Impact**: New loaded-session tools must use the ownership registry, while Runtime reload
terminalization and stale-output fencing remain unchanged.

## 2026-09-01 — Debug Analysis Normalizes Event Time Without Changing Browse Order

**Category**: debugging | observability | ordering | testing
**Learning**: `TraceStore.getBySession()` intentionally returns newest-first results for debugger
browsing. Any chronology-dependent analyzer must stable-sort a copy by the event's authoritative
timestamp at its own boundary. Canonical `eventSeq` orders equal-millisecond events; top-level
turn/execution IDs take precedence over data aliases and the bounded timestamp fallback. Invalid
timestamps stay visible in counts and diagnostics but cannot drive duration or current-step
conclusions. Never hide ordering defects with absolute-value or zero
clamps, and test the exported production analyzer with the real store instead of copying its logic.
**Files**: `src/tools/analysis.ts`, `src/__tests__/analysis.test.ts`
**Impact**: Future chronological analyzer rules must consume the normalized projection; traces,
spans, decisions, and flow browsing retain their established newest-first behavior.

## 2026-09-02 — Rollout Analysis Requires Causal Closure, Not Event Counts Alone

**Category**: debugging | observability | orchestration | compatibility
**Learning**: Session-analysis rules for final output, queued work, and specialist routing must pair
an authoritative start event with its required downstream evidence inside the same canonical turn.
Do not call an open turn failed, treat an intent label as a dispatch target, accept a mismatched route
decision, or classify explicit authority denial as bypass. Handoff cycles reset at customer-turn
boundaries. Reaching the 500-event session buffer is itself an incomplete-evidence error because
earlier events may have been evicted.
**Files**: `src/tools/analysis-rules.ts`, `src/tools/analysis.ts`, `src/types.ts`,
`src/__tests__/analysis-rules.test.ts`, `src/__tests__/analysis.test.ts`
**Impact**: New Runtime orchestration event types or correlation aliases must update MCP's inlined
trace contract and causal rules together; existing Runtime execution and newest-first browsing remain
unchanged.

## 2026-09-03 — Runtime-Owned Project Routes Need The Studio Passthrough On Hosted Envs

**Category**: routing | compatibility | hosted-environments
**Learning**: On nginx-mode deployments (dev/staging/prod) every `/api/*` request reaches Studio
first. Studio only forwards a Runtime-owned project route when it is addressed as
`/api/runtime/projects/...` (proxy passthrough) or matches a proxy allow-list regex. Plain
`/api/projects/:id/sessions`, `/sessions/:id/traces`, `/sdk-public-keys` and `/diagnostics/*`
therefore hit a Studio App Router handler with a different envelope (`{sessions}` → tool reports
`MALFORMED_RESPONSE`) or a Next.js HTML 404. Locally (AGENTS_URL on the Runtime port) the plain
path works, which is why this shipped. Wrap Runtime-owned project paths with
`resolveRuntimeOwnedPath(ctx.httpClient, path)` (`src/utils/url.ts`); it rewrites only for remote
origins and only for `/api/projects/...`. Studio-owned routes (tools, agents, workflows, evals,
config, auth profiles) must keep the plain path.
**Files**: `src/utils/url.ts`, `src/tools/session-history.ts`, `src/tools/platform-sdk-channels.ts`,
`src/tools/diagnose.ts`
**Impact**: Before adding a new Runtime-only project route to a tool, check
`apps/studio/src/proxy.ts` (`RUNTIME_PROJECT_SUBPATH_RE`, `RUNTIME_PASSTHROUGH_PREFIXES`) and
prefer the passthrough over a new proxy regex. `HttpClient.get/put/del` now include the upstream
error body and use `DEFAULT_REQUEST_TIMEOUT_MS` (30 s); the 5 s transport default is for health
probes only. The candidate WebSocket accepts frames up to `MAX_INBOUND_FRAME_BYTES` (1 MiB) so a
buffered replay on token refresh no longer drops the control socket, and a same-identity token
refresh preserves the debug context (`contextReset:false`).

## 2026-09-04 — Runtime Configuration Reads Stay Project-Effective And Route-Owned

**Category**: configuration | MCP contracts | freshness | compatibility
**Learning**: Runtime configuration belongs on the existing `platform_config` tool, not project
lifecycle reads. Request the Runtime-owned `runtime-config/ai-safe` projection and require its
marker. On a rolling-upgrade 404, accept only a prior canonical raw envelope and expose a small
primitive-field allowlist; never pass through free text, URLs, lookup values, or arbitrary records.
Describe the result as project-effective because agent DSL can still
override agent-scoped settings, especially multi-intent behavior.
**Files**: `src/tools/platform-config.ts`, `src/tools/index.ts`, `src/knowledge/`
**Impact**: Future config reads must remain additive, bounded, sanitized, and uncached unless every UI, API,
import, reset, and automation writer participates in one invalidation contract. Do not attach
Runtime config to `platform_projects:get` or reimplement defaults in this distributed package.

## 2026-09-07 — Import guidance must distinguish canonical and compatible manifests

**Category**: guidance | import | compatibility | discovery-contract
**Learning**: New MCP-authored packages should omit `project.json` unless they have a complete
platform-exported v2 manifest. The platform remains compatible with older sparse v2 manifests, but
examples must not present a partial section as a complete manifest. Public tool descriptions are
covered by an immutable discovery digest, so corrective prose belongs in embedded guidance unless a
deliberate tool-contract version is planned.
**Files**: `src/docs/index.ts`, `src/__tests__/docs.test.ts`
**Impact**: Keep the distributed MCP thin and server-owned for import validation. Correct authoring
instructions without duplicating Project IO schemas or silently changing the public tool discovery
contract.

## 2026-09-07 — Packed-package tests must follow release scope rewrites

**Category**: release | testing | package-identity
**Learning**: The dev release flow temporarily rewrites the package from `@koreai` to `@koredev`
before running `prepublishOnly`. Clean-install tests must derive the installed module directory from
the current package.json name; hard-coding the production scope passes normal tests but fails the
official dev dry-run after the artifact installs correctly under the rewritten scope.
**Files**: `src/__tests__/guidance-package.e2e.test.ts`
**Impact**: Future artifact-level tests may use stable executable shims from `node_modules/.bin`, but
direct module imports must resolve through the active packed package identity.

## 2026-09-21 — Session Identity And Its Transport Are Separate Lifetimes (ABLP-4438)

**Category**: debugging | lifecycle | resource safety | isolation
**Learning**: A loaded debug session owns two resources with different lifetimes. The dedicated
WebSocket is bounded and evictable (32 connections, 30-minute idle TTL, LRU). The identity in
`SessionStore` is what the caller holds and re-uses, and Runtime keeps it addressable after the
socket goes. Wiring the registry's `onEvict` to `sessionStore.deleteSession` made the bounded
resource govern the unbounded one, so a session Runtime still served was reported as
"Session not found" — the reported defect, reintroduced by its own first fix. Releasing a transport
now marks a typed `transportRelease` on the identity instead of deleting it, and `SessionStore`
carries its own max size, TTL, and least-recently-active eviction. Any new per-session store must
carry its own bound; never infer one store's lifetime from another's. Tool errors must separate a
released transport (recoverable, `reasonCode: TRANSPORT_RELEASED`, additive alongside the unchanged
message) from an id the store never issued (still a plain not-found), or callers retry forever or
give up on valid IDs. Read `client.getLastClose()` before `disconnect()`, or our own close overwrites
Runtime's reason — the close code is the only signal distinguishing a 4000 supersede from a network
drop, and the client used to discard it entirely.
**Files**: `src/store/session-store.ts`, `src/client/session-connection-registry.ts`,
`src/client/websocket-client.ts`, `src/tools/transport-release.ts`, `src/tools/state.ts`,
`src/tools/interaction.ts`, `src/server.ts`
**Impact**: Adding `recoverable`/`reasonCode` to error responses does not move the four locked
contract gates — those cover input schemas, the tool list, and success-path outcome keys — but it
does break `toEqual` shape locks on error responses, which must be updated in the same change.

## 2026-09-22 — A Registry Key Is Not A Session, And One Transport Can Serve Two Ids (ABLP-4438)

**Category**: debugging | lifecycle | resource safety | observability
**Learning**: Three defects in this ticket's own fixes, each found only by an independent review of
the round before, all from conflating an identifier with the thing it names.

Runtime's `sessionToWs` is keyed by KEYS, not sessions: the same socket is registered under the
session id AND under aliases like `<tenantId>:<contactId>` and `agent_transfer_v2:<tenant>:…` so the
agent-transfer bridge can find it from an inbound webhook. When a displacement notice was added, the
key was put on the wire — an internal shape in a field called `sessionId`. Naming the INCOMING
session instead was worse, not better: every call site registers the session-id key before its
aliases and `ws.close()` moves a socket to CLOSING synchronously, so the alias branch can only fire
for a socket holding a DIFFERENT session, and the notice then reported the wrong one as taken. Record
the session per `(socket, key)` and name the DISPLACED socket's own, and say nothing when it is
unknown — the bridge has no runtime session to give, and silence beats a plausible wrong id. That
record must also be REFRESHABLE: the SDK's contact aliases are stable for a whole connection, so the
registrar skips re-registering them and a write-once record names the connection's first conversation
forever.

`SessionConnectionRegistry` can legitimately map two ids to ONE client while a rebuilt session is
retired, so `removeSession` must not disconnect a client another session still holds — evicting the
retired id otherwise kills the live session's socket, which only notices on its next lookup.

`TransportRelease.reason` answers "why did the debugger release this slot", not "why did the socket
die". Rewriting it to `superseded` on a 4000 close is right only for `disconnected`; `capacity`,
`discarded` and `context_reset` name the debugger's own teardown, and `idle_ttl` sweeps on age and
can sweep a live socket. The close attribution already rides along in `close`, so nothing is lost by
leaving the reason alone.
**Files**: `src/client/session-connection-registry.ts`, `src/tools/resume.ts`,
`apps/runtime/src/services/agent-transfer/session-ws-registry.ts`,
`apps/runtime/src/websocket/sdk-handler.ts`
**Impact**: Retiring a session id means retiring it in BOTH stores — the identity store and the
connection registry — and carrying `state` across, since the decision log lives there and
`createSession` does not copy it. A test double that spies only create/activate/touch cannot see a
destructive delete, so the locked contract silently certified a tool that deletes as one that only
creates.

## 2026-09-24 — Direct project feature tools require complete knowledge contracts

**Category**: MCP | authoring | discovery | verification
**Learning**: A current-v2 direct Studio adapter is incomplete until its feature semantics,
dependencies, operation safety, independent evidence inventory, verification guidance, persona,
offline docs, and schema digest are registered. The catalog rejects missing entries, and its
legacy-v1 validation must explicitly exclude every current-only tool while preserving the frozen
46-tool profile. For project authoring, external agent creation starts asynchronous discovery;
alert test-fire evaluates a metric without delivery; omnichannel settings may return effective
defaults without a stored document. These distinctions belong in the knowledge and readback
guidance so an AI builder does not claim completion from a successful write or test response.
**Files**: `src/tools/platform-external-agents.ts`, `src/tools/platform-alerts.ts`,
`src/tools/platform-omnichannel.ts`, `src/knowledge/catalog.ts`,
`src/knowledge/confidence-evidence.ts`, `src/knowledge/verification-guidance.ts`,
`src/docs/index.ts`
**Impact**: Add one MCP client/server loopback case for each action, plus source-boundary tests.
Use direct resource routes; project import is for whole packages. Track SDK/provider channel work
separately from omnichannel settings and signed mobile webhooks.

## 2026-09-24 — KB ID actions must bind the caller's project

SearchAI's ID routes enforce tenant and token project scope, but a tenant-wide token can access
multiple projects. An MCP action with both `projectId` and `kbId` or `indexId` must read the resource
and compare its persisted `projectId` before acting; otherwise the argument can describe one
project while the ID changes another. The KB detail response uses `knowledgeBase`, and index detail
uses `index`. This adds one read to an ID action, so keep calls targeted and preserve 429 responses
without a hidden retry. Verify both a matching live project and a second same-tenant project's
ID mismatch through the installed stdio MCP.

## Failure verdict (ABLP-5772)

- **The failure lists are generated, never hand-edited.** Regenerate with `pnpm --filter @koreai/arch-mcp-tools failure-verdict`. `failure-verdict:check` covers the TS module and the rule-table fixture copy. The package name is `@koreai/arch-mcp-tools`, not `@agent-platform/mcp-debug`.
- **Every failure consumer resolves a stored `isFailure` first** (`resolveTraceFailureEvent`): `get_errors`, the event buffer and session analysis. A rule-version mismatch becomes an `evidence.warnings` entry with code `FAILURE_RULE_VERSION_MISMATCH`, reported in `makeRuntimeEvidenceMetadata`.
- **The D-8 version proxy lives in `scripts/`, which is never published.** It must tunnel upgrades, because `platform_connect` opens a WebSocket. The session-history runner's containers have no memory caps; see ABLP-5778.
