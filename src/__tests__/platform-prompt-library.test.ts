import { describe, expect, it } from 'vitest';
import {
  platformPromptLibrary,
  platformPromptLibrarySchema,
} from '../tools/platform-prompt-library.js';

const context = {
  httpClient: {
    getBaseUrl: () => 'http://localhost:3112',
    getAuthToken: () => 'test-token',
  },
} as never;

const create = {
  name: 'Greeting',
  initialVersion: { template: 'Hello {{name}}', variables: ['name'] },
};

describe('platform_prompt_library', () => {
  it('advertises 14 strict action schemas with required fields and source limits', () => {
    const actions = [
      'list',
      'get',
      'create',
      'update',
      'delete',
      'list_versions',
      'create_version',
      'get_version',
      'update_version',
      'promote_version',
      'archive_version',
      'references',
      'test',
      'experiment',
    ];
    expect(platformPromptLibrarySchema.options.map((option) => option.shape.action.value)).toEqual(
      actions,
    );
    expect(
      platformPromptLibrarySchema.safeParse({ action: 'create', projectId: 'p' }).success,
    ).toBe(false);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'create',
        projectId: 'p',
        definition: create,
      }).success,
    ).toBe(true);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'create',
        projectId: 'p',
        definition: { ...create, token: 'secret' },
      }).success,
    ).toBe(false);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'test',
        projectId: 'p',
        request: { panes: [] },
      }).success,
    ).toBe(false);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'test',
        projectId: 'p',
        request: {
          panes: Array.from({ length: 6 }, () => ({ promptVersionId: 'v', tenantModelId: 'm' })),
        },
      }).success,
    ).toBe(false);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'experiment',
        projectId: 'p',
        request: { tenantModelId: 'm', variants: [{ template: 'x' }] },
      }).success,
    ).toBe(true);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'experiment',
        projectId: 'p',
        request: { modelId: 'm', variants: [{ template: 'x' }] },
      }).success,
    ).toBe(false);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'create_version',
        projectId: 'p',
        promptId: 'x',
        version: { template: 'é'.repeat(16385) },
      }).success,
    ).toBe(false);
    expect(
      platformPromptLibrarySchema.safeParse({
        action: 'test',
        projectId: 'p',
        request: {
          panes: [{ promptVersionId: 'v', tenantModelId: 'm' }],
          variables: { name: 'é'.repeat(4096) },
        },
      }).success,
    ).toBe(true);
  });

  it('maps all 14 actions to one direct Studio call', async () => {
    const root = '/api/projects/p/prompt-library';
    const cases: Array<[unknown, string, string, unknown?]> = [
      [
        {
          action: 'list',
          projectId: 'p',
          status: 'active',
          tags: ['a', 'b'],
          limit: 5,
          offset: 10,
        },
        'GET',
        `${root}/prompts?status=active&tags=a%2Cb&limit=5&offset=10`,
      ],
      [{ action: 'get', projectId: 'p', promptId: 'x' }, 'GET', `${root}/prompts/x`],
      [{ action: 'create', projectId: 'p', definition: create }, 'POST', `${root}/prompts`, create],
      [
        { action: 'update', projectId: 'p', promptId: 'x', patch: { name: 'New' } },
        'PATCH',
        `${root}/prompts/x`,
        { name: 'New' },
      ],
      [
        { action: 'delete', projectId: 'p', promptId: 'x', confirm: true },
        'DELETE',
        `${root}/prompts/x`,
      ],
      [
        { action: 'list_versions', projectId: 'p', promptId: 'x' },
        'GET',
        `${root}/prompts/x/versions`,
      ],
      [
        { action: 'create_version', projectId: 'p', promptId: 'x', version: { template: 'Hi' } },
        'POST',
        `${root}/prompts/x/versions`,
        { template: 'Hi' },
      ],
      [
        { action: 'get_version', projectId: 'p', promptId: 'x', versionId: 'v' },
        'GET',
        `${root}/prompts/x/versions/v`,
      ],
      [
        {
          action: 'update_version',
          projectId: 'p',
          promptId: 'x',
          versionId: 'v',
          patch: { template: 'Hello' },
        },
        'PATCH',
        `${root}/prompts/x/versions/v`,
        { template: 'Hello' },
      ],
      [
        { action: 'promote_version', projectId: 'p', promptId: 'x', versionId: 'v' },
        'POST',
        `${root}/prompts/x/versions/v/promote`,
      ],
      [
        { action: 'archive_version', projectId: 'p', promptId: 'x', versionId: 'v', confirm: true },
        'POST',
        `${root}/prompts/x/versions/v/archive`,
      ],
      [
        { action: 'references', projectId: 'p', promptId: 'x' },
        'GET',
        `${root}/prompts/x/references`,
      ],
      [
        {
          action: 'test',
          projectId: 'p',
          request: { panes: [{ promptVersionId: 'v', tenantModelId: 'm' }], userMessage: 'Hi' },
        },
        'POST',
        `${root}/test`,
        { panes: [{ promptVersionId: 'v', tenantModelId: 'm' }], userMessage: 'Hi' },
      ],
      [
        {
          action: 'experiment',
          projectId: 'p',
          request: { tenantModelId: 'm', variants: [{ template: 'Hi' }] },
        },
        'POST',
        `${root}/experiments/run`,
        { tenantModelId: 'm', variants: [{ template: 'Hi' }] },
      ],
    ];
    for (const [args, method, path, body] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const result = await platformPromptLibrary(args as never, context, {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: init?.body as string | undefined });
          return Response.json({ success: true, data: { id: 'x' } });
        },
      });
      expect(JSON.parse(result)).toMatchObject({ success: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls[0]?.body && JSON.parse(calls[0].body)).toEqual(body);
      expect(calls[0]?.url).not.toContain('/import');
    }
  });

  it('blocks unsafe inputs before transport and preserves sanitized upstream failures', async () => {
    let calls = 0;
    const deps = {
      fetchWithTimeout: async () => {
        calls++;
        return Response.json({ ok: true });
      },
    };
    for (const input of [
      { action: 'delete', projectId: 'p', promptId: 'x', confirm: false },
      { action: 'archive_version', projectId: 'p', promptId: 'x', versionId: 'v', confirm: false },
      { action: 'update', projectId: 'p', promptId: 'x', patch: {} },
      { action: 'get', projectId: 'p', promptId: '../bad' },
      { action: 'create', projectId: 'p', definition: { ...create, authorization: 'secret' } },
      {
        action: 'test',
        projectId: 'p',
        request: {
          panes: [{ promptVersionId: 'v', tenantModelId: 'm' }],
          variables: Object.fromEntries(
            Array.from({ length: 21 }, (_, index) => [`k${index}`, 'x']),
          ),
        },
      },
    ]) {
      const result = await platformPromptLibrary(input as never, context, deps);
      expect(JSON.parse(result)).toMatchObject({ success: false });
      expect(result).not.toContain('secret');
    }
    expect(calls).toBe(0);
    const invalid = await platformPromptLibrary(
      { action: 'create', projectId: 'p' } as never,
      context,
      deps,
    );
    expect(JSON.parse(invalid)).toMatchObject({ success: false, issues: [{ path: 'definition' }] });
    expect(calls).toBe(0);
    const failed = await platformPromptLibrary(
      { action: 'promote_version', projectId: 'p', promptId: 'x', versionId: 'v' },
      context,
      {
        fetchWithTimeout: async () =>
          Response.json(
            { error: { code: 'PROMPT_LIBRARY_HAS_REFERENCES', message: 'conflict' } },
            { status: 409 },
          ),
      },
    );
    expect(JSON.parse(failed)).toMatchObject({
      success: false,
      status: 409,
      body: { error: { code: 'PROMPT_LIBRARY_HAS_REFERENCES' } },
    });
    expect(failed).not.toContain('import');
  });

  it('reports all failed test panes as failure even when Studio responds HTTP 200', async () => {
    const result = await platformPromptLibrary(
      {
        action: 'test',
        projectId: 'p',
        request: { panes: [{ promptVersionId: 'v', tenantModelId: 'm' }] },
      },
      context,
      {
        fetchWithTimeout: async () =>
          Response.json({
            success: true,
            data: {
              panes: [],
              failedPanes: [
                { error: { code: 'PROMPT_LIBRARY_MODEL_NOT_FOUND', message: 'Model unavailable' } },
              ],
            },
          }),
      },
    );
    expect(JSON.parse(result)).toMatchObject({
      success: false,
      code: 'PROMPT_LIBRARY_ALL_PANES_FAILED',
      failedPanes: [{ error: { code: 'PROMPT_LIBRARY_MODEL_NOT_FOUND' } }],
    });
  });
});
