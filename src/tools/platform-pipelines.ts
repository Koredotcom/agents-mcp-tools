/** Project-scoped durable pipeline definitions and runs; distinct from agent workflows. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const id = z.string().min(1).max(200);
const definition = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(4000).optional(),
    trigger: z.record(z.unknown()).optional(),
    triggerSelections: z
      .array(z.object({ triggerId: id, schedule: z.string().optional() }).strict())
      .max(20)
      .optional(),
    inputSchema: z.record(z.unknown()).optional(),
    outputSchema: z.record(z.unknown()).optional(),
    configSchema: z.record(z.unknown()).optional(),
    steps: z.array(z.record(z.unknown())).max(100).optional(),
    onStepFailure: z.enum(['stop', 'skip', 'continue']).optional(),
    nodes: z.array(z.record(z.unknown())).max(100).optional(),
    entryNodeId: id.optional(),
    onNodeFailure: z.enum(['stop', 'skip', 'continue']).optional(),
    strategies: z.record(z.unknown()).optional(),
    analytics: z.record(z.unknown()).optional(),
    tags: z.array(z.string().max(80)).max(30).optional(),
    maxConcurrency: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
const patch = definition.partial().strict();
const runFilter = {
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']).optional(),
};
const window = z.enum(['1h', '24h', '7d']);
const kind = z.enum(['builtin', 'custom', 'all']);

export const platformPipelinesSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      projectId: id,
      status: z.enum(['draft', 'active', 'inactive', 'archived']).optional(),
    })
    .strict(),
  z.object({ action: z.literal('get'), projectId: id, pipelineId: id }).strict(),
  z
    .object({ action: z.literal('nodes'), projectId: id, category: z.string().max(80).optional() })
    .strict(),
  z
    .object({
      action: z.literal('triggers'),
      projectId: id,
      category: z.string().max(80).optional(),
    })
    .strict(),
  z.object({ action: z.literal('templates'), projectId: id }).strict(),
  z
    .object({
      action: z.literal('clone_template'),
      projectId: id,
      templateId: id,
      name: z.string().trim().min(1).max(200).optional(),
    })
    .strict(),
  z.object({ action: z.literal('create'), projectId: id, definition }).strict(),
  z.object({ action: z.literal('update'), projectId: id, pipelineId: id, patch }).strict(),
  z.object({ action: z.literal('activate'), projectId: id, pipelineId: id }).strict(),
  z.object({ action: z.literal('deactivate'), projectId: id, pipelineId: id }).strict(),
  z
    .object({
      action: z.literal('test'),
      projectId: id,
      pipelineId: id,
      triggerId: id,
      data: z.record(z.unknown()),
    })
    .strict(),
  z
    .object({ action: z.literal('list_runs'), projectId: id, pipelineId: id, ...runFilter })
    .strict(),
  z.object({ action: z.literal('get_run'), projectId: id, runId: id }).strict(),
  z
    .object({
      action: z.literal('project_runs'),
      projectId: id,
      pipelineId: id.optional(),
      type: kind.optional(),
      ...runFilter,
    })
    .strict(),
  z
    .object({
      action: z.literal('run_health'),
      projectId: id,
      pipelineId: id.optional(),
      type: kind.optional(),
      window: window.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('compare_runs'),
      projectId: id,
      pipelineId: id.optional(),
      window: window.optional(),
      groupBy: z
        .enum(['pipeline', 'pipeline_version', 'pipeline_type', 'config_version', 'template'])
        .optional(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z.object({ action: z.literal('run_detail'), projectId: id, runId: id }).strict(),
  z.object({ action: z.literal('output_schema'), projectId: id, pipelineId: id }).strict(),
  z
    .object({
      action: z.literal('query_output'),
      projectId: id,
      pipelineId: id,
      timeRange: z.object({ from: z.string().datetime(), to: z.string().datetime() }).strict(),
      filters: z
        .array(
          z
            .object({
              column: z.string().min(1).max(128),
              op: z.enum(['=', 'in', 'contains']),
              value: z.unknown(),
            })
            .strict(),
        )
        .max(20)
        .optional(),
      sessionId: id.optional(),
      runId: id.optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({ action: z.literal('cancel_run'), projectId: id, runId: id, confirm: z.boolean() })
    .strict(),
  z
    .object({ action: z.literal('delete'), projectId: id, pipelineId: id, confirm: z.boolean() })
    .strict(),
]);
export type PlatformPipelinesArgs = z.infer<typeof platformPipelinesSchema>;

export async function platformPipelines(
  args: PlatformPipelinesArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformPipelinesSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid durable pipeline arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  const sensitive = findSensitiveFieldPath(input);
  if (sensitive)
    return projectSurfaceFailure(
      `Raw credential field "${sensitive}" is not allowed in MCP arguments.`,
    );
  if ('confirm' in input && !input.confirm)
    return projectSurfaceFailure(`${input.action} requires confirm: true.`, {
      needsConfirmation: true,
    });
  if (input.action === 'update' && Object.keys(input.patch).length === 0)
    return projectSurfaceFailure('At least one update field is required.');
  if (input.action === 'test') {
    let serializedData: string | undefined;
    try {
      serializedData = JSON.stringify(input.data);
    } catch {
      return projectSurfaceFailure('Test input must be JSON serializable.');
    }
    if (serializedData === undefined)
      return projectSurfaceFailure('Test input must be JSON serializable.');
    if (Buffer.byteLength(serializedData, 'utf8') > 256 * 1024)
      return projectSurfaceFailure('Test input exceeds the Studio 256 KB limit.');
  }
  if (
    input.action === 'query_output' &&
    new Date(input.timeRange.from) >= new Date(input.timeRange.to)
  )
    return projectSurfaceFailure('timeRange.from must precede timeRange.to.');

  const project = validatePathParam(input.projectId, 'projectId');
  const query = new URLSearchParams({ projectId: input.projectId });
  if (
    'pipelineId' in input &&
    input.pipelineId &&
    ['get', 'update', 'delete', 'activate', 'deactivate', 'test', 'list_runs'].includes(
      input.action,
    )
  ) {
    const existing = await projectSurfaceRequest(
      'platform_pipelines',
      'verify_project',
      ctx,
      {
        method: 'GET',
        path: `/api/pipelines/${validatePathParam(input.pipelineId, 'pipelineId')}`,
      },
      dependencies,
    );
    let parsedExisting: Record<string, unknown>;
    try {
      parsedExisting = JSON.parse(existing) as Record<string, unknown>;
    } catch {
      return projectSurfaceFailure('Unable to verify pipeline project ownership.');
    }
    if (parsedExisting.success === false) return existing;
    if (parsedExisting.projectId !== input.projectId)
      return projectSurfaceFailure('Pipeline does not belong to the specified project.', {
        code: 'PROJECT_MISMATCH',
      });
    if (input.action === 'get') return existing;
  }
  let path = '/api/pipelines';
  let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
  let body: unknown;
  switch (input.action) {
    case 'list':
      if (input.status) query.set('status', input.status);
      path += `?${query}`;
      break;
    case 'nodes':
    case 'triggers':
      path += `/${input.action}`;
      if (input.category) path += `?category=${encodeURIComponent(input.category)}`;
      break;
    case 'templates':
      path += '/templates';
      break;
    case 'clone_template':
      path += `/templates/${validatePathParam(input.templateId, 'templateId')}/clone`;
      method = 'POST';
      body = { projectId: input.projectId, ...(input.name ? { name: input.name } : {}) };
      break;
    case 'create':
      method = 'POST';
      body = { projectId: input.projectId, ...input.definition };
      break;
    case 'update':
    case 'delete':
    case 'activate':
    case 'deactivate':
    case 'test':
    case 'list_runs': {
      const pipeline = validatePathParam(input.pipelineId, 'pipelineId');
      path =
        input.action === 'activate' || input.action === 'deactivate'
          ? `/api/projects/${project}/pipelines/${pipeline}/${input.action}`
          : `/api/pipelines/${pipeline}`;
      if (input.action === 'update') {
        method = 'PATCH';
        body = input.patch;
      }
      if (input.action === 'delete') method = 'DELETE';
      if (input.action === 'activate' || input.action === 'deactivate') method = 'POST';
      if (input.action === 'test') {
        path += '/test';
        method = 'POST';
        body = { projectId: input.projectId, triggerId: input.triggerId, data: input.data };
      }
      if (input.action === 'list_runs') {
        path += '/runs';
        if (input.limit !== undefined) query.set('limit', String(input.limit));
        if (input.offset !== undefined) query.set('offset', String(input.offset));
        if (input.status) query.set('status', input.status);
        path += `?${query}`;
      }
      break;
    }
    case 'get_run':
    case 'cancel_run':
      path = `/api/pipelines/runs/${validatePathParam(input.runId, 'runId')}`;
      if (input.action === 'cancel_run') {
        path += '/cancel';
        method = 'POST';
      }
      path += `?${query}`;
      break;
    case 'project_runs':
    case 'run_health':
    case 'compare_runs':
    case 'run_detail':
    case 'output_schema':
    case 'query_output': {
      path = `/api/runtime/projects/${project}/pipeline-observability`;
      if (
        input.action === 'project_runs' ||
        input.action === 'run_health' ||
        input.action === 'compare_runs'
      ) {
        path += `/runs${input.action === 'run_health' ? '/health' : input.action === 'compare_runs' ? '/compare' : ''}`;
        if (input.pipelineId) query.set('pipelineId', input.pipelineId);
        if ('type' in input && input.type) query.set('type', input.type);
        if ('status' in input && input.status) query.set('status', input.status);
        if ('window' in input && input.window) query.set('window', input.window);
        if ('groupBy' in input && input.groupBy) query.set('groupBy', input.groupBy);
        if ('limit' in input && input.limit !== undefined) query.set('limit', String(input.limit));
        if ('offset' in input && input.offset !== undefined)
          query.set('offset', String(input.offset));
        query.delete('projectId');
        if (query.size) path += `?${query}`;
      } else if (input.action === 'run_detail') {
        path += `/runs/${validatePathParam(input.runId, 'runId')}`;
      } else if (input.action === 'output_schema') {
        path += `/pipelines/${validatePathParam(input.pipelineId, 'pipelineId')}/output-schema`;
      } else {
        path += '/data/query';
        method = 'POST';
        body = {
          pipelineId: input.pipelineId,
          timeRange: input.timeRange,
          filters: input.filters ?? [],
          limit: input.limit ?? 50,
          offset: input.offset ?? 0,
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          ...(input.runId ? { runId: input.runId } : {}),
        };
      }
      break;
    }
  }
  return projectSurfaceRequest(
    'platform_pipelines',
    input.action,
    ctx,
    { method, path, ...(body === undefined ? {} : { body }) },
    dependencies,
  );
}
