import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MCPDebugServer } from '../server.js';

const active: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(active.splice(0).map((stop) => stop()));
});

async function harness(
  responder?: (path: string) => { status?: number; body: unknown; retryAfter?: string },
) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const http = createServer(async (request, response) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of request) chunks.push(chunk as Uint8Array);
    const raw = Buffer.concat(chunks).toString('utf8');
    const path = request.url ?? '';
    calls.push({ method: request.method ?? '', path, body: raw ? JSON.parse(raw) : null });
    const reply = responder?.(path) ?? { body: { success: true, data: { id: 'resource' } } };
    response.statusCode = reply.status ?? 200;
    response.setHeader('content-type', 'application/json');
    if (reply.retryAfter) response.setHeader('retry-after', reply.retryAfter);
    response.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  active.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  const url = `http://127.0.0.1:${address.port}`;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new MCPDebugServer({ httpUrl: url, studioUrl: url });
  const client = new Client({ name: 'complete-project-surfaces', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  active.push(async () => {
    await client.close();
    await server.stop();
  });
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    if (!Array.isArray(result.content) || result.content[0]?.type !== 'text')
      throw new Error('Expected text');
    return JSON.parse(result.content[0].text) as Record<string, unknown>;
  }
  return { client, calls, call };
}

describe('complete project surfaces over real MCP protocol and loopback HTTP', () => {
  it('discovers and uses analytics, durable pipelines, and KB ingestion through MCP', async () => {
    const { client, calls, call } = await harness((path) => ({
      body:
        path === '/api/pipelines/pipe'
          ? { _id: 'pipe', projectId: 'p' }
          : { success: true, data: { id: 'resource' } },
    }));
    const names = (await client.listTools()).tools.map(({ name }) => name);
    for (const name of ['platform_analytics', 'platform_pipelines', 'platform_ingestion_pipelines'])
      expect(names).toContain(name);
    await call('platform_analytics', {
      action: 'report',
      projectId: 'p',
      report: 'sessions',
      knownSource: 'production',
      period: '7d',
    });
    await call('platform_pipelines', {
      action: 'create',
      projectId: 'p',
      definition: { name: 'Post-session quality', steps: [] },
    });
    await call('platform_pipelines', {
      action: 'clone_template',
      projectId: 'p',
      templateId: 'quality',
      name: 'Post-session quality clone',
    });
    await call('platform_pipelines', { action: 'get', projectId: 'p', pipelineId: 'pipe' });
    await call('platform_ingestion_pipelines', { action: 'list', projectId: 'p', kbId: 'kb' });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/runtime/analytics?projectId=p&knownSource=production&range=7d&endpoint=sessions',
      'POST /api/pipelines',
      'POST /api/pipelines/templates/quality/clone',
      'GET /api/pipelines/pipe',
      'GET /api/arch-mcp/search-ai/projects/p/knowledge-bases/kb/pipelines',
    ]);
    expect(calls[1]?.body).toMatchObject({
      projectId: 'p',
      name: 'Post-session quality',
      steps: [],
    });
    expect(calls[2]?.body).toMatchObject({ projectId: 'p', name: 'Post-session quality clone' });
  });

  it('preserves 429 for analytics without retrying', async () => {
    const { calls, call } = await harness(() => ({
      status: 429,
      retryAfter: '3',
      body: { success: false, error: { code: 'RATE_LIMITED' } },
    }));
    expect(
      await call('platform_analytics', { action: 'report', projectId: 'p', report: 'metrics' }),
    ).toMatchObject({ success: false, status: 429, retryAfter: '3' });
    expect(calls).toHaveLength(1);
  });

  it('passes Retry-After through direct feature failures without retrying', async () => {
    const { calls, call } = await harness(() => ({
      status: 429,
      retryAfter: '17',
      body: { success: false, error: { code: 'RATE_LIMITED' } },
    }));
    const cases: Array<[string, Record<string, unknown>]> = [
      ['platform_agents', { action: 'create', projectId: 'p', agentName: 'Support' }],
      [
        'platform_agents',
        {
          action: 'edit_dsl',
          projectId: 'p',
          agentName: 'Support',
          dslContent: 'AGENT: Support',
          expectedSourceHash: null,
        },
      ],
      ['platform_alerts', { action: 'list', projectId: 'p' }],
      ['platform_external_agents', { action: 'list', projectId: 'p' }],
      ['platform_omnichannel', { action: 'get_settings', projectId: 'p' }],
      ['platform_feedback_templates', { action: 'list', projectId: 'p' }],
      ['platform_prompt_library', { action: 'list', projectId: 'p' }],
    ];
    for (const [name, args] of cases) {
      expect(await call(name, args)).toMatchObject({ success: false, retryAfter: '17' });
    }
    expect(calls).toHaveLength(cases.length);
  });

  it('discovers six current-v2 tools without changing the legacy family', async () => {
    const { client } = await harness();
    const names = (await client.listTools()).tools.map(({ name }) => name);
    for (const name of [
      'platform_knowledge_bases',
      'platform_memory',
      'platform_inbox',
      'platform_behavior_profiles',
      'platform_guardrails',
      'platform_insights_generator',
    ])
      expect(names).toContain(name);
    expect(names).toHaveLength(60);
  });

  it('creates a Knowledge Base and reads its linked source path without importing a project', async () => {
    const { calls, call } = await harness((path) => ({
      body: path.includes('knowledge-bases')
        ? { knowledgeBase: { _id: 'kb', projectId: 'p', searchIndexId: 'idx' } }
        : path === '/api/search-ai/indexes/idx'
          ? { index: { _id: 'idx', projectId: 'p' } }
          : { sources: [] },
    }));
    expect(
      await call('platform_knowledge_bases', { action: 'create', projectId: 'p', name: 'Support' }),
    ).toMatchObject({ knowledgeBase: { searchIndexId: 'idx' } });
    await call('platform_knowledge_bases', {
      action: 'list_sources',
      projectId: 'p',
      indexId: 'idx',
    });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /api/search-ai/knowledge-bases',
      'GET /api/search-ai/indexes/idx',
      'GET /api/search-ai/indexes/idx/sources',
    ]);
    expect(calls.every(({ path }) => !path.includes('/import'))).toBe(true);
  });

  it('rejects a Knowledge Base ID from another project before any mutation', async () => {
    const { calls, call } = await harness((path) => ({
      body: path.endsWith('/kb')
        ? { knowledgeBase: { _id: 'kb', projectId: 'different-project' } }
        : { success: true },
    }));
    const result = await call('platform_knowledge_bases', {
      action: 'update',
      projectId: 'p',
      kbId: 'kb',
      patch: { name: 'Wrong' },
    });
    expect(result).toMatchObject({ success: false, code: 'PROJECT_MISMATCH' });
    expect(calls.map(({ method }) => method)).toEqual(['GET']);
  });

  it('rejects a linked source index from another project before listing sources', async () => {
    const { calls, call } = await harness((path) => ({
      body: path.endsWith('/idx')
        ? { index: { _id: 'idx', projectId: 'different-project' } }
        : { sources: [] },
    }));
    const result = await call('platform_knowledge_bases', {
      action: 'list_sources',
      projectId: 'p',
      indexId: 'idx',
    });
    expect(result).toMatchObject({ success: false, code: 'PROJECT_MISMATCH' });
    expect(calls.map(({ path }) => path)).toEqual(['/api/search-ai/indexes/idx']);
  });

  it('ingests inline KB text through a verified index and reads document status', async () => {
    const { calls, call } = await harness((path) => ({
      body:
        path === '/api/search-ai/indexes/idx'
          ? { index: { _id: 'idx', projectId: 'p' } }
          : { success: true, data: { documentId: 'doc-1', status: 'pending' } },
    }));
    expect(
      await call('platform_knowledge_bases', {
        action: 'add_text',
        projectId: 'p',
        indexId: 'idx',
        sourceName: 'Bank policy',
        title: 'Dispute guide',
        text: 'Report duplicate charges within 60 days.',
      }),
    ).toMatchObject({ success: true, data: { documentId: 'doc-1' } });
    await call('platform_knowledge_bases', {
      action: 'list_documents',
      projectId: 'p',
      indexId: 'idx',
      limit: 5,
    });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/search-ai/indexes/idx',
      'POST /api/search-ai/indexes/idx/documents?projectId=p',
      'GET /api/search-ai/indexes/idx',
      'GET /api/search-ai/indexes/idx/documents?limit=5',
    ]);
    expect(calls[1]?.body).toMatchObject({
      sourceName: 'Bank policy',
      contentType: 'text/plain',
      data: 'Report duplicate charges within 60 days.',
    });
  });

  it('does not report a duplicate errored document as successful ingestion', async () => {
    const { call } = await harness((path) => ({
      body:
        path === '/api/search-ai/indexes/idx'
          ? { index: { _id: 'idx', projectId: 'p' } }
          : {
              success: true,
              data: {
                documentId: 'doc-1',
                status: 'error',
                message: 'Document already exists (duplicate content hash).',
              },
            },
    }));
    const outcome = await call('platform_knowledge_bases', {
      action: 'add_text',
      projectId: 'p',
      indexId: 'idx',
      sourceName: 'Bank policy',
      title: 'Dispute guide',
      text: 'Report duplicate charges within 60 days.',
    });
    expect(outcome).toMatchObject({
      success: false,
      code: 'DOCUMENT_PROCESSING_FAILED',
      documentId: 'doc-1',
    });
  });

  it('exposes declarations, profile authoring, and the independent profile readback', async () => {
    const { calls, call } = await harness();
    await call('platform_memory', { action: 'list_declarations', projectId: 'p' });
    const profile = { mode: 'structured', name: 'Care', priority: 1, whenExpression: 'true' };
    await call('platform_behavior_profiles', { action: 'create', projectId: 'p', profile });
    await call('platform_behavior_profiles', {
      action: 'get',
      projectId: 'p',
      profileName: 'Care',
    });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/projects/p/memory-declarations',
      'POST /api/projects/p/behavior-profiles',
      'GET /api/projects/p/behavior-profiles/Care',
    ]);
  });

  it('preserves Inbox 429, blocks unconfirmed resolution, and does not retry either call', async () => {
    const { calls, call } = await harness(() => ({
      status: 429,
      body: { success: false, error: { code: 'RATE_LIMITED' } },
    }));
    const limited = await call('platform_inbox', { action: 'list', projectId: 'p' });
    expect(limited).toMatchObject({ success: false, status: 429 });
    const blocked = await call('platform_inbox', {
      action: 'resolve',
      projectId: 'p',
      taskId: 't',
      decision: 'approved',
      confirm: false,
    });
    expect(blocked).toMatchObject({ success: false, needsConfirmation: true });
    expect(calls).toHaveLength(1);
  });

  it('guards policy activation and routes project provider impact separately', async () => {
    const { calls, call } = await harness();
    expect(
      await call('platform_guardrails', {
        action: 'create_policy',
        projectId: 'p',
        policy: { name: 'Safe', settings: {}, status: 'active' },
      }),
    ).toMatchObject({ success: false });
    await call('platform_guardrails', { action: 'list_policies', projectId: 'p' });
    await call('platform_guardrails', {
      action: 'provider_impact',
      projectId: 'p',
      providerId: 'g',
    });
    expect(calls.map(({ path }) => path)).toEqual([
      '/api/admin/guardrail-policies?projectId=p',
      '/api/projects/p/guardrail-providers/g/impact',
    ]);
  });

  it('rejects guardrail rules that Runtime would silently discard', async () => {
    const { calls, call } = await harness();
    const nameless = await call('platform_guardrails', {
      action: 'create_policy',
      projectId: 'p',
      policy: {
        name: 'Safe',
        settings: {},
        rules: [{ type: 'keyword', pattern: 'password', action: 'block' }],
      },
    });
    expect(nameless).toMatchObject({ errorName: 'ZodError' });
    expect(String(nameless.error)).toContain('guardrailName');
    const incomplete = await call('platform_guardrails', {
      action: 'create_policy',
      projectId: 'p',
      policy: {
        name: 'Safe',
        settings: {},
        rules: [{ guardrailName: 'no_password', kind: 'input', action: 'block' }],
      },
    });
    expect(incomplete).toMatchObject({ success: false, code: 'RULE_INCOMPLETE' });
    expect(calls).toHaveLength(0);
  });

  it('binds Insights save to the dry-run config and token, with no implicit retry', async () => {
    const { calls, call } = await harness((path) => ({
      body: path.endsWith('/generate?projectId=p')
        ? { success: true, data: { token: '123.456', written: false } }
        : { success: true, data: { entitled: true } },
    }));
    const config = {
      days: 1,
      sessionsPerDay: 1,
      positivity: 0.75,
      intents: [],
      channels: [],
      agentNames: [],
    };
    const dry = await call('platform_insights_generator', {
      action: 'dry_run',
      projectId: 'p',
      config,
    });
    const digest = createHash('sha256').update(JSON.stringify(config)).digest('hex');
    expect(dry.configDigest).toBe(digest);
    const rejected = await call('platform_insights_generator', {
      action: 'save',
      projectId: 'p',
      config: { ...config, days: 2 },
      token: '123.456',
      expectedConfigDigest: digest,
      confirm: true,
    });
    expect(rejected).toMatchObject({ success: false });
    expect(calls).toHaveLength(1);
    await call('platform_insights_generator', {
      action: 'save',
      projectId: 'p',
      config,
      token: '123.456',
      expectedConfigDigest: digest,
      confirm: true,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ mode: 'save', token: '123.456', config });
  });
});
