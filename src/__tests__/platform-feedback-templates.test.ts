import { describe, expect, it } from 'vitest';
import {
  platformFeedbackTemplates,
  platformFeedbackTemplatesSchema,
} from '../tools/platform-feedback-templates.js';

const context = {
  httpClient: {
    getBaseUrl: () => 'http://localhost:3112',
    getAuthToken: () => 'test-token',
  },
} as never;

const definition = {
  name: 'Post_Chat_NPS',
  ratingType: 'thumbs' as const,
  strings: { prompt: 'How did we do?' },
  comment: { visibility: 'never' as const },
  voiceCapture: 'not_on_voice' as const,
};

describe('platform_feedback_templates', () => {
  it('publishes required action fields and rejects unsupported scoring', () => {
    expect(
      platformFeedbackTemplatesSchema.safeParse({ action: 'create', projectId: 'p', definition })
        .success,
    ).toBe(true);
    expect(
      platformFeedbackTemplatesSchema.safeParse({ action: 'create', projectId: 'p' }).success,
    ).toBe(false);
    expect(
      platformFeedbackTemplatesSchema.safeParse({
        action: 'create',
        projectId: 'p',
        definition: { ...definition, scoringMethod: 'nps' },
      }).success,
    ).toBe(false);
    expect(
      platformFeedbackTemplatesSchema.safeParse({
        action: 'update',
        projectId: 'p',
        templateId: 't',
        patch: { name: 'L'.repeat(100), strings: { prompt: 'New wording' } },
      }).success,
    ).toBe(true);
    expect(
      platformFeedbackTemplatesSchema.safeParse({
        action: 'delete',
        projectId: 'p',
        templateId: 't',
        confirm: false,
      }).success,
    ).toBe(true);
  });

  it('maps all six operations to one direct Studio request', async () => {
    const cases = [
      [
        { action: 'list', projectId: 'project-1', limit: 5, cursor: 'a/b' },
        'GET',
        '/api/projects/project-1/survey-templates?limit=5&cursor=a%2Fb',
      ],
      [
        { action: 'get', projectId: 'project-1', templateId: 'template-1' },
        'GET',
        '/api/projects/project-1/survey-templates/template-1',
      ],
      [
        { action: 'references', projectId: 'project-1', templateId: 'template-1' },
        'GET',
        '/api/projects/project-1/survey-templates/template-1/references',
      ],
      [
        { action: 'create', projectId: 'project-1', definition },
        'POST',
        '/api/projects/project-1/survey-templates',
      ],
      [
        {
          action: 'update',
          projectId: 'project-1',
          templateId: 'template-1',
          patch: { strings: { prompt: 'New wording' } },
        },
        'PATCH',
        '/api/projects/project-1/survey-templates/template-1',
      ],
      [
        { action: 'delete', projectId: 'project-1', templateId: 'template-1', confirm: true },
        'DELETE',
        '/api/projects/project-1/survey-templates/template-1',
      ],
    ] as const;
    for (const [input, method, path] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const result = await platformFeedbackTemplates(input as never, context, {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: init?.body as string | undefined });
          return Response.json({ success: true, id: 'template-1', name: definition.name });
        },
      });
      expect(JSON.parse(result)).toMatchObject({ success: true, name: definition.name });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls[0]?.url).not.toContain('/import');
    }
  });

  it('refuses unconfirmed delete and unsafe input before transport', async () => {
    let called = false;
    const deps = {
      fetchWithTimeout: async () => {
        called = true;
        return Response.json({});
      },
    };
    const unconfirmed = await platformFeedbackTemplates(
      { action: 'delete', projectId: 'p', templateId: 't', confirm: false },
      context,
      deps,
    );
    expect(JSON.parse(unconfirmed)).toMatchObject({ success: false });
    const unsafe = await platformFeedbackTemplates(
      { action: 'create', projectId: 'p', definition: { ...definition, token: 'secret' } } as never,
      context,
      deps,
    );
    expect(unsafe).not.toContain('secret');
    expect(called).toBe(false);
  });

  it('preserves upstream conflict and denial status without import guidance', async () => {
    for (const status of [400, 403, 404, 409, 422]) {
      const result = await platformFeedbackTemplates(
        { action: 'get', projectId: 'p', templateId: 't' },
        context,
        {
          fetchWithTimeout: async () =>
            Response.json({ error: { code: 'SAMPLE', message: 'explanation' } }, { status }),
        },
      );
      expect(JSON.parse(result)).toMatchObject({
        success: false,
        status,
        body: { error: { code: 'SAMPLE' } },
      });
      expect(result).not.toContain('import');
    }
  });

  it('sends a plain list request and rejects empty patches and unsafe identifiers locally', async () => {
    const calls: string[] = [];
    const deps = {
      fetchWithTimeout: async (url: string) => {
        calls.push(url);
        return Response.json({ data: [] });
      },
    };
    expect(
      JSON.parse(
        await platformFeedbackTemplates({ action: 'list', projectId: 'p' }, context, deps),
      ),
    ).toEqual({ data: [] });
    expect(calls).toEqual(['http://localhost:5173/api/projects/p/survey-templates']);
    const emptyPatch = await platformFeedbackTemplates(
      { action: 'update', projectId: 'p', templateId: 't', patch: {} },
      context,
      deps,
    );
    expect(JSON.parse(emptyPatch)).toMatchObject({ success: false });
    const unsafeId = await platformFeedbackTemplates(
      { action: 'get', projectId: 'p', templateId: '../other' },
      context,
      deps,
    );
    expect(JSON.parse(unsafeId)).toMatchObject({ success: false });
    expect(calls).toHaveLength(1);
  });

  it('bounds template reads and sanitizes transport errors', async () => {
    const input = { action: 'get', projectId: 'p', templateId: 't' } as const;
    const oversized = await platformFeedbackTemplates(input, context, {
      fetchWithTimeout: async () =>
        new Response('private_key=secret', { headers: { 'content-length': '1048577' } }),
    });
    expect(JSON.parse(oversized)).toMatchObject({ success: false, code: 'RESPONSE_TOO_LARGE' });
    expect(oversized).not.toContain('secret');

    const thrown = await platformFeedbackTemplates(input, context, {
      fetchWithTimeout: async () => {
        throw new Error('authorization=secret');
      },
    });
    expect(JSON.parse(thrown)).toMatchObject({ success: false });
    expect(thrown).not.toContain('secret');
  });
});
