import { describe, expect, it } from 'vitest';

import {
  platformAgents,
  platformAgentsSchema,
  legacyPlatformAgentsSchema,
} from '../tools/platform-agents.js';

describe('platform_agents security boundary', () => {
  it('rejects credential-bearing DSL before transport', async () => {
    let called = false;
    const result = await platformAgents(
      {
        action: 'save_dsl',
        projectId: 'project-1',
        agentName: 'SupportAgent',
        dslContent: 'authorization=sentinel',
      },
      {
        httpClient: {
          put: async () => {
            called = true;
            return {};
          },
        },
      } as never,
    );

    expect(result).not.toContain('sentinel');
    expect(called).toBe(false);
  });

  it('sanitizes successful responses and thrown error messages', async () => {
    const success = await platformAgents({ action: 'list', projectId: 'project-1' }, {
      httpClient: { get: async () => ({ token: 'sentinel' }) },
    } as never);
    expect(success).not.toContain('sentinel');
    expect(success).toContain('[REDACTED]');

    const failure = await platformAgents({ action: 'list', projectId: 'project-1' }, {
      httpClient: {
        get: async () => {
          throw new Error('private_key=sentinel');
        },
      },
    } as never);
    expect(failure).not.toContain('sentinel');
    expect(failure).toContain('[REDACTED]');
  });
});

describe('platform_agents create (ABLP-4650)', () => {
  it('requires agentName', async () => {
    const result = await platformAgents({ action: 'create', projectId: 'project-1' }, {
      httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'tok' },
    } as never);
    expect(result).toContain('agentName is required');
  });

  it('refuses credential-bearing DSL before any transport', async () => {
    const result = await platformAgents(
      {
        action: 'create',
        projectId: 'project-1',
        agentName: 'Drafter',
        dslContent: 'api_key=sentinel',
      },
      {
        httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'tok' },
      } as never,
    );
    expect(result).not.toContain('sentinel');
    expect(result).toContain('not allowed');
  });

  it('creates a named agent through Studio POST without importing a package', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const result = await platformAgents(
      {
        action: 'create',
        projectId: 'project-1',
        agentName: 'Drafter',
        description: 'Drafts replies',
        dslContent: 'AGENT: Drafter',
      },
      {
        httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'tok' },
      } as never,
      {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: String(init?.body) });
          return Response.json({ name: 'Drafter' });
        },
      },
    );
    expect(JSON.parse(result)).toMatchObject({ success: true, data: { name: 'Drafter' } });
    expect(calls).toEqual([
      {
        url: 'http://localhost:5173/api/projects/project-1/agents',
        method: 'POST',
        body: JSON.stringify({
          name: 'Drafter',
          dslContent: 'AGENT: Drafter',
          description: 'Drafts replies',
        }),
      },
    ]);
  });

  it('preserves Studio validation details for a rejected create', async () => {
    const result = await platformAgents(
      { action: 'create', projectId: 'project-1', agentName: 'Drafter' },
      {
        httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'tok' },
      } as never,
      {
        fetchWithTimeout: async () =>
          Response.json({ error: 'Name already exists' }, { status: 409 }),
      },
    );
    expect(JSON.parse(result)).toMatchObject({ success: false });
    expect(result).toContain('409');
  });
});

