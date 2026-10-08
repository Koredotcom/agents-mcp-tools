/** Project omnichannel policy and signed-webhook mobile integration authoring. */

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
const integrationKey = z.string().min(1).max(96);
const settingsPatch = z
  .object({
    recall: z
      .object({
        enabled: z.boolean().optional(),
        maxMessages: z.number().int().min(1).max(100).optional(),
        maxAgeDays: z.number().int().min(1).max(365).optional(),
        defaultAllowedChannels: z.array(z.string().min(1)).max(20).optional(),
      })
      .strict()
      .optional(),
    identity: z
      .object({
        requireVerification: z.boolean().optional(),
        minTier: z.number().int().min(0).max(2).optional(),
      })
      .strict()
      .optional(),
    consent: z
      .object({
        requireExplicitConsent: z.boolean().optional(),
        defaultCapabilities: z.array(z.string().min(1)).max(20).optional(),
      })
      .strict()
      .optional(),
    liveSync: z
      .object({
        enabled: z.boolean().optional(),
        joinMode: z.enum(['prompt', 'auto']).optional(),
        transcriptMode: z.enum(['final_only', 'interim']).optional(),
      })
      .strict()
      .optional(),
    retention: z
      .object({
        maxRetentionDays: z.number().int().min(1).max(3650).optional(),
        enableAutoPurge: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const mobileConfig = z
  .object({
    displayName: z.string().min(1).max(160),
    mode: z.literal('signed_webhook'),
    endpointUrl: z.string().url().max(2048),
    authProfileId: z.string().min(1).max(128).nullable().optional(),
    capabilities: z
      .array(z.enum(['delivery_status', 'deep_link', 'inbound_events', 'media', 'templates']))
      .max(16)
      .optional(),
    expectedConfigVersion: z.number().int().positive().optional(),
  })
  .strict();

export const platformOmnichannelSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('get_settings'), projectId }).strict(),
  z.object({ action: z.literal('update_settings'), projectId, patch: settingsPatch }).strict(),
  z.object({ action: z.literal('audit'), projectId }).strict(),
  z.object({ action: z.literal('list_mobile'), projectId }).strict(),
  z.object({ action: z.literal('get_mobile'), projectId, integrationKey }).strict(),
  z
    .object({ action: z.literal('put_mobile'), projectId, integrationKey, config: mobileConfig })
    .strict(),
  z
    .object({
      action: z.literal('delete_mobile'),
      projectId,
      integrationKey,
      expectedConfigVersion: z.number().int().positive().optional(),
      confirm: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal('health_mobile'), projectId, integrationKey }).strict(),
  z.object({ action: z.literal('test_mobile'), projectId, integrationKey }).strict(),
  z
    .object({
      action: z.literal('rotate_mobile'),
      projectId,
      integrationKey,
      authProfileId: z.string().min(1).max(128),
      expectedConfigVersion: z.number().int().positive().optional(),
      confirm: z.boolean(),
    })
    .strict(),
]);

export type PlatformOmnichannelArgs = z.infer<typeof platformOmnichannelSchema>;

function failure(message: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(sanitizeResponse({ success: false, error: message, ...extra }));
}

export async function platformOmnichannel(
  args: PlatformOmnichannelArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const unsafePath = findSensitiveFieldPath(args);
  if (unsafePath)
    return failure(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);
  const parsed = platformOmnichannelSchema.safeParse(args);
  if (!parsed.success)
    return failure('Invalid omnichannel arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  if (input.action === 'update_settings' && Object.keys(input.patch).length === 0)
    return failure('At least one settings group is required for update.');
  if ((input.action === 'delete_mobile' || input.action === 'rotate_mobile') && !input.confirm)
    return failure(`${input.action} requires confirm: true.`, { needsConfirmation: true });

  try {
    const root = `/api/projects/${validatePathParam(input.projectId, 'projectId')}/omnichannel`;
    let path = root;
    let method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET';
    let body: unknown;
    switch (input.action) {
      case 'get_settings':
        break;
      case 'update_settings':
        method = 'PATCH';
        body = input.patch;
        break;
      case 'audit':
        path += '/audit';
        break;
      case 'list_mobile':
        path += '/mobile-integrations';
        break;
      default: {
        path += `/mobile-integrations/${validatePathParam(input.integrationKey, 'integrationKey')}`;
        switch (input.action) {
          case 'get_mobile':
            break;
          case 'put_mobile':
            method = 'PUT';
            body = input.config;
            break;
          case 'delete_mobile':
            method = 'DELETE';
            body =
              input.expectedConfigVersion === undefined
                ? {}
                : { expectedConfigVersion: input.expectedConfigVersion };
            break;
          case 'health_mobile':
            path += '/health';
            break;
          case 'test_mobile':
            path += '/test';
            method = 'POST';
            body = {};
            break;
          case 'rotate_mobile':
            path += '/rotate';
            method = 'POST';
            body = {
              authProfileId: input.authProfileId,
              ...(input.expectedConfigVersion === undefined
                ? {}
                : { expectedConfigVersion: input.expectedConfigVersion }),
            };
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
            hint: 'Project, integration, or Studio route not found; check identifiers and feature gate.',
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
      `platform_omnichannel ${input.action} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}
