import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MCPDebugServer } from '../server.js';
import { ARCH_KNOWLEDGE_MEDIA_TYPE } from '../knowledge/contracts.js';
import { getKnowledgePrompt, readKnowledgeResource } from '../knowledge/discovery.js';
import { effectiveInputSchema, getToolContracts, tools } from '../tools/index.js';
import { RUNTIME_DEBUG_CAPABILITIES } from '../contract/runtime-capabilities.js';

const CURRENT_V2_CONTRACT_SHA256 = {
  platform_connect: '3e01c35a0321c43fccedfc3d678debd33b780fad5dbfcd0981a87262eb4cf8ce',
  debug_list_agents: '857f59d286d64399c9af571a2a9ed7a3390b5b819ceab41ae4d820fb14ef3f5e',
  debug_load_agent: 'd393586f6eed5054b53e4fdb70046d2985bce9d235b81ad58b5048158f482696',
  debug_send_message: '02b05ab977e1dded2e7033923fe7a556478945f418506d0a0f8b7249c4d9f2d7',
  debug_resume_session: '38986354f959aacdfcfe90f42df054f347869b1264abf2573b7cd2d459a84627',
  debug_traces: '4d9cd99d93e29cdf4a1caa77499cd306383e25943059de7b27d2bf54090c089f',
  debug_session_history: '592544c6eccc951279bc39e8d0e5296b313d9544eedd2cfcf3353418dac67b03',
  debug_get_current_state: '26258d59868a106e696dcd1c0a0b80082196fb9e171f45a44be989052c88979f',
  debug_get_span_tree: '573e99b6486c9b1f623f421970742d1db4f24aebc93c72868384837703554352',
  debug_get_errors: '8a8b4fa0ef04eb8490fe3f88319a33c00c3ca77139c8841fb9994b7387164526',
  debug_explain_decision: '621da1c50b913819b9c5caa4c824679fa697a6a281f67ead8e45882f89197d25',
  debug_get_flow_graph: 'bcf68c6dda0e880ce0f1e8c9899691f6d9252c6753200e3d272f71f6dfa88939',
  debug_list_active_sessions: 'fdabc994f6526a24ba7b65e4e4438db477328439f2af2c88374908b533d4aead',
  debug_session: '065b248106d47524f519a12e1427b0872b6bfcc63aea0987929c09dece3bbcc3',
  debug_docs: '96decfa2052d9f169445cd4765cb7dc2112ddd24d9829f59851f1dfd5040d99b',
  debug_analyze_session: 'f1610ba688054db01d9c7fc96096ac1c25ba028ffefd0f860c1c04065e1098de',
  debug_harness_logs: 'd4b09aa51d7889721fb9e230851b768ad8287dfe2340106e1289e12be629d344',
  platform_project_builder: 'e0f6db20645311be111a6539dcd358f658276c7a3fa0d6b6192cd940cc7b5286',
  platform_project_builder_operations:
    '940480e4d15b158bd7209b748d36b446f37bc713530e67191fee23d73a48e967',
  platform_projects: '05457bda7bb73bbc6d8b88d5aabe532caa043d2683780a97d4ff26cd3da7caf6',
  platform_workflows: '806002d93be878b385b6260a5ad04fed6d00d7e59427280ae5987f10a354cb90',
  platform_pipelines: '1c2b16fdb565225c67a6de53b4c8df53d81ecd8dd86b2838e6460aab78619c58',
  platform_ingestion_pipelines: '9cf2eed5cacd5b9665eb8309a8a82c5aea6ea58c079af40617a1eac15cb8afc2',
  platform_analytics: '257676922e1f85f696780d3fb7f1bea1f12a512e01847e913b9ade658e790308',
  platform_arch_sop: 'fd63f766cc529ecf746e4fec45de3827c07cf8d9254c54037ccb71c76611a6a3',
  platform_arch_auto_loop: '668e1ed10ee25fb282bbe49c3ba07c9c0b100bdbb53baf5b135dcede22c9895b',
  platform_auth_profiles: '6059149a7c2eee5961a8a330143bd9c7754332de066951929a4994df978f3180',
  platform_integrations: 'bee2add331abfd6dcabea783bc1c86118c573b7cc3974d5fbe12248fbd2fb42f',
  platform_mcp_servers: '8b857b9f3f9ae96140e4f039d8f21ef43199f6c274f8277742e67da59f5efaf8',
  platform_agents: 'b0c7d4f13b7f6b09435fcbb5d571fcd6e4a6ed3d6a4c08c45f06084b46c33edb',
  platform_feedback_templates: 'de4e4eba7135d120904d6967fe1ad493560796eefc04ac87e30c4900262a53ff',
  platform_prompt_library: '7dbbe0ee1c4346350f562773e3e070c707153a63991c60fe40c0b553add0d77e',
  platform_external_agents: '44fe7aec08f20857720957044b5e2e4bf1c8ee5def39e21043e1b7b73e45652f',
  platform_alerts: '35ca9572c55209265f93bab38e31702b1d0d160f4cffa7c8953382c0d0d96521',
  platform_omnichannel: '41e7b86688901bfdf318894e1373756d9423fce6bf8ce269e1185627690cdb77',
  platform_knowledge_bases: '45fd1d2ad636ccd49848a4f657889b6b52722b27dea24de9f6dcb033b210c30e',
  platform_memory: '704cb0fbe7d7bee6bb12060ce1c6256a7c4890fa36593eaef1878603c63066c1',
  platform_inbox: 'd464147183ee9590debad348fc9cdaf0332768dcfb2d929410914f4f6fac20a7',
  platform_behavior_profiles: 'a4c76760d2848615c0f719d6d0eeb19e3447d3247e4591f452cec8777324d463',
  platform_guardrails: 'c510c6315cdebc278409c6362185e3373a96e3fcea94cb3d2d2e0fae9e8e2799',
  platform_insights_generator: 'eed7fac8b15088cc82675d1c425eb25369ffb9cca25743e665354c4c2ad6d879',
  platform_versions: 'c5a1350fd008cd25b2ecd9e6314bd4bbb42999cbad011145cb48f3cb52276381',
  platform_deployments: '009b1ec6a71d6a887db072b3200b2405001e1ab3955ba25233545cb8806e3798',
  platform_sdk_channels: '4100daf2fc201cc7a602ee74b3e5e1f6e1fbfeb35da024169a64e794786b4f12',
  platform_tools: '9c5add427c8fff7a88b6118e31ef00771f98c6f3c1898b1b91ab06537c920285',
  agent_tables: '8a995fb56bb2adf1ed78b59f718cb2fb6baa8cbfcddf63a453ce5899fae478d0',
  platform_import_export: '074eca9c3411188b468ec5d55d66f463aa15fadb6db7cc6e0230734a9642414c',
  platform_validate_package: 'f8c2d00b64b8a41acc9e59975f3c7d327cd3615acf3a657f2d1357cdb1adece3',
  platform_package_model: '00a57a8d8f9e15855394f8c335436d3bf8aa71721e5e7dec18de015ad93aa340',
  debug_lint_abl: '91a2852c940e8e0943d155bf10a63b06255effb30779f0e37f44cf19ef6fe62f',
  debug_why_transcript_failed: 'cd7e859e32a1cc6481e1e5695bc15db3807e951fecb5171e3df322283ec18ee2',
  debug_diagnose_transcript: '799b7c35027a975df980cab5b41087463666a23b9122593be7cdb679635f2de8',
  platform_eval_personas: '55dabb28d906c4fb6c5335eea2a66558bb9ae82718b4426bd48963cf924b2437',
  platform_eval_scenarios: 'ab63a9105f50cc711d1d2f7a92325f809527a2a1f0d7c34a330142f62128031b',
  platform_eval_evaluators: '34c85d40e60965791e91811c801b2ad6cce62cdffb6a274b4456192e49983ae3',
  platform_eval_sets: 'af2205ba68decc56ed1538891d47d7ad523c2b2318b78956582d96e5d148d512',
  platform_eval_runs: '106427c31d949eda0dd377ba8dd9457442b15e220bf6635902abe074af169d1b',
  platform_config: '7aeb9508f02925f06c66ebd5ec4702c9b53286720b3915e62bfcc7497be47570',
  platform_workspaces: 'afafcc861bd4101edf86068a25205878ffdec1ada683b2b80c638d543669173d',
  debug_diagnose: '4cd8c99929789f000fad9eed1e259f8bbce15be6812322a947dd1fb7cd45616d',
} as const;

