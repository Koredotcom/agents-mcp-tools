/** Direct project External Agent Registry operations through Studio. */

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

const projectId = z.string().min(1);
const agentId = z
  .string()
  .min(1)
  .describe('External agent config ID returned by create/list, not the handoff name.');
const name = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/);
const baseDefinition = z.object({
  name,
  displayName: z.string().max(256).nullable().optional(),
  endpoint: z.string().url(),
  protocol: z.enum(['a2a', 'rest']),
});
const noAuth = baseDefinition.extend({ authType: z.literal('none') }).strict();
const profileAuth = baseDefinition
  .extend({
    authType: z.enum(['bearer', 'api_key', 'headers']),
    authProfileId: z
      .string()
      .min(1)
      .describe('Existing accessible AuthProfile ID; inline credentials are not accepted.'),
  })
  .strict();
const definition = z.union([noAuth, profileAuth]);
const patch = z
  .object({
    displayName: z.string().max(256).nullable().optional(),
    endpoint: z.string().url().optional(),
    protocol: z.enum(['a2a', 'rest']).optional(),
    authType: z.enum(['none', 'bearer', 'api_key', 'headers']).optional(),
    authProfileId: z.string().min(1).nullable().optional(),
  })
  .strict();

export const platformExternalAgentsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), projectId }).strict(),
  z.object({ action: z.literal('get'), projectId, agentId }).strict(),
  z.object({ action: z.literal('create'), projectId, definition }).strict(),
  z.object({ action: z.literal('update'), projectId, agentId, patch }).strict(),
  z.object({ action: z.literal('delete'), projectId, agentId, confirm: z.boolean() }).strict(),
  z.object({ action: z.literal('test_connection'), projectId, agentId }).strict(),
]);

export type PlatformExternalAgentsArgs = z.infer<typeof platformExternalAgentsSchema>;

function failure(message: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(sanitizeResponse({ success: false, error: message, ...extra }));
}

export async function platformExternalAgents(
  args: PlatformExternalAgentsArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const unsafePath = findSensitiveFieldPath(args);
  if (unsafePath)
    return failure(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);
  const parsed = platformExternalAgentsSchema.safeParse(args);
  if (!parsed.success)
    return failure('Invalid external-agent arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  if (input.action === 'update' && Object.keys(input.patch).length === 0)
    return failure('At least one field is required for update.');
  if (input.action === 'delete' && !input.confirm)
    return failure('delete requires confirm: true.', { needsConfirmation: true });

  try {
    const root = `/api/projects/${validatePathParam(input.projectId, 'projectId')}/external-agents`;
    let path = root;
    let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
    let body: unknown;
    switch (input.action) {
      case 'list':
        break;
      case 'create':
        method = 'POST';
        body = input.definition;
        break;
      default: {
        path += `/${validatePathParam(input.agentId, 'agentId')}`;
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
          case 'test_connection':
            path += '/test-connection';
            method = 'POST';
            break;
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
    if (result.ok)
      return JSON.stringify(
        sanitizeResponse(result.body ?? { success: true, data: null }),
        null,
        2,
      );
    return failure(`${method} ${path} failed: ${result.status} ${result.statusText}`, {
      status: result.status,
      body: result.body,
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
      ...(result.status === 404
        ? {
            hint: 'Project, external agent, or Studio route not found; check identifiers and platform version.',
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
      `platform_external_agents ${input.action} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}
