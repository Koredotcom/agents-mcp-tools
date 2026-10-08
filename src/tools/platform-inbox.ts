/** Project Inbox human tasks; each action preserves Runtime task state and caller visibility. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { findSensitiveFieldPath } from '../utils/sanitize.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

const projectId = z.string().min(1);
const taskId = z.string().min(1);
export const platformInboxSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      projectId,
      status: z
        .enum(['pending', 'assigned', 'in_progress', 'completed', 'expired', 'cancelled'])
        .optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ action: z.literal('get'), projectId, taskId }).strict(),
  z.object({ action: z.literal('responses'), projectId, taskId }).strict(),
  z
    .object({
      action: z.literal('assign'),
      projectId,
      taskId,
      assignedTo: z.string().min(1).optional(),
      assignedToTeam: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ action: z.literal('claim'), projectId, taskId }).strict(),
  z
    .object({
      action: z.literal('resolve'),
      projectId,
      taskId,
      decision: z.string().min(1),
      fields: z.record(z.unknown()).optional(),
      notes: z.string().max(5000).optional(),
      confirm: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal('notify_again'), projectId, taskId, confirm: z.boolean() }).strict(),
]);
export type PlatformInboxArgs = z.infer<typeof platformInboxSchema>;

export async function platformInbox(
  args: PlatformInboxArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformInboxSchema.safeParse(args);
  if (!parsed.success)
    return projectSurfaceFailure('Invalid Inbox arguments.', {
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
  if (input.action === 'assign' && !input.assignedTo && !input.assignedToTeam)
    return projectSurfaceFailure('assignedTo or assignedToTeam is required.');
  let path = `/api/projects/${validatePathParam(input.projectId, 'projectId')}/human-tasks`;
  let method: 'GET' | 'POST' = 'GET';
  let body: unknown;
  if (input.action === 'list') {
    const query = new URLSearchParams();
    if (input.status) query.set('status', input.status);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.offset !== undefined) query.set('offset', String(input.offset));
    if (query.size) path += `?${query}`;
  } else {
    path += `/${validatePathParam(input.taskId, 'taskId')}`;
    if (input.action === 'responses') path += '/responses';
    if (input.action === 'assign') {
      path += '/assign';
      method = 'POST';
      body = {
        ...(input.assignedTo ? { assignedTo: input.assignedTo } : {}),
        ...(input.assignedToTeam ? { assignedToTeam: input.assignedToTeam } : {}),
      };
    }
    if (input.action === 'claim') {
      path += '/claim';
      method = 'POST';
      body = {};
    }
    if (input.action === 'resolve') {
      path += '/resolve';
      method = 'POST';
      body = {
        decision: input.decision,
        ...(input.fields ? { fields: input.fields } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
      };
    }
    if (input.action === 'notify_again') {
      path += '/notify-again';
      method = 'POST';
      body = {};
    }
  }
  return projectSurfaceRequest(
    'platform_inbox',
    input.action,
    ctx,
    { method, path, ...(body === undefined ? {} : { body }) },
    dependencies,
  );
}