const active: Array<{ client: Client; server: MCPDebugServer }> = [];

afterEach(async () => {
  await Promise.all(
    active.splice(0).map(({ client, server }) => Promise.all([client.close(), server.stop()])),
  );
});

describe('Arch knowledge MCP discovery', () => {
  it('preserves the complete 60-tool current MCP discovery contract', async () => {
    const client = await connectedClient();
    const listed = await client.listTools();

    expect(listed.tools).toHaveLength(60);
    expect(listed.tools.map(({ name }) => name)).toEqual(
      getToolContracts('current-v2').map(({ name }) => name),
    );
  });

  it('governs current-v2 schemas per tool without coupling them to descriptions', () => {
    const contracts = getToolContracts('current-v2');
    const digests = Object.fromEntries(
      contracts.map((contract) => [contract.name, sha256(contract)]),
    );

    expect(digests).toEqual(CURRENT_V2_CONTRACT_SHA256);
  });

  it('appends versioned resources and templates after existing project-builder discovery', async () => {
    const client = await connectedClient();
    const resources = await client.listResources();

    expect(resources.resources.slice(0, 2).map(({ uri }) => uri)).toEqual([
      'arch://project-builder/registry',
      'arch://project-builder/providers/workflow',
    ]);
    expect(resources.resources.slice(2).map(({ uri }) => uri)).toEqual([
      'arch://guidance/v1/manifest',
      'arch://guidance/v1/features',
      'arch://guidance/v1/operations',
      'arch://guidance/v1/dependencies',
      'arch://contract/v2/manifest',
      'arch://contract/v2/runtime-capabilities',
    ]);
    expect(
      resources.resources
        .slice(2, 6)
        .every(({ mimeType }) => mimeType === ARCH_KNOWLEDGE_MEDIA_TYPE),
    ).toBe(true);
    expect(resources.resources[6]?.mimeType).toBe(
      'application/vnd.kore.arch-mcp-contract+json;version=2',
    );
    expect(resources.resources[7]?.mimeType).toBe(
      'application/vnd.kore.arch-mcp-contract+json;version=2',
    );

    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates.map(({ name }) => name)).toEqual([
      'project-builder-project-report',
      'guidance-feature-detail',
      'guidance-tool-detail',
    ]);
  });

  it('publishes structured compatibility metadata for the active profile', async () => {
    const current = await connectedClient('current-v2');
    const legacy = await connectedClient('legacy-v1');

    const read = async (client: Client) => {
      const result = await client.readResource({ uri: 'arch://contract/v2/manifest' });
      const content = result.contents[0];
      if (!content || !('text' in content)) throw new Error('Expected contract manifest text');
      return JSON.parse(content.text) as Record<string, unknown>;
    };

    expect(await read(current)).toMatchObject({
      schemaVersion: 2,
      profile: 'current-v2',
      runtimeContract: 'unchanged',
      compatibility: {
        targetlessRequests: 'preserved',
        unknownResponseFields: 'ignored',
        legacyFallbackProfile: 'legacy-v1',
      },
      features: { evalTargets: true, lockedTargetSnapshots: true },
      toolCount: 60,
    });
    const legacyManifest = await read(legacy);
    expect(legacyManifest).toMatchObject({
      schemaVersion: 2,
      profile: 'legacy-v1',
      features: { evalTargets: false, lockedTargetSnapshots: false },
      toolCount: 46,
    });
    expect(Object.keys(legacyManifest.contractHashes as object)).toEqual(
      getToolContracts('legacy-v1').map(({ name }) => name),
    );
  });

  it('publishes the Runtime capability contract for every historical adapter route', async () => {
    const client = await connectedClient();
    const result = await client.readResource({ uri: 'arch://contract/v2/runtime-capabilities' });
    const content = result.contents[0];
    if (!content || !('text' in content)) throw new Error('Expected capability contract text');
    const document = JSON.parse(content.text) as {
      schemaVersion: number;
      capabilities: typeof RUNTIME_DEBUG_CAPABILITIES;
    };

    expect(document.schemaVersion).toBe(1);
    expect(document.capabilities).toEqual(RUNTIME_DEBUG_CAPABILITIES);
    expect(
      document.capabilities.every(
        ({ method, permission, responseContract }) =>
          method === 'GET' && permission.endsWith(':read') && responseContract.length > 0,
      ),
    ).toBe(true);
  });

  it('reads manifest, feature, tool, operation, and dependency projections', async () => {
    const client = await connectedClient();
    const manifest = await readJson(client, 'arch://guidance/v1/manifest');
    expect(manifest).toMatchObject({
      schemaVersion: '1',
      generatedFrom: 'runtime-tool-registry',
      counts: { features: 27, tools: 60 },
    });

    const features = (await readJson(client, 'arch://guidance/v1/features')) as unknown[];
    const operations = (await readJson(client, 'arch://guidance/v1/operations')) as unknown[];
    const dependencies = (await readJson(client, 'arch://guidance/v1/dependencies')) as unknown[];
    expect(features).toHaveLength(27);
    expect(operations).toHaveLength(326);
    expect(dependencies.length).toBeGreaterThan(10);

    expect(await readJson(client, 'arch://guidance/v1/features/release-delivery')).toMatchObject({
      feature: { id: 'release-delivery' },
    });
    expect(await readJson(client, 'arch://guidance/v1/tools/platform_deployments')).toMatchObject({
      tool: { name: 'platform_deployments', featureId: 'release-delivery' },
    });
  });

  it('appends planning and verification prompts while preserving existing prompts', async () => {
    const client = await connectedClient();
    const prompts = await client.listPrompts();
    expect(prompts.prompts.map(({ name }) => name)).toEqual([
      'build-agentic-project',
      'continue-project-operation',
      'plan-platform-operation',
      'verify-platform-operation',
    ]);

    const plan = await client.getPrompt({
      name: 'plan-platform-operation',
      arguments: { goal: 'Safely deploy the project', featureId: 'release-delivery' },
    });
    expect(plan.messages[0]?.content).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Resolve every required dependency'),
    });
    const verify = await client.getPrompt({
      name: 'verify-platform-operation',
      arguments: { tool: 'platform_deployments', action: 'create' },
    });
    expect(verify.messages[0]?.content).toMatchObject({
      type: 'text',
      text: expect.stringContaining('platform_deployments action=get'),
    });
  });

  it('gives a generic MCP client the whole-project playbook without a Studio connection', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'debug_docs',
      arguments: { topic: 'mcp/project-build-playbook' },
    });
    expect(result.isError).not.toBe(true);
    if (!Array.isArray(result.content)) throw new Error('Expected documentation content');
    const content = result.content[0];
    if (!content || content.type !== 'text') throw new Error('Expected text documentation');
    const document = JSON.parse(content.text) as { source: string; content: string };
    expect(document.source).toBe('embedded');
    expect(document.content).toContain('platform_agents:create');
    expect(document.content).toContain('platform_versions:publish');
    expect(document.content).toContain(
      'Provider-specific channel provisioning lacks a direct MCP tool',
    );
    expect(document.content).toContain('full operations index');
    expect(document.content).toContain('stop on 429');
  });

  it('keeps invalid knowledge identifiers and arguments explicit', async () => {
    const client = await connectedClient();
    await expect(
      client.readResource({ uri: 'arch://guidance/v1/features/unknown' }),
    ).rejects.toThrow(/Unknown Arch feature/);
    await expect(client.readResource({ uri: 'arch://guidance/v1/unknown' })).rejects.toThrow(
      /Unknown guidance resource/,
    );
    await expect(
      client.getPrompt({ name: 'plan-platform-operation', arguments: {} }),
    ).rejects.toThrow(/goal is required/);
    await expect(
      client.getPrompt({
        name: 'verify-platform-operation',
        arguments: { tool: 'unknown', action: 'invoke' },
      }),
    ).rejects.toThrow(/Unknown Arch operation/);
    expect(
      getKnowledgePrompt('plan-platform-operation', { goal: 'Inspect support' }).messages[0]
        ?.content,
    ).toMatchObject({ text: expect.stringContaining('discover before acting') });
    expect(
      getKnowledgePrompt('verify-platform-operation', {
        tool: 'platform_auth_profiles',
        action: 'create',
      }).messages[0]?.content,
    ).toMatchObject({ text: expect.stringContaining('Never pass raw secrets') });
    expect(() => getKnowledgePrompt('unknown-guidance-prompt')).toThrow(/Unknown guidance prompt/);
    expect(() => readKnowledgeResource('https://example.invalid/v1/manifest')).toThrow(
      /Unknown guidance resource/,
    );
  });
});

