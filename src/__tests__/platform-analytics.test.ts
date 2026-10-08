import { describe, expect, it, vi } from 'vitest';
import { platformAnalytics } from '../tools/platform-analytics.js';

const ctx = {
  httpClient: { getBaseUrl: () => 'http://localhost:3112', getAuthToken: () => 'test-token' },
} as never;

describe('platform_analytics', () => {
  it('reads only allowlisted Studio analytics routes with bounded population filters', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
    try {
      const cases: Array<[unknown, string]> = [
        [
          {
            action: 'report',
            projectId: 'p',
            report: 'sessions',
            knownSource: 'production',
            period: '7d',
            limit: 10,
          },
          '/api/runtime/analytics?projectId=p&knownSource=production&limit=10&range=7d&endpoint=sessions',
        ],
        [
          {
            action: 'report',
            projectId: 'p',
            report: 'session-metrics',
            knownSource: 'eval',
            period: '7d',
          },
          '/api/runtime/analytics?projectId=p&knownSource=eval&range=7d&endpoint=session-metrics',
        ],
        [
          { action: 'report', projectId: 'p', report: 'events', period: '7d', agentName: 'Care' },
          '/api/runtime/analytics?projectId=p&agentName=Care&from=2026-09-17T00%3A00%3A00.000Z&to=2026-09-24T00%3A00%3A00.000Z&endpoint=events',
        ],
        [
          { action: 'report', projectId: 'p', report: 'cost-breakdown', period: '1d' },
          '/api/runtime/analytics?projectId=p&from=2026-09-23T00%3A00%3A00.000Z&to=2026-09-24T00%3A00%3A00.000Z&endpoint=cost-breakdown',
        ],
        [
          { action: 'insights', projectId: 'p', report: 'timeseries', period: '7d' },
          '/api/runtime/insights?projectId=p&days=7&endpoint=timeseries',
        ],
        [
          {
            action: 'pipeline_report',
            projectId: 'p',
            pipelineType: 'quality_evaluation',
            report: 'breakdown',
            dimension: 'agent_name',
            knownSource: 'eval',
          },
          '/api/runtime/pipeline-analytics?projectId=p&knownSource=eval&pipelineType=quality_evaluation&endpoint=breakdown&dimension=agent_name',
        ],
        [
          { action: 'evaluated_conversations', projectId: 'p', period: '30d' },
          '/api/runtime/pipeline-analytics?projectId=p&period=30d&pipelineType=insights&endpoint=evaluated-conversation-count',
        ],
      ];
      for (const [args, path] of cases) {
        const calls: string[] = [];
        const output = await platformAnalytics(args as never, ctx, {
          fetchWithTimeout: async (url) => {
            calls.push(url);
            return Response.json({ success: true, data: [] });
          },
        });
        expect(JSON.parse(output)).toMatchObject({ success: true });
        expect(calls).toEqual([`http://localhost:5173${path}`]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects arbitrary endpoints and unbounded reads without I/O', async () => {
    let calls = 0;
    const deps = {
      fetchWithTimeout: async () => {
        calls++;
        return Response.json({});
      },
    };
    for (const args of [
      { action: 'report', projectId: 'p', report: 'sql-query' },
      { action: 'report', projectId: 'p', report: 'events', limit: 1000 },
      { action: 'pipeline_report', projectId: 'p', pipelineType: '../admin', report: 'summary' },
      { action: 'insights', projectId: 'p', report: 'timeseries', knownSource: 'production' },
      { action: 'report', projectId: 'p', report: 'metrics', knownSource: 'production' },
      { action: 'report', projectId: 'p', report: 'metrics', limit: 10 },
      { action: 'report', projectId: 'p', report: 'session-metrics', environment: 'production' },
      { action: 'report', projectId: 'p', report: 'cost-breakdown', agentName: 'Care' },
      {
        action: 'pipeline_report',
        projectId: 'p',
        pipelineType: 'quality_evaluation',
        report: 'summary',
        limit: 10,
      },
      {
        action: 'pipeline_report',
        projectId: 'p',
        pipelineType: 'quality_evaluation',
        report: 'summary',
        dimension: 'agent_name',
      },
    ])
      expect(JSON.parse(await platformAnalytics(args as never, ctx, deps))).toMatchObject({
        success: false,
      });
    expect(calls).toBe(0);
  });
});
