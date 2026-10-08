/** Knowledge Base SearchAI ingestion pipelines, separate from durable analytics pipelines. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const LONG_RUNNING_PIPELINE_REQUEST_TIMEOUT_MS = 135_000;
const id = z.string().min(1).max(200);
const flow = z.record(z.unknown());
const patch = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(4000).optional(),
    flows: z.array(flow).min(1).max(50).optional(),
  })
  .strict();
export const platformIngestionPipelinesSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      projectId: id,
      kbId: id,
      activeOnly: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('create'),
      projectId: id,
      kbId: id,
      name: z.string().trim().min(1).max(200),
      description: z.string().max(4000).optional(),
    })
    .strict(),
  z
    .object({ action: z.literal('update'), projectId: id, kbId: id, pipelineId: id, patch })
    .strict(),
  z
    .object({
      action: z.literal('validate'),
      projectId: id,
      kbId: id,
      definition: z.record(z.unknown()),
    })
    .strict(),
  z
    .object({
      action: z.literal('test_selection'),
      projectId: id,
      kbId: id,
      pipelineId: id,
      document: z
        .object({
          name: z.string().max(255).optional(),
          extension: z.string().max(40).optional(),
          mimeType: z.string().max(100).optional(),
          size: z.number().int().nonnegative().optional(),
          language: z.string().max(40).optional(),
        })
        .strict(),
      source: z.record(z.unknown()).optional(),
    })
    .strict(),
  z
    .object({ action: z.literal('fallback_status'), projectId: id, kbId: id, pipelineId: id })
    .strict(),
  z
    .object({
      action: z.literal('publish'),
      projectId: id,
      kbId: id,
      pipelineId: id,
      confirm: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('reindex'),
      projectId: id,
      kbId: id,
      pipelineId: id,
      confirm: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('delete'),
      projectId: id,
      kbId: id,
      pipelineId: id,
      confirm: z.boolean(),
    })
    .strict(),
]);
export type PlatformIngestionPipelinesArgs = z.infer<typeof platformIngestionPipelinesSchema>;

export async function platformIngestionPipelines(
  args: PlatformIngestionPipelinesArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformIngestionPipelinesSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid ingestion pipeline arguments.', {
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

  const root = `/api/arch-mcp/search-ai/projects/${validatePathParam(input.projectId, 'projectId')}/knowledge-bases/${validatePathParam(input.kbId, 'kbId')}/pipelines`;
  const pipeline =
    'pipelineId' in input ? `/${validatePathParam(input.pipelineId, 'pipelineId')}` : '';
  let path = `${root}${pipeline}`;
  let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
  let body: unknown;
  switch (input.action) {
    case 'list':
      if (input.activeOnly) path += '?active=true';
      break;
    case 'create':
      method = 'POST';
      body = { name: input.name, description: input.description };
      break;
    case 'update':
      method = 'PATCH';
      body = input.patch;
      break;
    case 'validate':
      path += '/validate';
      method = 'POST';
      body = input.definition;
      break;
    case 'test_selection':
      path += '/test-selection';
      method = 'POST';
      body = { document: input.document, source: input.source };
      break;
    case 'fallback_status':
      path += '/fallback-status';
      break;
    case 'publish':
      path += '/publish';
      method = 'POST';
      body = {};
      break;
    case 'reindex':
      path += '/reindex';
      method = 'POST';
      body = {};
      break;
    case 'delete':
      method = 'DELETE';
      break;
  }
  return projectSurfaceRequest(
    'platform_ingestion_pipelines',
    input.action,
    ctx,
    {
      method,
      path,
      ...(body === undefined ? {} : { body }),
      ...(input.action === 'reindex' || input.action === 'publish'
        ? { timeoutMs: LONG_RUNNING_PIPELINE_REQUEST_TIMEOUT_MS }
        : {}),
    },
    dependencies,
  );
}
