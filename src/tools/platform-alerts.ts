/** Direct catalog-driven project alert rule operations through Studio. */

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
const alertId = z.string().min(1);
const subject = z.enum(['agent', 'llm', 'tool', 'voice', 'others']);
const emailChannel = z
  .object({
    type: z.literal('email'),
    config: z.object({ recipients: z.array(z.string().email()).min(1).max(20) }).strict(),
  })
  .strict();
const webhookChannel = z
  .object({
    type: z.literal('webhook'),
    config: z
      .object({ url: z.string().url().max(2048), authProfileId: z.string().min(1).optional() })
      .strict(),
  })
  .strict();
const channel = z.discriminatedUnion('type', [emailChannel, webhookChannel]);
const scope = z
  .object({
    source: z.enum(['sdk_channel', 'channel_connection', 'webhook_subscription']),
    sourceId: z.string().min(1).max(128),
    channelType: z.string().min(1).max(64),
    displayName: z.string().min(1).max(255),
    environment: z.enum(['dev', 'staging', 'production']).nullable().optional(),
    deploymentId: z.string().nullable().optional(),
    followEnvironment: z.boolean().optional(),
  })
  .strict();
const ruleFields = z
  .object({
    name: z.string().min(1).max(128),
    metricId: z.string().min(1).max(128),
    subject,
    agentName: z.string().min(1).max(128).optional(),
    modelId: z.string().min(1).max(128).optional(),
    provider: z.string().min(1).max(128).optional(),
    toolName: z.string().min(1).max(128).optional(),
    toolType: z.string().min(1).max(64).optional(),
    channel: z.string().min(1).max(64).optional(),
    channelScopes: z.array(scope).max(20).optional(),
    aggregation: z.enum(['avg', 'sum', 'count', 'min', 'max', 'p95', 'p99']).optional(),
    parameterValues: z.record(z.union([z.string().max(256), z.number().finite()])).optional(),
    windowMinutes: z.number().finite().min(10).optional(),
    evaluationIntervalMinutes: z.number().finite().min(10).optional(),
    cooldownMinutes: z.number().finite().min(10).optional(),
    condition: z.enum(['gt', 'lt', 'gte', 'lte']),
    threshold: z.number().finite().min(0),
    channels: z.array(channel).min(1).max(8),
    enabled: z.boolean().optional(),
  })
  .strict();
const patch = ruleFields.partial().strict();

export const platformAlertsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('metrics'), projectId, subject }).strict(),
  z.object({ action: z.literal('list'), projectId }).strict(),
  z.object({ action: z.literal('create'), projectId, rule: ruleFields }).strict(),
  z.object({ action: z.literal('update'), projectId, alertId, patch }).strict(),
  z.object({ action: z.literal('delete'), projectId, alertId, confirm: z.boolean() }).strict(),
  z.object({ action: z.literal('test'), projectId, alertId }).strict(),
  z.object({ action: z.literal('history'), projectId, alertId }).strict(),
]);

export type PlatformAlertsArgs = z.infer<typeof platformAlertsSchema>;

function failure(message: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(sanitizeResponse({ success: false, error: message, ...extra }));
}

export async function platformAlerts(
  args: PlatformAlertsArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const unsafePath = findSensitiveFieldPath(args);
  if (unsafePath)
    return failure(`Raw credential field "${unsafePath}" is not allowed in MCP arguments.`);
  const parsed = platformAlertsSchema.safeParse(args);
  if (!parsed.success)
    return failure('Invalid alert arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  if (input.action === 'update' && Object.keys(input.patch).length === 0)
    return failure('At least one field is required for update.');
  if (input.action === 'delete' && !input.confirm)
    return failure('delete requires confirm: true.', { needsConfirmation: true });

  try {
    const root = `/api/projects/${validatePathParam(input.projectId, 'projectId')}`;
    let path: string;
    let method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET';
    let body: unknown;
    if (input.action === 'metrics') {
      path = `${root}/alert-metrics?subject=${encodeURIComponent(input.subject)}`;
    } else {
      path = `${root}/alerts`;
      switch (input.action) {
        case 'list':
          break;
        case 'create':
          method = 'POST';
          body = input.rule;
          break;
        default: {
          path += `/${validatePathParam(input.alertId, 'alertId')}`;
          switch (input.action) {
            case 'update':
              method = 'PUT';
              body = input.patch;
              break;
            case 'delete':
              method = 'DELETE';
              break;
            case 'test':
              path += '/test';
              method = 'POST';
              break;
            case 'history':
              path += '/history';
              break;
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
            hint: 'Project, alert rule, or Studio route not found; check identifiers and platform version.',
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
      `platform_alerts ${input.action} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}
