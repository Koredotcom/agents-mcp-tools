import { describe, expect, it } from 'vitest';
import {
  platformExternalAgents,
  platformExternalAgentsSchema,
} from '../tools/platform-external-agents.js';

const ctx = {
  httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
} as never;
const definition = {
  name: 'PartnerAgent',
  endpoint: 'https://partner.example.test/a2a',
  protocol: 'a2a',
  authType: 'none',
} as const;

describe('platform_external_agents', () => {
  it('has six strict direct actions and no inline credential shape', () => {
    expect(platformExternalAgentsSchema.options.map((option) => option.shape.action.value)).toEqual(
      ['list', 'get', 'create', 'update', 'delete', 'test_connection'],
    );
    expect(
      platformExternalAgentsSchema.safeParse({ action: 'create', projectId: 'p', definition })
        .success,
    ).toBe(true);
    expect(
      platformExternalAgentsSchema.safeParse({
        action: 'create',
        projectId: 'p',
        definition: { ...definition, authConfig: { value: 'secret' } },
      }).success,
    ).toBe(false);
    expect(
      platformExternalAgentsSchema.safeParse({
        action: 'create',
        projectId: 'p',
        definition: { ...definition, authType: 'bearer' },
      }).success,
    ).toBe(false);
  });

  it('maps all actions to one Studio request and never import', async () => {
    const root = '/api/projects/p/external-agents';
    const cases: Array<[unknown, string, string, unknown?]> = [
      [{ action: 'list', projectId: 'p' }, 'GET', root],
      [{ action: 'get', projectId: 'p', agentId: 'a' }, 'GET', `${root}/a`],
      [{ action: 'create', projectId: 'p', definition }, 'POST', root, definition],
      [
        {
          action: 'update',
          projectId: 'p',
          agentId: 'a',
          patch: { endpoint: 'https://new.example.test/a2a' },
        },
        'PATCH',
        `${root}/a`,
        { endpoint: 'https://new.example.test/a2a' },
      ],
      [{ action: 'delete', projectId: 'p', agentId: 'a', confirm: true }, 'DELETE', `${root}/a`],
      [
        { action: 'test_connection', projectId: 'p', agentId: 'a' },
        'POST',
        `${root}/a/test-connection`,
      ],
    ];
    for (const [args, method, path, body] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const result = await platformExternalAgents(args as never, ctx, {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: init?.body as string | undefined });
          return method === 'DELETE'
            ? new Response(null, { status: 204 })
            : Response.json({ success: true, data: { id: 'a' } });
        },
      });
      expect(JSON.parse(result)).toMatchObject({ success: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls[0]?.body ? JSON.parse(calls[0].body) : undefined).toEqual(body);
      expect(calls[0]?.url).not.toContain('/import');
    }
  });

  it('rejects unsafe requests before I/O and preserves source status', async () => {
    let calls = 0;
    const deps = {
      fetchWithTimeout: async () => {
        calls++;
        return Response.json({});
      },
    };
    for (const args of [
      { action: 'create', projectId: 'p', definition: { ...definition, name: 'bad-name' } },
      { action: 'delete', projectId: 'p', agentId: 'a', confirm: false },
      { action: 'update', projectId: 'p', agentId: 'a', patch: {} },
      { action: 'get', projectId: 'p', agentId: '../bad' },
      { action: 'create', projectId: 'p', definition: { ...definition, apiKey: 'secret' } },
    ])
      expect(JSON.parse(await platformExternalAgents(args as never, ctx, deps))).toMatchObject({
        success: false,
      });
    expect(calls).toBe(0);
    const denied = await platformExternalAgents(
      { action: 'test_connection', projectId: 'p', agentId: 'a' },
      ctx,
      {
        fetchWithTimeout: async () =>
          Response.json({ error: { code: 'FORBIDDEN', message: 'denied' } }, { status: 403 }),
      },
    );
    expect(JSON.parse(denied)).toMatchObject({ success: false, status: 403 });
    const source = await platformExternalAgents(
      { action: 'get', projectId: 'p', agentId: 'a' },
      ctx,
      {
        fetchWithTimeout: async () =>
          Response.json({
            success: true,
            data: { authProfileId: 'profile-1', token: 'server-secret' },
          }),
      },
    );
    expect(JSON.parse(source).data).toEqual({ authProfileId: 'profile-1', token: '[REDACTED]' });
  });
});