describe('platform_agents guarded edit', () => {
  const ctx = {
    httpClient: {
      getBaseUrl: () => 'http://localhost:3112',
      getAuthToken: () => 'test-token',
    },
  } as never;

  it('advertises a hash only for edit_dsl and keeps old actions valid', () => {
    for (const action of ['list', 'get', 'create', 'save_dsl'] as const) {
      expect(platformAgentsSchema.safeParse({ action, projectId: 'project-1' }).success).toBe(true);
      expect(legacyPlatformAgentsSchema.safeParse({ action, projectId: 'project-1' }).success).toBe(
        true,
      );
    }
    expect(
      platformAgentsSchema.safeParse({
        action: 'edit_dsl',
        projectId: 'project-1',
        agentName: 'Support',
        dslContent: 'AGENT: Support',
      }).success,
    ).toBe(false);
    expect(
      platformAgentsSchema.safeParse({
        action: 'edit_dsl',
        projectId: 'project-1',
        agentName: 'Support',
        dslContent: 'AGENT: Support',
        expectedSourceHash: null,
      }).success,
    ).toBe(true);
    expect(
      legacyPlatformAgentsSchema.safeParse({
        action: 'edit_dsl',
        projectId: 'project-1',
        agentName: 'Support',
        dslContent: 'AGENT: Support',
        expectedSourceHash: null,
      }).success,
    ).toBe(false);
  });

  it('uses Studio PUT with an explicit null revision and no import request', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const result = await platformAgents(
      {
        action: 'edit_dsl',
        projectId: 'project-1',
        agentName: 'Support',
        dslContent: 'AGENT: Support',
        expectedSourceHash: null,
      },
      ctx,
      {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: String(init?.body) });
          return Response.json({ success: true, sourceHash: 'hash-2' });
        },
      },
    );
    expect(JSON.parse(result)).toMatchObject({ success: true, data: { sourceHash: 'hash-2' } });
    expect(calls).toEqual([
      {
        url: 'http://localhost:5173/api/projects/project-1/agents/Support/dsl',
        method: 'PUT',
        body: JSON.stringify({ dslContent: 'AGENT: Support', expectedSourceHash: null }),
      },
    ]);
  });

  it('preserves Studio conflict and denial status without retrying', async () => {
    for (const status of [403, 409]) {
      let calls = 0;
      const result = await platformAgents(
        {
          action: 'edit_dsl',
          projectId: 'project-1',
          agentName: 'Support',
          dslContent: 'AGENT: Support',
          expectedSourceHash: 'stale',
        },
        ctx,
        {
          fetchWithTimeout: async () => {
            calls++;
            return Response.json(
              { error: status === 409 ? 'Source conflict' : 'Forbidden' },
              { status },
            );
          },
        },
      );
      expect(JSON.parse(result)).toMatchObject({ success: false, status });
      expect(calls).toBe(1);
    }
  });

  it('keeps legacy list, get, and save_dsl on Runtime and guards missing fields', async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const legacy = {
      httpClient: {
        get: async (path: string) => {
          calls.push({ method: 'GET', path });
          return { agents: [] };
        },
        put: async (path: string, body: unknown) => {
          calls.push({ method: 'PUT', path, body });
          return { saved: true };
        },
      },
    } as never;
    expect(
      JSON.parse(await platformAgents({ action: 'list', projectId: 'p' }, legacy)),
    ).toMatchObject({ success: true });
    expect(
      JSON.parse(
        await platformAgents({ action: 'get', projectId: 'p', agentName: 'Support' }, legacy),
      ),
    ).toMatchObject({ success: true });
    expect(
      JSON.parse(
        await platformAgents(
          {
            action: 'save_dsl',
            projectId: 'p',
            agentName: 'Support',
            dslContent: 'AGENT: Support',
          },
          legacy,
        ),
      ),
    ).toMatchObject({ success: true });
    expect(calls).toEqual([
      { method: 'GET', path: '/api/projects/p/agents' },
      { method: 'GET', path: '/api/projects/p/agents/Support' },
      {
        method: 'PUT',
        path: '/api/projects/p/agents/Support/dsl',
        body: { dslContent: 'AGENT: Support' },
      },
    ]);
    for (const input of [
      { action: 'get', projectId: 'p' },
      { action: 'save_dsl', projectId: 'p' },
      { action: 'save_dsl', projectId: 'p', agentName: 'Support' },
    ] as const) {
      expect(JSON.parse(await platformAgents(input, legacy))).toMatchObject({ success: false });
    }
    expect(calls).toHaveLength(3);
  });

  it('reports bounded-body errors and missing guarded routes without import guidance', async () => {
    const input = {
      action: 'edit_dsl',
      projectId: 'p',
      agentName: 'Support',
      dslContent: 'AGENT: Support',
      expectedSourceHash: 'hash-1',
    } as const;
    const oversized = await platformAgents(input, ctx, {
      fetchWithTimeout: async () =>
        new Response('private_key=secret', { headers: { 'content-length': '1048577' } }),
    });
    expect(JSON.parse(oversized)).toMatchObject({ success: false, code: 'RESPONSE_TOO_LARGE' });
    expect(oversized).not.toContain('secret');
    const missing = await platformAgents(input, ctx, {
      fetchWithTimeout: async () => Response.json({}, { status: 404 }),
    });
    expect(JSON.parse(missing)).toMatchObject({ success: false, status: 404 });
    expect(missing).not.toContain('import');
  });
});

