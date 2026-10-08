import { describe, expect, it } from 'vitest';
import { platformIngestionPipelines } from '../tools/platform-ingestion-pipelines.js';

const ctx = {
  httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
} as never;
const root = '/api/arch-mcp/search-ai/projects/p/knowledge-bases/kb/pipelines';

describe('platform_ingestion_pipelines', () => {
  it('maps the complete custom flow lifecycle without project import', async () => {
    const cases: Array<[unknown, string, string, unknown?]> = [
      [{ action: 'list', projectId: 'p', kbId: 'kb' }, 'GET', root],
      [
        { action: 'create', projectId: 'p', kbId: 'kb', name: 'Receipts' },
        'POST',
        root,
        { name: 'Receipts' },
      ],
      [
        {
          action: 'update',
          projectId: 'p',
          kbId: 'kb',
          pipelineId: 'flow',
          patch: { description: 'V2' },
        },
        'PATCH',
        `${root}/flow`,
        { description: 'V2' },
      ],
      [
        { action: 'validate', projectId: 'p', kbId: 'kb', definition: { flows: [{}] } },
        'POST',
        `${root}/validate`,
        { flows: [{}] },
      ],
      [
        {
          action: 'test_selection',
          projectId: 'p',
          kbId: 'kb',
          pipelineId: 'flow',
          document: { extension: 'pdf' },
        },
        'POST',
        `${root}/flow/test-selection`,
        { document: { extension: 'pdf' } },
      ],
      [
        { action: 'fallback_status', projectId: 'p', kbId: 'kb', pipelineId: 'flow' },
        'GET',
        `${root}/flow/fallback-status`,
      ],
      [
        { action: 'publish', projectId: 'p', kbId: 'kb', pipelineId: 'flow', confirm: true },
        'POST',
        `${root}/flow/publish`,
        {},
      ],
      [
        { action: 'reindex', projectId: 'p', kbId: 'kb', pipelineId: 'flow', confirm: true },
        'POST',
        `${root}/flow/reindex`,
        {},
      ],
      [
        { action: 'delete', projectId: 'p', kbId: 'kb', pipelineId: 'flow', confirm: true },
        'DELETE',
        `${root}/flow`,
      ],
    ];
    for (const [args, method, path, body] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string; timeoutMs?: number }> = [];
      const result = await platformIngestionPipelines(args as never, ctx, {
        fetchWithTimeout: async (url, init, timeoutMs) => {
          calls.push({
            url,
            method: init?.method,
            body: init?.body as string | undefined,
            timeoutMs,
          });
          return Response.json({ success: true });
        },
      });
      expect(JSON.parse(result)).toMatchObject({ success: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls[0]?.body ? JSON.parse(calls[0].body) : undefined).toEqual(body);
      expect(calls[0]?.timeoutMs).toBe(
        ['publish', 'reindex'].includes((args as { action: string }).action) ? 135_000 : 30_000,
      );
      expect(calls[0]?.url).not.toContain('/import');
    }
  });

  it('requires confirmation and rejects raw credential fields before I/O', async () => {
    let calls = 0;
    const deps = {
      fetchWithTimeout: async () => {
        calls++;
        return Response.json({});
      },
    };
    expect(
      JSON.parse(
        await platformIngestionPipelines(
          { action: 'reindex', projectId: 'p', kbId: 'kb', pipelineId: 'flow', confirm: false },
          ctx,
          deps,
        ),
      ),
    ).toMatchObject({ success: false, needsConfirmation: true });
    expect(
      JSON.parse(
        await platformIngestionPipelines(
          { action: 'validate', projectId: 'p', kbId: 'kb', definition: { apiKey: 'raw' } },
          ctx,
          deps,
        ),
      ),
    ).toMatchObject({ success: false });
    expect(calls).toBe(0);
  });
});
