/** Entitlement-gated synthetic Insights data, with explicit dry-run → save control. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const projectId = z.string().min(1);
const config = z
  .object({
    days: z.number().int().min(1).max(30),
    sessionsPerDay: z.number().int().min(1).max(200),
    positivity: z.number().min(0).max(1),
    intents: z.array(z.string().trim().min(1).max(64)).max(20),
    channels: z.array(z.string().trim().min(1).max(64)).max(10),
    agentNames: z.array(z.string().trim().min(1).max(64)).max(10),
  })
  .strict();
export const platformInsightsGeneratorSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('info'), projectId }).strict(),
  z.object({ action: z.literal('dry_run'), projectId, config }).strict(),
  z
    .object({
      action: z.literal('save'),
      projectId,
      config,
      token: z.string().min(1),
      expectedConfigDigest: z.string().min(1),
      confirm: z.boolean(),
    })
    .strict(),
]);
export type PlatformInsightsGeneratorArgs = z.infer<typeof platformInsightsGeneratorSchema>;

function digest(value: z.infer<typeof config>): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        days: value.days,
        sessionsPerDay: value.sessionsPerDay,
        positivity: value.positivity,
        intents: value.intents,
        channels: value.channels,
        agentNames: value.agentNames,
      }),
    )
    .digest('hex');
}

export async function platformInsightsGenerator(
  args: PlatformInsightsGeneratorArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformInsightsGeneratorSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid Insights Generator arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  if ('config' in input) {
    if (input.config.days * input.config.sessionsPerDay > 999)
      return projectSurfaceFailure('days × sessionsPerDay must not exceed 999.');
    const sensitive = findSensitiveFieldPath(input.config);
    if (sensitive)
      return projectSurfaceFailure(
        `Raw credential field "${sensitive}" is not allowed in MCP arguments.`,
      );
  }
  if (input.action === 'save') {
    if (!input.confirm)
      return projectSurfaceFailure('save requires confirm: true.', { needsConfirmation: true });
    if (!/^\d{1,16}\.\d{1,16}$/.test(input.token))
      return projectSurfaceFailure('Invalid preview token. Run dry_run again.');
    if (!/^[a-f0-9]{64}$/.test(input.expectedConfigDigest))
      return projectSurfaceFailure('Invalid config digest. Run dry_run again.');
    if (digest(input.config) !== input.expectedConfigDigest)
      return projectSurfaceFailure(
        'Config differs from the acknowledged dry-run config. Run dry_run again.',
      );
  }
  const project = validatePathParam(input.projectId, 'projectId');
  const query = `?projectId=${encodeURIComponent(project)}`;
  if (input.action === 'info')
    return projectSurfaceRequest(
      'platform_insights_generator',
      input.action,
      ctx,
      { method: 'GET', path: `/api/runtime/insights-generator/info${query}` },
      dependencies,
    );
  const raw = await projectSurfaceRequest(
    'platform_insights_generator',
    input.action,
    ctx,
    {
      method: 'POST',
      path: `/api/runtime/insights-generator/generate${query}`,
      body: {
        mode: input.action,
        config: input.config,
        ...(input.action === 'save' ? { token: input.token } : {}),
      },
      timeoutMs: 180_000,
    },
    dependencies,
  );
  if (input.action !== 'dry_run') return raw;
  try {
    const response = JSON.parse(raw) as Record<string, unknown>;
    if (
      response.success === true &&
      response.data &&
      typeof response.data === 'object' &&
      'token' in response.data
    ) {
      response.configDigest = digest(input.config);
      response.nextAction =
        'Use the returned data.token and configDigest with the exact same config for a confirmed save on this isolated project.';
    }
    return JSON.stringify(response, null, 2);
  } catch {
    return raw;
  }
}
