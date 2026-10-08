import { describe, expect, it } from 'vitest';
import { platformOmnichannel, platformOmnichannelSchema } from '../tools/platform-omnichannel.js';

const ctx = {
  httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
} as never;
const config = {
  displayName: 'App',
  mode: 'signed_webhook',
  endpointUrl: 'https://mobile.example.test/events',
  authProfileId: 'profile-1',
  capabilities: ['delivery_status'],
  expectedConfigVersion: 2,
} as const;

describe('platform_omnichannel', () => {
  it('advertises settings and mobile actions without a live identity/join action', () => {
    const actions = platformOmnichannelSchema.options.map((option) => option.shape.action.value);
    expect(actions).toEqual([
      'get_settings',
      'update_settings',
      'audit',
      'list_mobile',
      'get_mobile',
      'put_mobile',
      'delete_mobile',
      'health_mobile',
      'test_mobile',
      'rotate_mobile',
    ]);
    expect(actions).not.toContain('join_link');
    expect(
      platformOmnichannelSchema.safeParse({
        action: 'put_mobile',
        projectId: 'p',
        integrationKey: 'ios',
        config,
      }).success,
    ).toBe(true);
    expect(
      platformOmnichannelSchema.safeParse({
        action: 'put_mobile',
        projectId: 'p',
        integrationKey: 'ios',
        config: { ...config, secret: 'x' },
      }).success,
    ).toBe(false);
  });

  it('maps all actions to one direct Studio request', async () => {
    const root = '/api/projects/p/omnichannel';
    const mobile = `${root}/mobile-integrations`;
    const key = `${mobile}/ios`;
    const cases: Array<[unknown, string, string, unknown?]> = [
      [{ action: 'get_settings', projectId: 'p' }, 'GET', root],
      [
        { action: 'update_settings', projectId: 'p', patch: { recall: { enabled: true } } },
        'PATCH',
        root,
        { recall: { enabled: true } },
      ],
      [{ action: 'audit', projectId: 'p' }, 'GET', `${root}/audit`],
      [{ action: 'list_mobile', projectId: 'p' }, 'GET', mobile],
      [{ action: 'get_mobile', projectId: 'p', integrationKey: 'ios' }, 'GET', key],
      [{ action: 'put_mobile', projectId: 'p', integrationKey: 'ios', config }, 'PUT', key, config],
      [
        {
          action: 'delete_mobile',
          projectId: 'p',
          integrationKey: 'ios',
          expectedConfigVersion: 2,
          confirm: true,
        },
        'DELETE',
        key,
        { expectedConfigVersion: 2 },
      ],
      [{ action: 'health_mobile', projectId: 'p', integrationKey: 'ios' }, 'GET', `${key}/health`],
      [{ action: 'test_mobile', projectId: 'p', integrationKey: 'ios' }, 'POST', `${key}/test`, {}],
      [
        {
          action: 'rotate_mobile',
          projectId: 'p',
          integrationKey: 'ios',
          authProfileId: 'profile-2',
          expectedConfigVersion: 2,
          confirm: true,
        },
        'POST',
        `${key}/rotate`,
        { authProfileId: 'profile-2', expectedConfigVersion: 2 },
      ],
    ];
    for (const [args, method, path, body] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const output = await platformOmnichannel(args as never, ctx, {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: init?.body as string | undefined });
          return Response.json({ success: true, data: { ok: true } });
        },
      });
      expect(JSON.parse(output)).toMatchObject({ success: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls[0]?.body ? JSON.parse(calls[0].body) : undefined).toEqual(body);
      expect(calls[0]?.url).not.toContain('/import');
    }
  });

  it('rejects unsafe inputs and preserves defaults, null compatibility and denial', async () => {
    let calls = 0;
    const deps = {
      fetchWithTimeout: async () => {
        calls++;
        return Response.json({});
      },
    };
    for (const args of [
      {
        action: 'put_mobile',
        projectId: 'p',
        integrationKey: 'ios',
        config: { ...config, mode: 'raw_secret' },
      },
      { action: 'update_settings', projectId: 'p', patch: {} },
      { action: 'delete_mobile', projectId: 'p', integrationKey: 'ios', confirm: false },
      {
        action: 'rotate_mobile',
        projectId: 'p',
        integrationKey: 'ios',
        authProfileId: 'profile-2',
        confirm: false,
      },
      { action: 'get_mobile', projectId: 'p', integrationKey: '../bad' },
      {
        action: 'put_mobile',
        projectId: 'p',
        integrationKey: 'ios',
        config: { ...config, apiKey: 'secret' },
      },
    ])
      expect(JSON.parse(await platformOmnichannel(args as never, ctx, deps))).toMatchObject({
        success: false,
      });
    expect(calls).toBe(0);
    for (const data of [{ recall: { enabled: false } }, null]) {
      const output = await platformOmnichannel({ action: 'get_settings', projectId: 'p' }, ctx, {
        fetchWithTimeout: async () => Response.json({ success: true, data }),
      });
      expect(JSON.parse(output)).toEqual({ success: true, data });
    }
    const denied = await platformOmnichannel({ action: 'get_settings', projectId: 'p' }, ctx, {
      fetchWithTimeout: async () => Response.json({ error: { code: 'DENIED' } }, { status: 403 }),
    });
    expect(JSON.parse(denied)).toMatchObject({ success: false, status: 403 });
    const source = await platformOmnichannel(
      { action: 'get_mobile', projectId: 'p', integrationKey: 'ios' },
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
