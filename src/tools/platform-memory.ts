/** Project memory declarations; live fact values remain inside sandbox-authorized Runtime. */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { validatePathParam } from '../utils/validate.js';
import { projectSurfaceFailure, projectSurfaceRequest } from './project-surface-api.js';

export const platformMemorySchema = z
  .object({
    action: z.literal('list_declarations'),
    projectId: z.string().min(1),
  })
  .strict();
export type PlatformMemoryArgs = z.infer<typeof platformMemorySchema>;

export async function platformMemory(
  args: PlatformMemoryArgs,
  ctx: DebugContext,
  dependencies?: StudioApiDependencies,
): Promise<string> {
  const parsed = platformMemorySchema.safeParse(args);
  if (!parsed.success) return projectSurfaceFailure('Invalid Memory arguments.');
  const project = validatePathParam(parsed.data.projectId, 'projectId');
  return projectSurfaceRequest(
    'platform_memory',
    parsed.data.action,
    ctx,
    {
      method: 'GET',
      path: `/api/projects/${project}/memory-declarations`,
    },
    dependencies,
  );
}
