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
  const client = new Client({ name: 'prompt-library-loopback', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  active.push(async () => {
    await client.close();
    await server.stop();
  });
  return client;
}

describe('Prompt Library over MCP SDK and loopback Studio HTTP', () => {
  it('advertises prompt and pin/readback actions only in current discovery', async () => {
    const client = await connected('http://127.0.0.1:1');
    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(60);
    const prompt = listed.tools.find(({ name }) => name === 'platform_prompt_library');
    const agent = listed.tools.find(({ name }) => name === 'platform_agents');
    expect(JSON.stringify(prompt?.inputSchema)).toContain('archive_version');
    expect(JSON.stringify(prompt?.inputSchema)).toContain('tenantModelId');
    expect(JSON.stringify(agent?.inputSchema)).toContain('get_prompt_ref');
    expect(JSON.stringify(agent?.inputSchema)).toContain('set_prompt_ref');
    const legacy = await connected('http://127.0.0.1:1', 'legacy-v1');
    const old = await legacy.listTools();
    expect(old.tools).toHaveLength(46);
    expect(old.tools.some(({ name }) => name === 'platform_prompt_library')).toBe(false);
    expect(
      JSON.stringify(old.tools.find(({ name }) => name === 'platform_agents')?.inputSchema),
    ).not.toContain('prompt_ref');
  });

  it('executes 14 prompt actions and two agent actions through direct Studio requests', async () => {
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
      response.end(
        JSON.stringify(
          request.method === 'GET' && request.url?.endsWith('/agents/Support')
            ? {
                agent: {
                  name: 'Support',
                  systemPromptLibraryRef: { promptId: 'x', versionId: 'v', resolvedHash: 'hash-1' },
                },
                canEdit: true,
              }
            : { success: true, data: { id: 'x' } },
        ),
      );
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    active.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const client = await connected(`http://127.0.0.1:${address.port}`);
    const base = '/api/projects/p/prompt-library';
    const cases: Array<[string, Record<string, unknown>, string, string, unknown]> = [
      [
        'platform_prompt_library',
        { action: 'list', projectId: 'p', limit: 2 },
        'GET',
        `${base}/prompts?limit=2`,
        null,
      ],
      [
        'platform_prompt_library',
        { action: 'get', projectId: 'p', promptId: 'x' },
        'GET',
        `${base}/prompts/x`,
        null,
      ],
      [
        'platform_prompt_library',
        { action: 'create', projectId: 'p', definition: { name: 'Greeting' } },
        'POST',
        `${base}/prompts`,
        { name: 'Greeting' },
      ],
      [
        'platform_prompt_library',
        { action: 'update', projectId: 'p', promptId: 'x', patch: { name: 'Greeting2' } },
        'PATCH',
        `${base}/prompts/x`,
        { name: 'Greeting2' },
      ],
      [
        'platform_prompt_library',
        { action: 'delete', projectId: 'p', promptId: 'x', confirm: true },
        'DELETE',
        `${base}/prompts/x`,
        null,
      ],
      [
        'platform_prompt_library',
        { action: 'list_versions', projectId: 'p', promptId: 'x' },
        'GET',
        `${base}/prompts/x/versions`,
        null,
      ],
      [
        'platform_prompt_library',
        { action: 'create_version', projectId: 'p', promptId: 'x', version: { template: 'Hello' } },
        'POST',
        `${base}/prompts/x/versions`,
        { template: 'Hello' },
      ],
      [
        'platform_prompt_library',
        { action: 'get_version', projectId: 'p', promptId: 'x', versionId: 'v' },
        'GET',
        `${base}/prompts/x/versions/v`,
        null,
      ],
      [
        'platform_prompt_library',
        {
          action: 'update_version',
          projectId: 'p',
          promptId: 'x',
          versionId: 'v',
          patch: { template: 'Hi' },
        },
        'PATCH',
        `${base}/prompts/x/versions/v`,
        { template: 'Hi' },
      ],
      [
        'platform_prompt_library',
        { action: 'promote_version', projectId: 'p', promptId: 'x', versionId: 'v' },
        'POST',
        `${base}/prompts/x/versions/v/promote`,
        null,
      ],
      [
        'platform_prompt_library',
        { action: 'archive_version', projectId: 'p', promptId: 'x', versionId: 'v', confirm: true },
        'POST',
        `${base}/prompts/x/versions/v/archive`,
        null,
      ],
      [
        'platform_prompt_library',
        { action: 'references', projectId: 'p', promptId: 'x' },
        'GET',
        `${base}/prompts/x/references`,
        null,
      ],
      [
        'platform_prompt_library',
        {
          action: 'test',
          projectId: 'p',
          request: { panes: [{ promptVersionId: 'v', tenantModelId: 'm' }] },
        },
        'POST',
        `${base}/test`,
        { panes: [{ promptVersionId: 'v', tenantModelId: 'm' }] },
      ],
      [
        'platform_prompt_library',
        {
          action: 'experiment',
          projectId: 'p',
          request: { tenantModelId: 'm', variants: [{ template: 'Hi' }] },
        },
        'POST',
        `${base}/experiments/run`,
        { tenantModelId: 'm', variants: [{ template: 'Hi' }] },
      ],
      [
        'platform_agents',
        {
          action: 'set_prompt_ref',
          projectId: 'p',
          agentName: 'Support',
          promptRef: { promptId: 'x', versionId: 'v' },
        },
        'PATCH',
        '/api/projects/p/agents/Support',
        { systemPromptLibraryRef: { promptId: 'x', versionId: 'v' } },
      ],
      [
        'platform_agents',
        { action: 'get_prompt_ref', projectId: 'p', agentName: 'Support' },
        'GET',
        '/api/projects/p/agents/Support',
        null,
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