describe('platform_agents prompt library reference', () => {
  const ctx = {
    httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
  } as never;

  it('advertises set and Studio-backed get only in current discovery schema', () => {
    const ref = { promptId: 'prompt-1', versionId: 'version-1' };
    expect(
      platformAgentsSchema.safeParse({
        action: 'set_prompt_ref',
        projectId: 'p',
        agentName: 'A',
        promptRef: ref,
      }).success,
    ).toBe(true);
    expect(
      platformAgentsSchema.safeParse({
        action: 'set_prompt_ref',
        projectId: 'p',
        agentName: 'A',
        promptRef: null,
      }).success,
    ).toBe(true);
    expect(
      platformAgentsSchema.safeParse({ action: 'set_prompt_ref', projectId: 'p', agentName: 'A' })
        .success,
    ).toBe(false);
    expect(
      platformAgentsSchema.safeParse({ action: 'get_prompt_ref', projectId: 'p', agentName: 'A' })
        .success,
    ).toBe(true);
    expect(
      legacyPlatformAgentsSchema.safeParse({
        action: 'set_prompt_ref',
        projectId: 'p',
        agentName: 'A',
        promptRef: ref,
      }).success,
    ).toBe(false);
    expect(
      legacyPlatformAgentsSchema.safeParse({
        action: 'get_prompt_ref',
        projectId: 'p',
        agentName: 'A',
      }).success,
    ).toBe(false);
  });

  it('pins, reads and clears through direct Studio routes with no import', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const ref = { promptId: 'prompt-1', versionId: 'version-1' };
    const fetchWithTimeout = async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body as string | undefined });
      return Response.json(
        init?.method === 'GET'
          ? {
              agent: {
                name: 'Support',
                systemPromptLibraryRef: { ...ref, resolvedHash: 'hash-1' },
              },
              canEdit: true,
            }
          : {
              name: 'Support',
              systemPromptLibraryRef:
                init?.body && JSON.parse(String(init.body)).systemPromptLibraryRef,
            },
      );
    };
    const pin = await platformAgents(
      { action: 'set_prompt_ref', projectId: 'p', agentName: 'Support', promptRef: ref },
      ctx,
      { fetchWithTimeout },
    );
    expect(JSON.parse(pin)).toMatchObject({ success: true });
    const read = await platformAgents(
      { action: 'get_prompt_ref', projectId: 'p', agentName: 'Support' },
      ctx,
      { fetchWithTimeout },
    );
    expect(JSON.parse(read)).toMatchObject({
      success: true,
      data: { agentName: 'Support', promptRef: { ...ref, resolvedHash: 'hash-1' }, canEdit: true },
    });
    const clear = await platformAgents(
      { action: 'set_prompt_ref', projectId: 'p', agentName: 'Support', promptRef: null },
      ctx,
      { fetchWithTimeout },
    );
    expect(JSON.parse(clear)).toMatchObject({ success: true });
    expect(calls).toEqual([
      {
        url: 'http://localhost:5173/api/projects/p/agents/Support',
        method: 'PATCH',
        body: JSON.stringify({ systemPromptLibraryRef: ref }),
      },
      {
        url: 'http://localhost:5173/api/projects/p/agents/Support',
        method: 'GET',
        body: undefined,
      },
      {
        url: 'http://localhost:5173/api/projects/p/agents/Support',
        method: 'PATCH',
        body: JSON.stringify({ systemPromptLibraryRef: null }),
      },
    ]);
  });

  it('rejects unsafe IDs and preserves denial/ambiguous errors for readback', async () => {
    let calls = 0;
    const denied = await platformAgents(
      {
        action: 'set_prompt_ref',
        projectId: 'p',
        agentName: 'Support',
        promptRef: { promptId: '../bad', versionId: 'v' },
      },
      ctx,
      {
        fetchWithTimeout: async () => {
          calls++;
          return Response.json({});
        },
      },
    );
    expect(JSON.parse(denied)).toMatchObject({ success: false });
    expect(calls).toBe(0);
    for (const status of [400, 403, 404, 500]) {
      const result = await platformAgents(
        { action: 'set_prompt_ref', projectId: 'p', agentName: 'Support', promptRef: null },
        ctx,
        {
          fetchWithTimeout: async () => Response.json({ error: 'failure' }, { status }),
        },
      );
      expect(JSON.parse(result)).toMatchObject({ success: false, status });
      expect(result).not.toContain('import');
    }
    const missing = await platformAgents(
      { action: 'get_prompt_ref', projectId: 'p', agentName: 'Support' },
      ctx,
      {
        fetchWithTimeout: async () => Response.json({ error: 'missing' }, { status: 404 }),
      },
    );
    expect(JSON.parse(missing)).toMatchObject({ success: false, status: 404 });
    const empty = await platformAgents(
      { action: 'get_prompt_ref', projectId: 'p', agentName: 'Support' },
      ctx,
      {
        fetchWithTimeout: async () => Response.json({ success: true }),
      },
    );
    expect(JSON.parse(empty)).toMatchObject({ success: false });
    const unnamed = await platformAgents(
      { action: 'get_prompt_ref', projectId: 'p', agentName: 'Support' },
      ctx,
      {
        fetchWithTimeout: async () => Response.json({ agent: {} }),
      },
    );
    expect(JSON.parse(unnamed)).toMatchObject({
      success: true,
      data: { agentName: 'Support', promptRef: null },
    });
  });
});