async function connectedClient(
  discoveryProfile: 'legacy-v1' | 'current-v2' = 'current-v2',
): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new MCPDebugServer({ discoveryProfile });
  const client = new Client({ name: 'knowledge-test', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  active.push({ client, server });
  return client;
}

async function readJson(client: Client, uri: string): Promise<unknown> {
  const result = await client.readResource({ uri });
  const content = result.contents[0];
  if (!('text' in content)) throw new Error(`Expected text resource: ${uri}`);
  expect(content.mimeType).toBe(ARCH_KNOWLEDGE_MEDIA_TYPE);
  return JSON.parse(content.text);
}

function sha256(value: unknown): string {
  // Keep this test-only fingerprint deterministic and independent of prose.
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

describe('ABLP-4691 nullable publishing', () => {
  // The converter unwrapped Optional and Default but not Nullable, so a nullable field matched no
  // type branch and fell through to the terminal `type: 'string'`. Object-valued fields were
  // advertised to clients as strings, and fields documenting "set to null to clear" told clients
  // null was not accepted.
  it.each([
    ['platform_projects', 'entryAgentName', 'string'],
    ['platform_auth_profiles', 'environment', 'string'],
    ['platform_mcp_servers', 'authProfileId', 'string'],
    ['platform_integrations', 'metadata', 'object'],
    ['platform_workflows', 'inputSchema', 'object'],
  ])('publishes %s.%s as %s-or-null, never a bare string', (toolName, field, expectedType) => {
    const tool = tools.find(({ name }) => name === toolName);
    expect(tool, `${toolName} present in the registry`).toBeDefined();
    const property = (
      effectiveInputSchema(tool!) as { properties?: Record<string, Record<string, unknown>> }
    ).properties?.[field];
    expect(property, `${toolName}.${field} published`).toBeDefined();

    const branches = property!.anyOf as Array<Record<string, unknown>> | undefined;
    expect(branches, `${toolName}.${field} is a union`).toBeDefined();
    expect(branches!.some((branch) => branch.type === 'null')).toBe(true);
    expect(branches!.some((branch) => branch.type === expectedType)).toBe(true);
    // The regression itself: a nullable field collapsing to a plain declared type.
    expect(property!.type).toBeUndefined();
  });

  it('leaves a non-nullable field as a plain declared type', () => {
    const tool = tools.find(({ name }) => name === 'platform_projects');
    const property = (
      effectiveInputSchema(tool!) as { properties?: Record<string, Record<string, unknown>> }
    ).properties?.projectId;
    expect(property?.type).toBe('string');
    expect(property?.anyOf).toBeUndefined();
  });
});
