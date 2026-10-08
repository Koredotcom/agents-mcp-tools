import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MCPDebugServer } from '../server.js';

const active: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(active.splice(0).map((stop) => stop()));
});

async function connected(url: string, discoveryProfile: 'current-v2' | 'legacy-v1' = 'current-v2') {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new MCPDebugServer({ httpUrl: url, studioUrl: url, discoveryProfile });
  const client = new Client({ name: 'project-completion-loopback', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  active.push(async () => {
    await client.close();
    await server.stop();
  });
  return client;
}

describe('Project completion tools over MCP SDK and loopback Studio HTTP', () => {
  it('advertises three direct tools only in current-v2', async () => {
    const current = await connected('http://127.0.0.1:1');
    const tools = (await current.listTools()).tools;
    expect(tools).toHaveLength(60);
    for (const name of ['platform_external_agents', 'platform_alerts', 'platform_omnichannel'])
      expect(tools.find((tool) => tool.name === name)).toBeDefined();
    const legacy = await connected('http://127.0.0.1:1', 'legacy-v1');
    const old = (await legacy.listTools()).tools;
    expect(old).toHaveLength(46);
    expect(
      old.some((tool) =>
        ['platform_external_agents', 'platform_alerts', 'platform_omnichannel'].includes(tool.name),
      ),
    ).toBe(false);
  });

  it('executes all 23 actions with one direct Studio request each and no import', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const http = createServer(async (request, response) => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of request) chunks.push(chunk as Uint8Array);
      const raw = Buffer.concat(chunks).toString('utf8');
      calls.push({
        method: request.method ?? '',
        path: request.url ?? '',
        body: raw ? JSON.parse(raw) : null,
      });
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ success: true, data: { id: 'resource' } }));
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    active.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const client = await connected(`http://127.0.0.1:${address.port}`);
    const external = '/api/projects/p/external-agents';
    const alerts = '/api/projects/p/alerts';
    const omni = '/api/projects/p/omnichannel';
    const mobile = `${omni}/mobile-integrations/ios`;
    const definition = {
      name: 'PartnerAgent',
      endpoint: 'https://partner.example.test/a2a',
      protocol: 'a2a',
      authType: 'none',
    };
    const rule = {
      name: 'Errors',
      metricId: 'agent.error_rate',
      subject: 'agent',
      condition: 'gt',
      threshold: 5,
      channels: [{ type: 'email', config: { recipients: ['ops@example.test'] } }],
    };
    const config = {
      displayName: 'App',
      mode: 'signed_webhook',
      endpointUrl: 'https://mobile.example.test/events',
      authProfileId: 'profile-1',
    };
    const cases: Array<[string, Record<string, unknown>, string, string, unknown]> = [
      ['platform_external_agents', { action: 'list', projectId: 'p' }, 'GET', external, null],
      [
        'platform_external_agents',
        { action: 'get', projectId: 'p', agentId: 'a' },
        'GET',
        `${external}/a`,
        null,
      ],
      [
        'platform_external_agents',
        { action: 'create', projectId: 'p', definition },
        'POST',
        external,
        definition,
      ],
      [
        'platform_external_agents',
        {
          action: 'create',
          projectId: 'p',
          definition: { ...definition, authType: 'bearer', authProfileId: 'profile-1' },
        },
        'POST',
        external,
        { ...definition, authType: 'bearer', authProfileId: 'profile-1' },
      ],
      [
        'platform_external_agents',
        { action: 'update', projectId: 'p', agentId: 'a', patch: { displayName: 'Partner' } },
        'PATCH',
        `${external}/a`,
        { displayName: 'Partner' },
      ],
      [
        'platform_external_agents',
        { action: 'delete', projectId: 'p', agentId: 'a', confirm: true },
        'DELETE',
        `${external}/a`,
        null,
      ],
      [
        'platform_external_agents',
        { action: 'test_connection', projectId: 'p', agentId: 'a' },
        'POST',
        `${external}/a/test-connection`,
        null,
      ],
      [
        'platform_alerts',
        { action: 'metrics', projectId: 'p', subject: 'agent' },
        'GET',
        '/api/projects/p/alert-metrics?subject=agent',
        null,
      ],
      ['platform_alerts', { action: 'list', projectId: 'p' }, 'GET', alerts, null],
      ['platform_alerts', { action: 'create', projectId: 'p', rule }, 'POST', alerts, rule],
      [
        'platform_alerts',
        { action: 'update', projectId: 'p', alertId: 'a', patch: { enabled: false } },
        'PUT',
        `${alerts}/a`,
        { enabled: false },
      ],
      [
        'platform_alerts',
        { action: 'delete', projectId: 'p', alertId: 'a', confirm: true },
        'DELETE',
        `${alerts}/a`,
        null,
      ],
      [
        'platform_alerts',
        { action: 'test', projectId: 'p', alertId: 'a' },
        'POST',
        `${alerts}/a/test`,
        null,
      ],
      [
        'platform_alerts',
        { action: 'history', projectId: 'p', alertId: 'a' },
        'GET',
        `${alerts}/a/history`,
        null,
      ],
      ['platform_omnichannel', { action: 'get_settings', projectId: 'p' }, 'GET', omni, null],
      [
        'platform_omnichannel',
        { action: 'update_settings', projectId: 'p', patch: { recall: { enabled: true } } },
        'PATCH',
        omni,
        { recall: { enabled: true } },
      ],
      ['platform_omnichannel', { action: 'audit', projectId: 'p' }, 'GET', `${omni}/audit`, null],
      [
        'platform_omnichannel',
        { action: 'list_mobile', projectId: 'p' },
        'GET',
        `${omni}/mobile-integrations`,
        null,
      ],
      [
        'platform_omnichannel',
        { action: 'get_mobile', projectId: 'p', integrationKey: 'ios' },
        'GET',
        mobile,
        null,
      ],
      [
        'platform_omnichannel',
        { action: 'put_mobile', projectId: 'p', integrationKey: 'ios', config },
        'PUT',
        mobile,
        config,
      ],
      [
        'platform_omnichannel',
        { action: 'delete_mobile', projectId: 'p', integrationKey: 'ios', confirm: true },
        'DELETE',
        mobile,
        {},
      ],
      [
        'platform_omnichannel',
        { action: 'health_mobile', projectId: 'p', integrationKey: 'ios' },
        'GET',
        `${mobile}/health`,
        null,
      ],
      [
        'platform_omnichannel',
        { action: 'test_mobile', projectId: 'p', integrationKey: 'ios' },
        'POST',
        `${mobile}/test`,
        {},
      ],
      [
        'platform_omnichannel',
        {
          action: 'rotate_mobile',
          projectId: 'p',
          integrationKey: 'ios',
          authProfileId: 'profile-2',
          confirm: true,
        },
        'POST',
        `${mobile}/rotate`,
        { authProfileId: 'profile-2' },
      ],
    ];
    for (const [name, args] of cases) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      if (!Array.isArray(result.content) || result.content[0]?.type !== 'text')
        throw new Error('Expected text tool result');
      expect(JSON.parse(result.content[0].text)).toMatchObject({ success: true });
    }
    expect(calls).toEqual(cases.map(([, , method, path, body]) => ({ method, path, body })));
    expect(calls.every(({ path }) => !path.includes('/import'))).toBe(true);
  });
});
