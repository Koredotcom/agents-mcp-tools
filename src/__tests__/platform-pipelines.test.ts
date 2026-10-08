import { describe, expect, it } from 'vitest';
import { platformPipelines } from '../tools/platform-pipelines.js';

const ctx = {
  httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
} as never;

describe('platform_pipelines', () => {
  it('routes authoring and run actions to the project-scoped Studio contracts', async () => {
    const cases: Array<[unknown, string, string, unknown?]> = [
      [{ action: 'list', projectId: 'p' }, 'GET', '/api/pipelines?projectId=p'],
      [
        { action: 'nodes', projectId: 'p', category: 'analytics' },
        'GET',
        '/api/pipelines/nodes?category=analytics',
      ],
      [
        { action: 'create', projectId: 'p', definition: { name: 'Quality', steps: [] } },
        'POST',
        '/api/pipelines',
        { projectId: 'p', name: 'Quality', steps: [] },
      ],
      [
        { action: 'clone_template', projectId: 'p', templateId: 'quality', name: 'Quality copy' },
        'POST',
        '/api/pipelines/templates/quality/clone',
        { projectId: 'p', name: 'Quality copy' },
      ],
      [
        { action: 'update', projectId: 'p', pipelineId: 'flow', patch: { description: 'V2' } },
        'PATCH',
        '/api/pipelines/flow',
        { description: 'V2' },
      ],
      [
        { action: 'activate', projectId: 'p', pipelineId: 'flow' },
        'POST',
        '/api/projects/p/pipelines/flow/activate',
      ],
      [
        {
          action: 'test',
          projectId: 'p',
          pipelineId: 'flow',
          triggerId: 'manual',
          data: { sample: true },
        },
        'POST',
        '/api/pipelines/flow/test',
        { projectId: 'p', triggerId: 'manual', data: { sample: true } },
      ],
      [
        { action: 'list_runs', projectId: 'p', pipelineId: 'flow', limit: 5 },
        'GET',
        '/api/pipelines/flow/runs?projectId=p&limit=5',
      ],
      [
        { action: 'get_run', projectId: 'p', runId: 'run' },
        'GET',
        '/api/pipelines/runs/run?projectId=p',
      ],
      [
        { action: 'project_runs', projectId: 'p', type: 'custom', limit: 10 },
        'GET',
        '/api/runtime/projects/p/pipeline-observability/runs?type=custom&limit=10',
      ],
      [
        { action: 'run_health', projectId: 'p', window: '24h' },
        'GET',
        '/api/runtime/projects/p/pipeline-observability/runs/health?window=24h',
      ],
      [
        { action: 'compare_runs', projectId: 'p', groupBy: 'pipeline_version' },
        'GET',
        '/api/runtime/projects/p/pipeline-observability/runs/compare?groupBy=pipeline_version',
      ],
      [
        { action: 'run_detail', projectId: 'p', runId: 'run' },
        'GET',
        '/api/runtime/projects/p/pipeline-observability/runs/run',
      ],
      [
        { action: 'output_schema', projectId: 'p', pipelineId: 'flow' },
        'GET',
        '/api/runtime/projects/p/pipeline-observability/pipelines/flow/output-schema',
      ],
      [
        {
          action: 'query_output',
          projectId: 'p',
          pipelineId: 'flow',
          timeRange: { from: '2026-09-01T00:00:00.000Z', to: '2026-09-02T00:00:00.000Z' },
          limit: 5,
        },
        'POST',
        '/api/runtime/projects/p/pipeline-observability/data/query',
        {
          pipelineId: 'flow',
          timeRange: { from: '2026-09-01T00:00:00.000Z', to: '2026-09-02T00:00:00.000Z' },
          filters: [],
          limit: 5,
          offset: 0,
        },
      ],
      [
        { action: 'cancel_run', projectId: 'p', runId: 'run', confirm: true },
        'POST',
        '/api/pipelines/runs/run/cancel?projectId=p',
      ],
    ];
    for (const [args, method, path, body] of cases) {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const output = await platformPipelines(args as never, ctx, {
        fetchWithTimeout: async (url, init) => {
          calls.push({ url, method: init?.method, body: init?.body as string | undefined });
          if (url.endsWith('/api/pipelines/flow'))
            return Response.json({ _id: 'flow', projectId: 'p', status: 'draft' });
          return Response.json({ success: true, runId: 'run' });
        },
      });
      expect(JSON.parse(output)).toBeTruthy();
      expect(calls.at(-1)).toMatchObject({ url: `http://localhost:5173${path}`, method });
      expect(calls.at(-1)?.body ? JSON.parse(calls.at(-1)!.body!) : undefined).toEqual(body);
      expect(calls.every((call) => !call.url.includes('/import'))).toBe(true);
    }
  });

  it('rejects cross-project or unconfirmed mutation before writing', async () => {
    let writes = 0;
    const deps = {
      fetchWithTimeout: async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'GET') writes++;
        return Response.json({ _id: 'flow', projectId: 'other' });
      },
    };
    expect(
      JSON.parse(
        await platformPipelines(
          { action: 'update', projectId: 'p', pipelineId: 'flow', patch: { description: 'V2' } },
          ctx,
          deps,
        ),
      ),
    ).toMatchObject({ success: false, code: 'PROJECT_MISMATCH' });
    expect(
      JSON.parse(
        await platformPipelines(
          { action: 'delete', projectId: 'p', pipelineId: 'flow', confirm: false },
          ctx,
          deps,
        ),
      ),
    ).toMatchObject({ success: false, needsConfirmation: true });
    expect(writes).toBe(0);
  });
});
