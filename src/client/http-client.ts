/**
 * HTTP Client for Runtime REST API
 *
 * Makes HTTP requests to the runtime server's REST endpoints.
 */

import type { AgentsResponse, AgentDetails } from '../types.js';
import { DEFAULT_HTTP_URL } from '../constants.js';
import { fetchWithTimeout, FetchError, type FetchErrorCode } from '../utils/fetch.js';
import { classifyFetchError } from '../utils/fetch.js';
import {
  readBoundedResponseJson,
  readBoundedResponseText,
  ResponseSizeLimitError,
} from '../utils/bounded-response.js';
import { sanitizeResponseBounded } from '../utils/sanitize.js';

/**
 * Default deadline for authenticated Runtime/Studio requests. Publish, deploy
 * and DSL saves compile on the server, so the 5 s transport default is too
 * short on hosted environments (observed "Request timed out" on staging).
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_AGENT_LIST_RESPONSE_BYTES = 1_024 * 1_024;
const MAX_HTTP_ERROR_RESPONSE_BYTES = 512 * 1_024;
const MAX_HTTP_ERROR_TEXT_CHARS = 16_000;

interface HttpErrorBodyDetails {
  body: unknown;
  hasBody: boolean;
  code?: string;
  fields?: unknown;
  details?: unknown;
  upstreamMessage?: string;
  requestId?: string;
  correlationId?: string;
  traceId?: string;
}

export interface HttpResponseErrorOptions extends HttpErrorBodyDetails {
  method: string;
  path: string;
  status: number;
  statusText: string;
  message?: string;
}

/**
 * A sanitized non-2xx Runtime response.
 *
 * The message keeps the historical status/body text for existing callers. The
 * additional fields let MCP tools and embedders inspect the same safe response
 * without reparsing an error string or exposing the raw upstream body.
 */
export class HttpResponseError extends Error {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly statusText: string;
  readonly body: unknown;
  readonly hasBody: boolean;
  readonly code?: string;
  readonly fields?: unknown;
  readonly details?: unknown;
  readonly upstreamMessage?: string;
  readonly requestId?: string;
  readonly correlationId?: string;
  readonly traceId?: string;

  constructor(options: HttpResponseErrorOptions) {
    const bodyDetail = options.hasBody ? `: ${serializeSafeBody(options.body)}` : '';
    const baseMessage =
      options.message ??
      `${options.method} ${options.path} failed: ${options.status} ${options.statusText}`;
    super(`${baseMessage}${bodyDetail}`);
    this.name = 'HttpResponseError';
    this.method = options.method;
    this.path = options.path;
    this.status = options.status;
    this.statusText = options.statusText;
    this.body = options.body;
    this.hasBody = options.hasBody;
    if (options.code !== undefined) this.code = options.code;
    if (options.fields !== undefined) this.fields = options.fields;
    if (options.details !== undefined) this.details = options.details;
    if (options.upstreamMessage !== undefined) this.upstreamMessage = options.upstreamMessage;
    if (options.requestId !== undefined) this.requestId = options.requestId;
    if (options.correlationId !== undefined) this.correlationId = options.correlationId;
    if (options.traceId !== undefined) this.traceId = options.traceId;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const stringValue = readString(value);
    if (stringValue !== undefined) return stringValue;
  }
  return undefined;
}

function firstDefined(...values: unknown[]): unknown {
  return values.find((value) => value !== undefined);
}

function sanitizeErrorBody(value: unknown): unknown {
  try {
    return sanitizeResponseBounded(value);
  } catch {
    if (typeof value === 'string') {
      const truncated = value.slice(0, MAX_HTTP_ERROR_TEXT_CHARS);
      try {
        const sanitized = sanitizeResponseBounded(truncated);
        return value.length > truncated.length ? `${sanitized}…` : sanitized;
      } catch {
        return '[REDACTED]';
      }
    }
    return '[REDACTED]';
  }
}

function serializeSafeBody(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? '[UNAVAILABLE]' : serialized;
  } catch {
    return '"[UNAVAILABLE]"';
  }
}

function responseHeader(response: Response, names: readonly string[]): string | undefined {
  for (const name of names) {
    try {
      const value = response.headers?.get(name);
      const safeValue = readString(value);
      if (safeValue !== undefined) return readString(sanitizeErrorBody(safeValue));
    } catch {
      // Some test transports expose only the subset of Response used by the request.
    }
  }
  return undefined;
}

