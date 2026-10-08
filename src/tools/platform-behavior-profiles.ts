/** Direct Behaviour Profile authoring through Studio's validated project routes. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const projectId = z.string().min(1);
const profileName = z.string().min(1);
const behavior = z
  .object({
    speaking: z.record(z.unknown()).optional(),
    listening: z.record(z.unknown()).optional(),
    interaction: z.record(z.unknown()).optional(),
  })
  .strict();
const profileInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('raw'), dslContent: z.string().min(1) }).strict(),
  z
    .object({
      mode: z.literal('structured'),
      name: z.string().min(1),
      priority: z.number().int().nonnegative(),
      whenExpression: z.string().min(1),
      conversationBehavior: behavior.optional(),
      baseDslContent: z.string().optional(),
    })
    .strict(),
]);

export const platformBehaviorProfilesSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), projectId }).strict(),
  z.object({ action: z.literal('get'), projectId, profileName }).strict(),
  z.object({ action: z.literal('create'), projectId, profile: profileInput }).strict(),
  z.object({ action: z.literal('update'), projectId, profileName, profile: profileInput }).strict(),
  z.object({ action: z.literal('delete'), projectId, profileName, confirm: z.boolean() }).strict(),
]);
export type PlatformBehaviorProfilesArgs = z.infer<typeof platformBehaviorProfilesSchema>;

export async function platformBehaviorProfiles(
  args: PlatformBehaviorProfilesArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformBehaviorProfilesSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid Behaviour Profile arguments.', {
      issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  const input = parsed.data;
  const sensitive = findSensitiveFieldPath(input);
  if (sensitive)
    return projectSurfaceFailure(
      `Raw credential field "${sensitive}" is not allowed in MCP arguments.`,
    );
  if (input.action === 'delete' && !input.confirm)
    return projectSurfaceFailure('delete requires confirm: true.', { needsConfirmation: true });
  let path = `/api/projects/${validatePathParam(input.projectId, 'projectId')}/behavior-profiles`;
  let method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
  let body: unknown;
  if (input.action === 'create') {
    method = 'POST';
    body = input.profile;
  }
  if (input.action === 'get' || input.action === 'update' || input.action === 'delete') {
    path += `/${validatePathParam(input.profileName, 'profileName')}`;
    if (input.action === 'update') {
      method = 'PATCH';
      body = input.profile;
    }
    if (input.action === 'delete') method = 'DELETE';
  }
  return projectSurfaceRequest(
    'platform_behavior_profiles',
    input.action,
    ctx,
    { method, path, ...(body === undefined ? {} : { body }) },
    dependencies,
  );
}
