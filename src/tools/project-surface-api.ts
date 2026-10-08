import type { DebugContext } from './index.js';
import {
  requestStudioJson,
  StudioResponseBodyTimeoutError,
  StudioResponseTooLargeError,
  type StudioApiDependencies,
} from '../utils/studio-api.js';
import { sanitizeResponse } from '../utils/sanitize.js';

/** Bounded transport for the current-v2 project feature adapters. */
export async function projectSurfaceRequest(
  toolName: string,
  action: string,
  ctx: DebugContext,
  input: {
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    path: string;
    body?: unknown;
    timeoutMs?: number;
  },
  dependencies?: StudioApiDependencies,
): Promise<string> {
  try {
    const response = await requestStudioJson(
      ctx,
      {
        ...input,
        timeoutMs: input.timeoutMs ?? 30_000,
        maxResponseBytes: 1_048_576,
        bodyTimeoutMs: input.timeoutMs ?? 30_000,
      },
      dependencies,
    );
    if (response.ok)
      return JSON.stringify(sanitizeResponse(response.body ?? { success: true }), null, 2);
    return JSON.stringify(
      sanitizeResponse({
        success: false,
        error: `${input.method} ${input.path} failed: ${response.status} ${response.statusText}`,
        status: response.status,
        ...(response.retryAfter ? { retryAfter: response.retryAfter } : {}),
        body: response.body,
      }),
    );
  } catch (error) {
    const code =
      error instanceof StudioResponseTooLargeError ||
      error instanceof StudioResponseBodyTimeoutError
        ? error.code
        : undefined;
    return JSON.stringify(
      sanitizeResponse({
        success: false,
        error: `${toolName} ${action} failed: ${error instanceof Error ? error.message : String(error)}`,
        ...(code ? { code } : {}),
      }),
    );
  }
}

export function projectSurfaceFailure(error: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(sanitizeResponse({ success: false, error, ...extra }));
}