function errorBodyDetails(
  body: unknown,
  response: Response,
  hasBody: boolean,
): HttpErrorBodyDetails {
  const root = asRecord(body);
  const nested = asRecord(root?.error);
  const firstError = Array.isArray(root?.errors) ? asRecord(root.errors[0]) : undefined;
  const metadata = asRecord(root?.metadata) ?? asRecord(root?.meta);
  const nestedMetadata = asRecord(nested?.metadata) ?? asRecord(nested?.meta);

  const code = firstString(
    nested?.code,
    firstError?.code,
    root?.code,
    root?.errorCode,
    root?.error_code,
  );
  const fields = firstDefined(
    nested?.fields,
    nested?.fieldErrors,
    firstError?.fields,
    root?.fields,
    root?.fieldErrors,
  );
  const details = firstDefined(nested?.details, firstError?.details, root?.details);
  const upstreamMessage = firstString(
    nested?.message,
    firstError?.message,
    firstError?.msg,
    root?.message,
    typeof root?.error === 'string' ? root.error : undefined,
  );
  const requestId =
    responseHeader(response, ['x-request-id', 'request-id']) ??
    firstString(
      root?.requestId,
      root?.request_id,
      nested?.requestId,
      nested?.request_id,
      metadata?.requestId,
      metadata?.request_id,
      nestedMetadata?.requestId,
      nestedMetadata?.request_id,
    );
  const correlationId =
    responseHeader(response, ['x-correlation-id', 'correlation-id']) ??
    firstString(
      root?.correlationId,
      root?.correlation_id,
      nested?.correlationId,
      nested?.correlation_id,
      metadata?.correlationId,
      metadata?.correlation_id,
      nestedMetadata?.correlationId,
      nestedMetadata?.correlation_id,
    );
  const traceId =
    responseHeader(response, ['x-trace-id', 'trace-id']) ??
    firstString(
      root?.traceId,
      root?.trace_id,
      nested?.traceId,
      nested?.trace_id,
      metadata?.traceId,
      metadata?.trace_id,
      nestedMetadata?.traceId,
      nestedMetadata?.trace_id,
    );

  return {
    body,
    hasBody,
    ...(code ? { code } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(details !== undefined ? { details } : {}),
    ...(upstreamMessage ? { upstreamMessage } : {}),
    ...(requestId ? { requestId } : {}),
    ...(correlationId ? { correlationId } : {}),
    ...(traceId ? { traceId } : {}),
  };
}

async function readErrorResponse(response: Response): Promise<HttpErrorBodyDetails> {
  try {
    const text =
      response.body === undefined
        ? await response.text()
        : await readBoundedResponseText(response, MAX_HTTP_ERROR_RESPONSE_BYTES);
    if (!text) return { body: null, hasBody: false };

    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Preserve non-JSON error details after text sanitization.
    }

    const safeBody = sanitizeErrorBody(body);
    return errorBodyDetails(safeBody, response, true);
  } catch {
    return { body: null, hasBody: false };
  }
}

async function createHttpResponseError(
  response: Response,
  options: Pick<HttpResponseErrorOptions, 'method' | 'path' | 'message'>,
): Promise<HttpResponseError> {
  return new HttpResponseError({
    ...options,
    status: response.status,
    statusText: response.statusText,
    ...(await readErrorResponse(response)),
  });
}

export interface HealthCheckResult {
  reachable: boolean;
  status?: number;
  details?: Record<string, unknown>;
  error?: string;
  errorCode?: FetchErrorCode;
}

export interface BoundedHttpOptions {
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
}

export interface BoundedHttpResult {
  readonly status: number;
  readonly statusText: string;
  readonly body: unknown;
}

export class HttpResponseDecodeError extends Error {
  readonly code = 'MALFORMED_RESPONSE';
  readonly status: number;
  readonly statusText: string;

  constructor(status: number, statusText: string, cause?: unknown) {
    super('Runtime returned malformed JSON.');
    this.name = 'HttpResponseDecodeError';
    this.status = status;
    this.statusText = statusText;
    if (cause !== undefined) this.cause = cause;
  }
}

