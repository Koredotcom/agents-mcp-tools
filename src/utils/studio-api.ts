import type { DebugContext } from '../tools/index.js';
import { sanitizeResponse, type SanitizerPolicy } from './sanitize.js';
import { fetchWithTimeout } from './fetch.js';
import { isRemoteUrl } from './url.js';

const DEFAULT_STUDIO_PORT = 5173;

export interface StudioApiDependencies {
  fetchWithTimeout: typeof fetchWithTimeout;
}

export class StudioResponseTooLargeError extends Error {
  readonly code = 'RESPONSE_TOO_LARGE';
  constructor() {
    super('Studio response exceeded the configured byte limit.');
  }
}

export class StudioResponseBodyTimeoutError extends Error {
  readonly code = 'RESPONSE_BODY_TIMEOUT';
  constructor() {
    super('Studio response body did not complete within the configured deadline.');
  }
}

export type StudioApiResult =
  | { ok: true; body: unknown; contentType: string | null }
  | {
      ok: false;
      status: number;
      statusText: string;
      body: unknown;
      contentType: string | null;
      retryAfter?: string;
    };

const defaultStudioApiDependencies: StudioApiDependencies = {
  fetchWithTimeout,
};

type SplitPortDebugContext = DebugContext & { readonly studioBaseUrl?: string };

function explicitStudioUrl(ctx: DebugContext): string | undefined {
  return (ctx as SplitPortDebugContext).studioBaseUrl;
}

/** Resolve the Studio origin while honoring an explicitly split test/dev setup. */
export function resolveStudioBaseUrl(ctx: DebugContext): string {
  return explicitStudioUrl(ctx) ?? deriveStudioUrl(ctx.httpClient.getBaseUrl());
}

export function deriveStudioUrl(runtimeBaseUrl: string): string {
  try {
    const url = new URL(runtimeBaseUrl);
    if (!isRemoteUrl(runtimeBaseUrl) && url.port && url.port !== '443' && url.port !== '80') {
      url.port = String(DEFAULT_STUDIO_PORT);
    }
    return url.origin;
  } catch {
    return runtimeBaseUrl;
  }
}

export function buildStudioHeaders(ctx: DebugContext, studioBase?: string): Record<string, string> {
  const resolvedStudioBase = studioBase ?? resolveStudioBaseUrl(ctx);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Origin: resolvedStudioBase,
  };
  const token = ctx.httpClient.getAuthToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export async function readResponseBody(
  response: Response,
  limits?: { maxResponseBytes: number; bodyTimeoutMs: number },
): Promise<unknown> {
  let text: string;
  if (!limits) {
    text = await response.text().catch(() => '');
  } else {
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > limits.maxResponseBytes) {
      void response.body?.cancel().catch(() => undefined);
      throw new StudioResponseTooLargeError();
    }
    if (!response.body) {
      text = '';
    } else {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const bodyRead = (async () => {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > limits.maxResponseBytes) throw new StudioResponseTooLargeError();
            chunks.push(value);
          }
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          return new TextDecoder().decode(bytes);
        })();
        const timeout = new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new StudioResponseBodyTimeoutError()),
            limits.bodyTimeoutMs,
          );
        });
        text = await Promise.race([bodyRead, timeout]);
      } catch (error) {
        void reader.cancel().catch(() => undefined);
        throw error;
      } finally {
        if (deadline) clearTimeout(deadline);
        reader.releaseLock();
      }
    }
  }
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export async function postStudioJson(
  ctx: DebugContext,
  path: string,
  body: unknown,
  timeoutMs = 30_000,
  dependencies: StudioApiDependencies = defaultStudioApiDependencies,
): Promise<StudioApiResult> {
  return requestStudioJson(ctx, { method: 'POST', path, body, timeoutMs }, dependencies);
}

export async function requestStudioJson(
  ctx: DebugContext,
  input: {
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    path: string;
    body?: unknown;
    timeoutMs?: number;
    headers?: Readonly<Record<string, string>>;
    responseSanitizerPolicy?: SanitizerPolicy;
    maxResponseBytes?: number;
    bodyTimeoutMs?: number;
  },
  dependencies: StudioApiDependencies = defaultStudioApiDependencies,
): Promise<StudioApiResult> {
  const studioBase = resolveStudioBaseUrl(ctx);
  const headers = buildStudioHeaders(ctx, studioBase);
  Object.assign(headers, input.headers);
  const init: RequestInit = {
    method: input.method,
    headers,
  };
  if (input.body !== undefined) {
    init.body = JSON.stringify(input.body);
  }

  const response = await dependencies.fetchWithTimeout(
    `${studioBase}${input.path}`,
    init,
    input.timeoutMs ?? 30_000,
  );
  const responseBody = sanitizeResponse(
    await readResponseBody(
      response,
      input.maxResponseBytes === undefined
        ? undefined
        : {
            maxResponseBytes: input.maxResponseBytes,
            bodyTimeoutMs: input.bodyTimeoutMs ?? 30_000,
          },
    ),
    input.responseSanitizerPolicy,
  );

  const contentType = response.headers.get('content-type');
  if (!response.ok) {
    const rawRetryAfter = response.headers.get('retry-after');
    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      body: responseBody,
      contentType,
      ...(rawRetryAfter && rawRetryAfter.length <= 100 ? { retryAfter: rawRetryAfter } : {}),
    };
  }

  return { ok: true, body: responseBody, contentType };
}

export function formatStudioFailure(
  path: string,
  result: { status: number; statusText: string; body: unknown; retryAfter?: string },
  method = 'POST',
): string {
  return JSON.stringify(
    sanitizeResponse({
      success: false,
      error: `${method} ${path} failed: ${result.status} ${result.statusText}`,
      status: result.status,
      statusText: result.statusText,
      body: result.body,
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
      hint:
        result.status === 404
          ? 'The connected Studio API may be older than this MCP tool. Update the platform or use debug_docs for the server-owned import contract.'
          : undefined,
    }),
    null,
    2,
  );
}
