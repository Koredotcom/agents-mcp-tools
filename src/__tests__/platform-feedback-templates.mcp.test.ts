import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MCPDebugServer } from '../server.js';

const active: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(active.splice(0).map((stop) => stop()));
});

const definition = {
  name: 'Post_Chat_NPS',
  ratingType: 'thumbs',
  strings: { prompt: 'How did we do?' },
  comment: { visibility: 'never' },
  voiceCapture: 'not_on_voice',
};

describe('feedback templates over MCP SDK and loopback HTTP', () => {
  it('publishes actionable field rules only in current discovery', async () => {
    const { client } = await connectedClient('http://127.0.0.1:1');
    const listed = await client.listTools();
    const template = listed.tools.find(({ name }) => name === 'platform_feedback_templates');
    const agent = listed.tools.find(({ name }) => name === 'platform_agents');
    expect(listed.tools).toHaveLength(60);
    const schema = JSON.stringify(template?.inputSchema);
    for (const detail of [
      '2–64',
      '30 through 86400',
      '1 through 200',
      'immutable after create',
      'Nonempty survey condition',
    ]) {
      expect(schema).toContain(detail);
    }
    expect(JSON.stringify(agent?.inputSchema)).toContain('expectedSourceHash');

    const legacy = await connectedClient('http://127.0.0.1:1', 'legacy-v1');
    const legacyTools = await legacy.client.listTools();
    expect(legacyTools.tools).toHaveLength(46);
    expect(legacyTools.tools.some(({ name }) => name === 'platform_feedback_templates')).toBe(
      false,
    );
    expect(
      JSON.stringify(legacyTools.tools.find(({ name }) => name === 'platform_agents')?.inputSchema),
    ).not.toContain('edit_dsl');
  });

  it('executes direct template and agent requests over the real MCP handler and HTTP transport', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const http = createServer(async (request: IncomingMessage, response: ServerResponse) => {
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
        JSON.stringify({ success: true, data: { id: 'template-1', sourceHash: 'hash-2' } }),
      );
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    active.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const { client } = await connectedClient(`http://127.0.0.1:${address.port}`);

    for (const [name, args] of [
      ['platform_feedback_templates', { action: 'list', projectId: 'project-1', limit: 10 }],
      ['platform_feedback_templates', { action: 'create', projectId: 'project-1', definition }],
      [
        'platform_feedback_templates',
        { action: 'get', projectId: 'project-1', templateId: 'template-1' },
      ],
      [
        'platform_feedback_templates',
        {
          action: 'update',
          projectId: 'project-1',
          templateId: 'template-1',
          patch: { description: 'Updated' },
        },
      ],
      [
        'platform_feedback_templates',
        { action: 'references', projectId: 'project-1', templateId: 'template-1' },
      ],
      [
        'platform_feedback_templates',
        { action: 'delete', projectId: 'project-1', templateId: 'template-1', confirm: true },
      ],
      ['platform_agents', { action: 'create', projectId: 'project-1', agentName: 'Support' }],
      [
        'platform_agents',
        {
          action: 'edit_dsl',
          projectId: 'project-1',
          agentName: 'Support',
          dslContent: 'AGENT: Support',
          expectedSourceHash: null,
        },
      ],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      if (!Array.isArray(result.content) || result.content[0]?.type !== 'text')
        throw new Error('Expected text tool result');
      expect(JSON.parse(result.content[0].text)).toMatchObject({
        success: true,
      });
    }

    expect(calls).toEqual([
      { method: 'GET', path: '/api/projects/project-1/survey-templates?limit=10', body: null },
      { method: 'POST', path: '/api/projects/project-1/survey-templates', body: definition },
      { method: 'GET', path: '/api/projects/project-1/survey-templates/template-1', body: null },
      {
        method: 'PATCH',
        path: '/api/projects/project-1/survey-templates/template-1',
        body: { description: 'Updated' },
      },
      {
        method: 'GET',
        path: '/api/projects/project-1/survey-templates/template-1/references',
        body: null,
      },
      { method: 'DELETE', path: '/api/projects/project-1/survey-templates/template-1', body: null },
      { method: 'POST', path: '/api/projects/project-1/agents', body: { name: 'Support' } },
      {
        method: 'PUT',
        path: '/api/projects/project-1/agents/Support/dsl',
        body: { dslContent: 'AGENT: Support', expectedSourceHash: null },
      },
    ]);
    expect(calls.every(({ path }) => !path.includes('/import'))).toBe(true);
  });
});

async function connectedClient(
  url: string,
  discoveryProfile: 'current-v2' | 'legacy-v1' = 'current-v2',
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new MCPDebugServer({ httpUrl: url, studioUrl: url, discoveryProfile });
  const client = new Client({ name: 'feedback-template-loopback', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  active.push(async () => {
    await client.close();
    await server.stop();
  });
  return { client, server };
}
