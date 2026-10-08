/** Direct project Prompt Library authoring through Studio's permission-gated routes. */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import {
  requestStudioJson,
  StudioResponseBodyTimeoutError,
  StudioResponseTooLargeError,
  type StudioApiDependencies,
} from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath, sanitizeResponse } from '../utils/sanitize.js';

const projectId = z
  .string()
  .min(1)
  .describe('Authorized project ID; prompts and agents must belong to this project.');
const promptId = z
  .string()
  .min(1)
  .describe('Prompt item ID returned by list/create, not the prompt name.');
const versionId = z
  .string()
  .min(1)
  .describe('Version ID returned by list_versions/create_version.');
const storedTemplate = z
  .string()
  .min(1)
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= 32_768,
    'Stored template exceeds 32 KiB UTF-8 bytes.',
  )
  .describe('Persisted Handlebars template, at most 32 KiB UTF-8 bytes.');
const variableNames = z.array(z.string().min(1).max(64)).max(20);
const tags = z.array(z.string().min(1).max(64)).max(20);
const versionDefinition = z
  .object({
    template: storedTemplate,
    variables: variableNames.optional(),
    description: z.string().max(512).optional(),
  })
  .strict();
const promptDefinition = z
  .object({
    name: z.string().min(1).max(128),
    description: z.string().max(512).optional(),
    tags: tags.optional(),
    initialVersion: versionDefinition.optional(),
  })
  .strict();
const promptPatch = promptDefinition.omit({ initialVersion: true }).partial().strict();
const versionPatch = versionDefinition.partial().strict();
const values = z
  .record(z.string().max(4096))
  .describe('Variable values: at most 20 keys and 4096 JavaScript string characters per value.');