export class HttpClient {
  private baseUrl: string;
  private authToken: string | null = null;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || DEFAULT_HTTP_URL || '';
  }

  /**
   * Set auth token for authenticated requests
   */
  setAuthToken(token: string | null): void {
    this.authToken = token;
  }

  /**
   * Get the current auth token (if set).
   * @internal Use only for cross-service requests where HttpClient methods can't be used
   */
  getAuthToken(): string | null {
    return this.authToken;
  }

  /**
   * Get headers with optional auth
   */
  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  /**
   * List available agents. The legacy no-options call preserves its existing
   * request shape; MCP discovery supplies bounded options explicitly.
   */
  async listAgents(options?: {
    limit: number;
    offset: number;
    projectId?: string;
  }): Promise<AgentsResponse> {
    const query = options
      ? `?limit=${encodeURIComponent(String(options.limit))}&offset=${encodeURIComponent(String(options.offset))}${options.projectId ? `&projectId=${encodeURIComponent(options.projectId)}` : ''}`
      : '';
    const response = await fetchWithTimeout(`${this.baseUrl}/api/agents${query}`, {
      headers: this.getHeaders(),
    });
    if (!response.ok) {
      throw await createHttpResponseError(response, {
        method: 'GET',
        path: `/api/agents${query}`,
        message: `Failed to list agents: ${response.statusText}`,
      });
    }
    if (!options || !response.body) {
      return response.json() as Promise<AgentsResponse>;
    }
    const body = await readBoundedResponseJson(response, MAX_AGENT_LIST_RESPONSE_BYTES);
    return body as AgentsResponse;
  }

  /**
   * Get agent details
   */
  async getAgent(_domain: string, name: string): Promise<AgentDetails | null> {
    const safeName = encodeURIComponent(name);
    const response = await fetchWithTimeout(`${this.baseUrl}/api/agents/${safeName}`, {
      headers: this.getHeaders(),
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw await createHttpResponseError(response, {
        method: 'GET',
        path: `/api/agents/${safeName}`,
        message: `Failed to get agent: ${response.statusText}`,
      });
    }
    const data = (await response.json()) as { success: boolean; agent: AgentDetails };
    return data.agent;
  }

  /**
   * Runtime health check — hits GET /health/live with a 5s timeout.
   * Returns structured result with reachability, status, and details.
   */
  async runtimeHealthCheck(baseUrl = this.baseUrl): Promise<HealthCheckResult> {
    try {
      const response = await fetchWithTimeout(`${baseUrl}/health/live`);

      if (response.ok) {
        try {
          const details = (await response.json()) as Record<string, unknown>;
          return { reachable: true, status: response.status, details };
        } catch {
          return { reachable: true, status: response.status };
        }
      }

      // 401/403 means server is reachable but auth is needed — still counts as reachable
      if (response.status === 401 || response.status === 403) {
        return { reachable: true, status: response.status };
      }

      return { reachable: false, status: response.status };
    } catch (err) {
      if (err instanceof FetchError) {
        return { reachable: false, error: err.message, errorCode: err.code };
      }
      const message = err instanceof Error ? err.message : String(err);
      return { reachable: false, error: message };
    }
  }

  /**
   * Health check (deprecated — use runtimeHealthCheck() instead)
   * @deprecated
   */
  async healthCheck(): Promise<boolean> {
    const result = await this.runtimeHealthCheck();
    return result.reachable;
  }

  /**
   * Generic authenticated GET request.
   * Returns the parsed JSON body or throws on non-2xx responses.
   */
  async get<T = unknown>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetchWithTimeout(
      url,
      {
        headers: this.getHeaders(),
      },
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw await createHttpResponseError(response, {
        method: 'GET',
        path,
      });
    }
    return response.json() as Promise<T>;
  }

  /**
   * Focused authenticated GET with one deadline across headers and body.
   * Returns bounded decoded JSON for every HTTP status; transport/decoding
   * failures remain typed so callers can preserve safe diagnostics.
   */
  async getBoundedJson(path: string, options: BoundedHttpOptions): Promise<BoundedHttpResult> {
    const baseUrl = this.baseUrl;
    const authToken = this.authToken;
    const url = `${baseUrl}${path}`;
    const headers: Record<string, string> = authToken
      ? { Authorization: `Bearer ${authToken}` }
      : {};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);

    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      try {
        const body = await readBoundedResponseJson(response, options.maxResponseBytes);
        return { status: response.status, statusText: response.statusText, body };
      } catch (error) {
        if (error instanceof ResponseSizeLimitError) throw error;
        if (error instanceof SyntaxError) {
          throw new HttpResponseDecodeError(response.status, response.statusText, error);
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof ResponseSizeLimitError || error instanceof HttpResponseDecodeError) {
        throw error;
      }
      throw classifyFetchError(error, url);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Generic authenticated POST request.
   * Returns the parsed JSON body or throws on non-2xx responses.
   */
  async post<T = unknown>(path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { ...this.getHeaders(), 'Content-Type': 'application/json' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw await createHttpResponseError(response, {
        method: 'POST',
        path,
      });
    }
    return response.json() as Promise<T>;
  }

  /**
   * Generic authenticated PUT request.
   * Returns the parsed JSON body or throws on non-2xx responses.
   */
  async put<T = unknown>(path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'PUT',
        headers: { ...this.getHeaders(), 'Content-Type': 'application/json' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw await createHttpResponseError(response, {
        method: 'PUT',
        path,
      });
    }
    return response.json() as Promise<T>;
  }

  /**
   * Generic authenticated DELETE request.
   * Returns the parsed JSON body or throws on non-2xx responses.
   * Returns empty object for 204 No Content or zero-length responses.
   */
  async del<T = unknown>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw await createHttpResponseError(response, {
        method: 'DELETE',
        path,
      });
    }
    const contentLength = response.headers.get('content-length');
    if (response.status === 204 || contentLength === '0') {
      return {} as T;
    }
    return response.json() as Promise<T>;
  }

  /**
   * Set base URL
   */
  setBaseUrl(url: string): void {
    this.baseUrl = url;
  }

  /**
   * Get base URL
   */
  getBaseUrl(): string {
    return this.baseUrl;
  }
}
