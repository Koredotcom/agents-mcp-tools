/** Bounded, project-scoped analytics reads through Studio's authorized Runtime proxies. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const id = z.string().min(1).max(200);
const period = z.enum(['1d', '7d', '30d', '90d']).optional();
const source = z.enum(['production', 'eval', 'synthetic', 'all']).optional();
// Mirrors Runtime's VALID_PIPELINE_TYPES. Custom pipelines use project output-schema/data-query.
const builtInPipelineType = z.enum([
  'sentiment_analysis',
  'intent_classification',
  'quality_evaluation',
  'hallucination_detection',
  'knowledge_gap',
  'guardrail_analysis',
  'context_preservation',
  'friction_detection',
  'anomaly_detection',
  'drift_detection',
  'llm_evaluate',
]);
const filter = {
  period,
  knownSource: source,
  environment: z.string().max(80).optional(),
  channel: z.string().max(80).optional(),
  agentName: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
};
export const platformAnalyticsSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('report'),
      projectId: id,
      report: z.enum([
        'metrics',
        'events',
        'sessions',
        'session-metrics',
        'cost-breakdown',
        'generations',
        'tables',
      ]),
      ...filter,
    })
    .strict(),
  z
    .object({
      action: z.literal('insights'),
      projectId: id,
      report: z.enum(['timeseries', 'outcomes', 'contained-cost']),
      ...filter,
    })
    .strict(),
  z
    .object({
      action: z.literal('pipeline_report'),
      projectId: id,
      pipelineType: builtInPipelineType,
      report: z.enum(['summary', 'breakdown', 'timeseries', 'conversations']),
      dimension: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
        .max(100)
        .optional(),
      ...filter,
    })
    .strict(),
  z.object({ action: z.literal('evaluated_conversations'), projectId: id, ...filter }).strict(),
]);
export type PlatformAnalyticsArgs = z.infer<typeof platformAnalyticsSchema>;

export async function platformAnalytics(
  args: PlatformAnalyticsArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformAnalyticsSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid analytics request.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  if (input.action === 'insights' && input.knownSource !== undefined)
    return projectSurfaceFailure(
      'Insights timeseries/outcomes/cost do not support knownSource; use a population-aware analytics report instead.',
    );
  if (
    input.action === 'report' &&
    input.knownSource !== undefined &&
    !['sessions', 'session-metrics'].includes(input.report)
  )
    return projectSurfaceFailure(
      'knownSource is supported by report=sessions and session-metrics only.',
    );
  if (
    input.action === 'report' &&
    input.report === 'tables' &&
    (input.period ||
      input.limit !== undefined ||
      input.offset !== undefined ||
      input.environment ||
      input.channel ||
      input.agentName)
  )
    return projectSurfaceFailure('Table discovery does not support report filters.');
  if (
    input.action === 'report' &&
    input.report === 'session-metrics' &&
    (input.environment || input.channel)
  )
    return projectSurfaceFailure('Session metrics do not support environment or channel filters.');
  if (
    input.action === 'report' &&
    input.agentName !== undefined &&
    !['metrics', 'events', 'sessions'].includes(input.report)
  )
    return projectSurfaceFailure('agentName is supported by metrics, events, and sessions only.');
  if (
    input.action === 'report' &&
    (input.limit !== undefined || input.offset !== undefined) &&
    !['events', 'sessions', 'generations'].includes(input.report)
  )
    return projectSurfaceFailure(
      'limit and offset are supported by events, sessions, and generations only.',
    );
  if (
    input.action === 'insights' &&
    (input.limit !== undefined || input.offset !== undefined || input.agentName !== undefined)
  )
    return projectSurfaceFailure('Insights reports do not support limit, offset, or agentName.');
  if (
    input.action === 'evaluated_conversations' &&
    (input.limit !== undefined || input.offset !== undefined || input.agentName !== undefined)
  )
    return projectSurfaceFailure(
      'Evaluated conversation count does not support limit, offset, or agentName.',
    );
  if (input.action === 'pipeline_report' && input.agentName !== undefined)
    return projectSurfaceFailure(
      'Built-in pipeline reports do not support agentName; use a supported breakdown dimension instead.',
    );
  if (
    input.action === 'pipeline_report' &&
    input.dimension !== undefined &&
    input.report !== 'breakdown'
  )
    return projectSurfaceFailure('dimension is supported by pipeline_report=breakdown only.');
  if (
    input.action === 'pipeline_report' &&
    (input.limit !== undefined || input.offset !== undefined) &&
    input.report !== 'conversations'
  )
    return projectSurfaceFailure('Pipeline report pagination is supported by conversations only.');
  const query = new URLSearchParams({ projectId: input.projectId });
  // Validate before URL construction. The proxy enforces analytics:read and project ownership.
  validatePathParam(input.projectId, 'projectId');
  for (const key of [
    'knownSource',
    'environment',
    'channel',
    'agentName',
    'limit',
    'offset',
  ] as const) {
    const value = input[key];
    if (value !== undefined) query.set(key, String(value));
  }
  let path: string;
  if (input.action === 'report') {
    if (input.period) {
      if (input.report === 'events' || input.report === 'cost-breakdown') {
        // These Runtime routes parse from/to but ignore the range shorthand.
        const to = new Date();
        const from = new Date(to.getTime() - Number.parseInt(input.period, 10) * 86_400_000);
        query.set('from', from.toISOString());
        query.set('to', to.toISOString());
      } else query.set('range', input.period);
    }
    query.set('endpoint', input.report);
    path = '/api/runtime/analytics';
  } else if (input.action === 'insights') {
    if (input.period) query.set('days', input.period.slice(0, -1));
    query.set('endpoint', input.report);
    path = '/api/runtime/insights';
  } else {
    if (input.period) query.set('period', input.period);
    query.set('pipelineType', input.action === 'pipeline_report' ? input.pipelineType : 'insights');
    query.set(
      'endpoint',
      input.action === 'pipeline_report' ? input.report : 'evaluated-conversation-count',
    );
    if (input.action === 'pipeline_report' && input.dimension)
      query.set('dimension', input.dimension);
    path = '/api/runtime/pipeline-analytics';
  }
  return projectSurfaceRequest(
    'platform_analytics',
    input.action,
    ctx,
    { method: 'GET', path: `${path}?${query}` },
    dependencies,
  );
}