const testRequest = z
  .object({
    panes: z
      .array(
        z
          .object({
            promptVersionId: z.string().min(1),
            tenantModelId: z.string().min(1),
            connectionId: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5),
    variables: values.optional(),
    userMessage: z.string().max(32768).optional(),
  })
  .strict();
const experimentRequest = z
  .object({
    tenantModelId: z.string().min(1),
    variants: z
      .array(
        z
          .object({
            variantId: z.string().min(1).max(64).optional(),
            label: z.string().min(1).max(128).optional(),
            template: z.string().min(1).max(32768),
            variables: variableNames.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5),
    variables: values.optional(),
    userMessage: z.string().max(32768).optional(),
    criteria: z.array(z.string().min(1).max(512)).max(8).optional(),
    source: z
      .object({
        promptId: z.string().min(1).optional(),
        promptVersionId: z.string().min(1).optional(),
        name: z.string().min(1).max(128).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const platformPromptLibrarySchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      projectId,
      status: z.enum(['active', 'archived']).optional(),
      search: z.string().trim().max(128).optional(),
      tag: z.string().trim().min(1).max(64).optional(),
      tags: tags.optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .strict(),
  z.object({ action: z.literal('get'), projectId, promptId }).strict(),
  z.object({ action: z.literal('create'), projectId, definition: promptDefinition }).strict(),
  z.object({ action: z.literal('update'), projectId, promptId, patch: promptPatch }).strict(),
  z
    .object({
      action: z.literal('delete'),
      projectId,
      promptId,
      confirm: z.boolean().describe('Must be true. Referenced prompts cannot be deleted.'),
    })
    .strict(),
  z.object({ action: z.literal('list_versions'), projectId, promptId }).strict(),
  z
    .object({
      action: z.literal('create_version'),
      projectId,
      promptId,
      version: versionDefinition,
    })
    .strict(),
  z.object({ action: z.literal('get_version'), projectId, promptId, versionId }).strict(),
  z
    .object({
      action: z.literal('update_version'),
      projectId,
      promptId,
      versionId,
      patch: versionPatch,
    })
    .strict(),
  z.object({ action: z.literal('promote_version'), projectId, promptId, versionId }).strict(),
  z
    .object({
      action: z.literal('archive_version'),
      projectId,
      promptId,
      versionId,
      confirm: z
        .boolean()
        .describe('Must be true. Draft-agent or filler references can block archival.'),
    })
    .strict(),
  z.object({ action: z.literal('references'), projectId, promptId }).strict(),
  z
    .object({
      action: z.literal('test'),
      projectId,
      request: testRequest.describe('Ephemeral model test; may incur provider cost.'),
    })
    .strict(),
  z
    .object({
      action: z.literal('experiment'),
      projectId,
      request: experimentRequest.describe('Ephemeral variant experiment; may incur provider cost.'),
    })
    .strict(),
]);

export type PlatformPromptLibraryArgs = z.infer<typeof platformPromptLibrarySchema>;

function failure(message: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(sanitizeResponse({ success: false, error: message, ...extra }));
}

export async function platformPromptLibrary(
  args: PlatformPromptLibraryArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const unsafePath = findSensitiveFieldPath(args);
  if (unsafePath)
    return failure(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);
  const parsed = platformPromptLibrarySchema.safeParse(args);
  if (!parsed.success)
    return failure('Invalid prompt-library arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });

  const input = parsed.data;
  if (
    (input.action === 'test' || input.action === 'experiment') &&
    input.request.variables &&
    Object.keys(input.request.variables).length > 20
  )
    return failure('At most 20 variable values are allowed.');
  if ((input.action === 'delete' || input.action === 'archive_version') && !input.confirm)
    return failure(`${input.action} requires confirm: true.`, { needsConfirmation: true });
  if (
    (input.action === 'update' || input.action === 'update_version') &&
    Object.keys(input.patch).length === 0
  )
    return failure('At least one field is required for update.');

  try {
    const root = `/api/projects/${validatePathParam(input.projectId, 'projectId')}/prompt-library`;
    let path = root;
    let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
    let body: unknown;

    switch (input.action) {
      case 'list': {
        path += '/prompts';
        const query = new URLSearchParams();
        if (input.status !== undefined) query.set('status', input.status);
        if (input.search !== undefined) query.set('search', input.search);
        if (input.tag !== undefined) query.set('tag', input.tag);
        if (input.tags !== undefined) query.set('tags', input.tags.join(','));
        if (input.limit !== undefined) query.set('limit', String(input.limit));
        if (input.offset !== undefined) query.set('offset', String(input.offset));
        if (query.size) path += `?${query}`;
        break;
      }
      case 'test':
        path += '/test';
        method = 'POST';
        body = input.request;
        break;
      case 'experiment':
        path += '/experiments/run';
        method = 'POST';
        body = input.request;
        break;
      case 'create':
        path += '/prompts';
        method = 'POST';
        body = input.definition;
        break;
      default: {
        path += `/prompts/${validatePathParam(input.promptId, 'promptId')}`;
        switch (input.action) {
          case 'get':
            break;
          case 'update':
            method = 'PATCH';
            body = input.patch;
            break;
          case 'delete':
            method = 'DELETE';
            break;
          case 'references':
            path += '/references';
            break;
          case 'list_versions':
            path += '/versions';
            break;
          case 'create_version':
            path += '/versions';
            method = 'POST';
            body = input.version;
            break;
          default: {
            path += `/versions/${validatePathParam(input.versionId, 'versionId')}`;
            switch (input.action) {
              case 'get_version':
                break;
              case 'update_version':
                method = 'PATCH';
                body = input.patch;
                break;
              case 'promote_version':
                path += '/promote';
                method = 'POST';
                break;
              case 'archive_version':
                path += '/archive';
                method = 'POST';
                break;
            }
          }
        }
      }
    }

    const result = await requestStudioJson(
      ctx,
      {
        method,
        path,
        ...(body === undefined ? {} : { body }),
        timeoutMs: 30_000,
        maxResponseBytes: 1_048_576,
        bodyTimeoutMs: 30_000,
      },
      dependencies,
    );
    if (result.ok) {
      if (input.action === 'test') {
        const response = result.body as {
          data?: {
            panes?: unknown[];
            failedPanes?: Array<{ error?: { code?: string; message?: string } }>;
          };
        } | null;
        const panes = response?.data?.panes;
        const failedPanes = response?.data?.failedPanes;
        if (
          Array.isArray(panes) &&
          panes.length === 0 &&
          Array.isArray(failedPanes) &&
          failedPanes.length > 0
        ) {
          return failure('Every Prompt Library test pane failed.', {
            code: 'PROMPT_LIBRARY_ALL_PANES_FAILED',
            failedPanes,
          });
        }
      }
      return JSON.stringify(result.body, null, 2);
    }
    return failure(`${method} ${path} failed: ${result.status} ${result.statusText}`, {
      status: result.status,
      body: result.body,
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
      ...(result.status === 404
        ? {
            hint: 'The project, prompt, version, or Studio route was not found; check identifiers and the connected platform version.',
          }
        : {}),
    });
  } catch (cause) {
    if (
      cause instanceof StudioResponseTooLargeError ||
      cause instanceof StudioResponseBodyTimeoutError
    )
      return failure(cause.message, { code: cause.code });
    return failure(
      `platform_prompt_library ${input.action} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}
