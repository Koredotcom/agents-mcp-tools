import { describe, expect, it } from 'vitest';
import { platformAlerts, platformAlertsSchema } from '../tools/platform-alerts.js';

const ctx = {
  httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
} as never;
const rule = {
  name: 'Errors',
  metricId: 'agent.error_rate',
  subject: 'agent',
  condition: 'gt',
  threshold: 5,
  channels: [{ type: 'email', config: { recipients: ['ops@example.test'] } }],
} as const;

describe('platform_alerts', () => {
  it('accepts catalog rules and rejects legacy SQL or raw secrets', () => {
    expect(platformAlertsSchema.options.map((option) => option.shape.action.value)).toEqual([
      'metrics',
      'list',
      'create',
      'update',
      'delete',
      'test',
      'history',
    ]);
    expect(platformAlertsSchema.safeParse({ action: 'create', projectId: 'p', rule }).success).toBe(
      true,
    );
    expect(
      platformAlertsSchema.safeParse({
        action: 'create',
        projectId: 'p',
        rule: { ...rule, sourceTable: 'events' },
      }).success,
    ).toBe(false);
    expect(
      platformAlertsSchema.safeParse({
        action: 'create',
        projectId: 'p',
        rule: {
          ...rule,
          channels: [{ type: 'webhook', config: { url: 'https://example.test', secret: 'x' } }],
        },
      }).success,
    ).toBe(false);
  });

  it('maps seven actions to direct Studio routes', async () => {
    const root = '/api/projects/p';
    const cases: Array<[unknown, string, string, unknown?]> = [
      [
        { action: 'metrics', projectId: 'p', subject: 'agent' },
        'GET',
        `${root}/alert-metrics?subject=agent`,
      ],
      [{ action: 'list', projectId: 'p' }, 'GET', `${root}/alerts`],
      [{ action: 'create', projectId: 'p', rule }, 'POST', `${root}/alerts`, rule],
      [
        { action: 'update', projectId: 'p', alertId: 'a', patch: { enabled: false } },
        'PUT',
        `${root}/alerts/a`,
        { enabled: false },
      ],
      [
        { action: 'delete', projectId: 'p', alertId: 'a', confirm: true },
        'DELETE',
        `${root}/alerts/a`,
      ],
      [{ action: 'test', projectId: 'p', alertId: 'a' }, 'POST', `${root}/alerts/a/test`],
      [{ action: 'history', projectId: 'p', alertId: 'a' }, 'GET', `${root}/alerts/a/history`],
    ];
    for (const [args, method, path, body] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const output = await platformAlerts(args as never, ctx, {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: init?.body as string | undefined });
          return Response.json({ success: true, data: { id: 'a' } });
        },
      });
      expect(JSON.parse(output)).toMatchObject({ success: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls[0]?.body ? JSON.parse(calls[0].body) : undefined).toEqual(body);
      expect(calls[0]?.url).not.toContain('/import');
    }
  });

  it('rejects invalid inputs without I/O and preserves denial status', async () => {
    let calls = 0;
    const deps = {
      fetchWithTimeout: async () => {
        calls++;
        return Response.json({});
      },
    };
    for (const args of [
      { action: 'create', projectId: 'p', rule: { ...rule, windowMinutes: 1 } },
      { action: 'update', projectId: 'p', alertId: 'a', patch: {} },
      { action: 'delete', projectId: 'p', alertId: 'a', confirm: false },
      { action: 'test', projectId: 'p', alertId: '../bad' },
      {
        action: 'create',
        projectId: 'p',
        rule: {
          ...rule,
          channels: [
            { type: 'email', config: { recipients: ['ops@example.test'], apiKey: 'secret' } },
          ],
        },
      },
    ])
      expect(JSON.parse(await platformAlerts(args as never, ctx, deps))).toMatchObject({
        success: false,
      });
    expect(calls).toBe(0);
    const denied = await platformAlerts({ action: 'test', projectId: 'p', alertId: 'a' }, ctx, {
      fetchWithTimeout: async () =>
        Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }),
    });
    expect(JSON.parse(denied)).toMatchObject({ success: false, status: 403 });
    const source = await platformAlerts({ action: 'list', projectId: 'p' }, ctx, {
      fetchWithTimeout: async () =>
        Response.json({ success: true, data: { token: 'server-secret' } }),
    });
    expect(JSON.parse(source).data.token).toBe('[REDACTED]');
  });
});
