/** Knowledge Base and linked source lifecycle through project-scoped Studio SearchAI routes. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const projectId = z.string().min(1);
const kbId = z.string().min(1);
const indexId = z.string().min(1);
const sourceId = z.string().min(1);
const name = z.string().trim().min(1).max(200);
const source = z
  .object({
    name,
    sourceType: z.enum(['manual', 'web', 'database', 'api', 'sharepoint']),
    sourceConfig: z.record(z.unknown()).optional(),
    extractionConfig: z.record(z.unknown()).optional(),
    enrichmentConfig: z.record(z.unknown()).optional(),
    syncSchedule: z.record(z.unknown()).optional(),
  })
  .strict();

export const platformKnowledgeBasesSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      projectId,
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().nonnegative().optional(),
      search: z.string().max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('create'),
      projectId,
      name,
      description: z.string().max(2000).optional(),
    })
    .strict(),
  z.object({ action: z.literal('get'), projectId, kbId }).strict(),
  z
    .object({
      action: z.literal('update'),
      projectId,
      kbId,
      patch: z
        .object({
          name: name.optional(),
          description: z.string().max(2000).optional(),
          demoMode: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
  z.object({ action: z.literal('delete'), projectId, kbId, confirm: z.boolean() }).strict(),
  z.object({ action: z.literal('health'), projectId, kbId }).strict(),
  z.object({ action: z.literal('activity'), projectId, kbId }).strict(),
  z.object({ action: z.literal('rebuild'), projectId, kbId, confirm: z.boolean() }).strict(),
  z
    .object({
      action: z.literal('list_sources'),
      projectId,
      indexId,
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ action: z.literal('create_source'), projectId, indexId, source }).strict(),
  z
    .object({
      action: z.literal('add_text'),
      projectId,
      indexId,
      sourceName: name,
      title: name,
      text: z
        .string()
        .trim()
        .min(1)
        .max(100_000)
        .describe(
          'UTF-8 policy or FAQ text to index. Check document and KB health before treating it as retrievable.',
        ),
    })
    .strict(),
  z
    .object({
      action: z.literal('list_documents'),
      projectId,
      indexId,
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('delete_source'),
      projectId,
      indexId,
      sourceId,
      confirm: z.boolean(),
    })
    .strict(),
]);

export type PlatformKnowledgeBasesArgs = z.infer<typeof platformKnowledgeBasesSchema>;

async function verifyResourceProject(
  resourceType: 'knowledgeBase' | 'index',
  resourceId: string,
  expectedProjectId: string,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<{ ok: true; body: string } | { ok: false; body: string }> {
  const path =
    resourceType === 'knowledgeBase'
      ? `/api/search-ai/knowledge-bases/${resourceId}`
      : `/api/search-ai/indexes/${resourceId}`;
  const body = await projectSurfaceRequest(
    'platform_knowledge_bases',
    'verify_project',
    ctx,
    { method: 'GET', path },
    dependencies,
  );
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      body: projectSurfaceFailure('Unable to verify Knowledge Base project ownership.'),
    };
  }
  if (parsed.success === false) return { ok: false, body };
  const resource = parsed[resourceType];
  const actualProjectId =
    resource && typeof resource === 'object'
      ? (resource as Record<string, unknown>).projectId
      : undefined;
  if (actualProjectId !== expectedProjectId) {
    return {
      ok: false,
      body: projectSurfaceFailure(`${resourceType} does not belong to the specified project.`, {
        code: 'PROJECT_MISMATCH',
      }),
    };
  }
  return { ok: true, body };
}

export async function platformKnowledgeBases(
  args: PlatformKnowledgeBasesArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformKnowledgeBasesSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid Knowledge Base arguments.', {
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
    return projectSurfaceFailure('At least one field is required for update.');
  const project = validatePathParam(input.projectId, 'projectId');
  if ('kbId' in input) {
    const verified = await verifyResourceProject(
      'knowledgeBase',
      validatePathParam(input.kbId, 'kbId'),
      project,
      ctx,
      dependencies,
    );
    if (!verified.ok || input.action === 'get') return verified.body;
  }
  if ('indexId' in input) {
    const verified = await verifyResourceProject(
      'index',
      validatePathParam(input.indexId, 'indexId'),
      project,
      ctx,
      dependencies,
    );
    if (!verified.ok) return verified.body;
  }
  let path = `/api/search-ai/knowledge-bases`;
  let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
  let body: unknown;
  switch (input.action) {
    case 'list': {
      const query = new URLSearchParams({ projectId: project });
      if (input.limit !== undefined) query.set('limit', String(input.limit));
      if (input.offset !== undefined) query.set('offset', String(input.offset));
      if (input.search !== undefined) query.set('search', input.search);
      path += `?${query}`;
      break;
    }
    case 'create':
      method = 'POST';
      body = {
        projectId: input.projectId,
        name: input.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
      };
      break;
    case 'add_text': {
      path = `/api/search-ai/indexes/${validatePathParam(input.indexId, 'indexId')}/documents?projectId=${encodeURIComponent(project)}`;
      method = 'POST';
      body = {
        data: input.text,
        contentType: 'text/plain',
        fileName: `${input.title.replace(/[^a-zA-Z0-9_-]/g, '_')}.txt`,
        sourceName: input.sourceName,
        metadata: { title: input.title },
      };
      break;
    }
    case 'list_documents': {
      const query = new URLSearchParams();
      if (input.limit !== undefined) query.set('limit', String(input.limit));
      if (input.offset !== undefined) query.set('offset', String(input.offset));
      path = `/api/search-ai/indexes/${validatePathParam(input.indexId, 'indexId')}/documents${query.size ? `?${query}` : ''}`;
      break;
    }
    case 'update':
    case 'delete':
    case 'health':
    case 'activity':
    case 'rebuild': {
      path += `/${validatePathParam(input.kbId, 'kbId')}`;
      if (input.action === 'update') {
        method = 'PATCH';
        body = input.patch;
      }
      if (input.action === 'delete') method = 'DELETE';
      if (input.action === 'health') path += '/health-summary';
      if (input.action === 'activity') path += '/activity';
      if (input.action === 'rebuild') {
        path += '/rebuild';
        method = 'POST';
      }
      break;
    }
    case 'list_sources':
    case 'create_source':
    case 'delete_source': {
      path = `/api/search-ai/indexes/${validatePathParam(input.indexId, 'indexId')}/sources`;
      if (input.action === 'list_sources') {
        const query = new URLSearchParams();
        if (input.limit !== undefined) query.set('limit', String(input.limit));
        if (input.offset !== undefined) query.set('offset', String(input.offset));
        if (query.size) path += `?${query}`;
      } else if (input.action === 'create_source') {
        method = 'POST';
        body = input.source;
      } else {
        path += `/${validatePathParam(input.sourceId, 'sourceId')}`;
        method = 'DELETE';
      }
      break;
    }
  }
  const result = await projectSurfaceRequest(
    'platform_knowledge_bases',
    input.action,
    ctx,
    { method, path, ...(body === undefined ? {} : { body }) },
    dependencies,
  );
  if (input.action === 'add_text') {
    try {
      const parsed = JSON.parse(result) as {
        success?: boolean;
        data?: { documentId?: string; status?: string; message?: string };
      };
      if (
        parsed.success === true &&
        (parsed.data?.status === 'error' || parsed.data?.status === 'failed')
      ) {
        return projectSurfaceFailure(
          'The document exists but processing failed; it is not proven searchable.',
          {
            code: 'DOCUMENT_PROCESSING_FAILED',
            documentId: parsed.data.documentId,
            documentStatus: parsed.data.status,
            upstreamMessage: parsed.data.message,
          },
        );
      }
    } catch {
      return projectSurfaceFailure('Unable to inspect the document ingestion result.');
    }
  }
  return result;
}
