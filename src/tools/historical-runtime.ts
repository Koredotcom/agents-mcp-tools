import type { BoundedHttpResult } from '../client/http-client.js';
import { HttpResponseDecodeError } from '../client/http-client.js';
import type { DebugContext } from './index.js';
import type { EvidenceCompleteness, EvidenceMetadata, HistoryDiagnostic } from '../types.js';
import { ResponseSizeLimitError } from '../utils/bounded-response.js';
import { FetchError } from '../utils/fetch.js';
import { resolveRuntimeOwnedPath } from '../utils/url.js';
import { FAILURE_RULE_VERSION } from '../client/failure-verdict.generated.js';
import { ARCH_MCP_LOG_PREFIX } from './persona.js';

export const RUNTIME_DEBUG_READ_TIMEOUT_MS = 10_000;
export const RUNTIME_DEBUG_READ_MAX_BYTES = 2 * 1024 * 1024;

export interface RuntimeReadFailure {
  success: false;
  error: { code: string; message: string; status?: number };
}

export interface RuntimeReadSuccess {
  success: true;
  response: BoundedHttpResult;
  body: Record<string, unknown>;
}

export type RuntimeReadResult = RuntimeReadSuccess | RuntimeReadFailure;

export function buildHistoricalAnalysisPath(projectId: string, sessionId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/analysis`;
}

export function buildHistoricalTraceViewPath(projectId: string, sessionId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/trace-view`;
}

export function buildHistoricalSessionDetailPath(
  projectId: string,
  sessionId: string,
  includeAgentSpec = false,
): string {
  return `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}?includeTraces=false&includeAgentSpec=${includeAgentSpec}`;
}

export function buildHistoricalTracesPath(
  projectId: string,
  sessionId: string,
  params: Record<string, string | number | boolean | undefined> = {},
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value));
  }
  return `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/traces?${query.toString()}`;
}

export async function readRuntimeBounded(
  ctx: DebugContext,
  path: string,
): Promise<RuntimeReadResult> {
  try {
    const response = await ctx.httpClient.getBoundedJson(
      resolveRuntimeOwnedPath(ctx.httpClient, path),
      {
        timeoutMs: RUNTIME_DEBUG_READ_TIMEOUT_MS,
        maxResponseBytes: RUNTIME_DEBUG_READ_MAX_BYTES,
      },
    );
    if (response.status < 200 || response.status >= 300) {
      return runtimeHttpFailure(response);
    }
    if (!isRecord(response.body)) {
      return runtimeFailure('MALFORMED_RESPONSE', 'Runtime returned a malformed debug response.');
    }
    if (response.body.success === false) {
      return runtimeHttpFailure(response);
    }
    return { success: true, response, body: response.body };
  } catch (error) {
    if (error instanceof HttpResponseDecodeError) {
      return runtimeFailure('MALFORMED_RESPONSE', 'Runtime returned malformed JSON.', error.status);
    }
    if (error instanceof ResponseSizeLimitError) {
      return runtimeFailure('RESPONSE_TOO_LARGE', 'Runtime debug response exceeded 2 MiB.');
    }
    if (error instanceof FetchError) {
      const code = error.code === 'UNKNOWN' ? 'NETWORK_ERROR' : error.code;
      return runtimeFailure(code, transportMessage(code));
    }
    return runtimeFailure('NETWORK_ERROR', 'Runtime debug request failed.');
  }
}

export function makeEvidenceMetadata(params: {
  source: string;
  completeness?: EvidenceCompleteness;
  asOf?: string;
  eventCount?: number;
  loadedCount?: number;
  returnedCount?: number;
  availableCount?: number;
  isTruncated?: boolean;
  sourceChain?: string[];
  oldestAvailableAt?: string;
  retention?: Record<string, unknown>;
  warnings?: HistoryDiagnostic[];
  errors?: HistoryDiagnostic[];
}): EvidenceMetadata {
  return {
    source: params.source,
    completeness: params.completeness ?? (params.errors?.length ? 'partial' : 'complete'),
    state: params.completeness ?? (params.errors?.length ? 'partial' : 'complete'),
    ...(params.asOf ? { asOf: params.asOf } : {}),
    ...(params.eventCount !== undefined ||
    params.loadedCount !== undefined ||
    params.returnedCount !== undefined ||
    params.availableCount !== undefined ||
    params.isTruncated !== undefined ||
    params.sourceChain
      ? {
          counts: {
            ...(params.eventCount !== undefined ? { eventCount: params.eventCount } : {}),
            ...(params.loadedCount !== undefined ? { loadedCount: params.loadedCount } : {}),
            ...(params.returnedCount !== undefined ? { returnedCount: params.returnedCount } : {}),
            ...(params.availableCount !== undefined
              ? { availableCount: params.availableCount }
              : {}),
            ...(params.isTruncated !== undefined ? { isTruncated: params.isTruncated } : {}),
          },
          ...(params.sourceChain ? { sourceChain: params.sourceChain } : {}),
        }
      : {}),
    ...(params.sourceChain ? { sourceChain: params.sourceChain } : {}),
    ...(params.availableCount !== undefined ? { availableCount: params.availableCount } : {}),
    ...(params.returnedCount !== undefined
      ? { returnedCount: params.returnedCount }
      : params.loadedCount !== undefined
        ? { returnedCount: params.loadedCount }
        : {}),
    ...(params.isTruncated !== undefined ? { isTruncated: params.isTruncated } : {}),
    ...(params.oldestAvailableAt ? { oldestAvailableAt: params.oldestAvailableAt } : {}),
    ...(params.retention ? { retention: params.retention } : {}),
    ...(params.warnings?.length ? { warnings: params.warnings } : {}),
    ...(params.errors?.length ? { errors: params.errors } : {}),
  };
}

/**
 * Normalize the Runtime evidence envelope used by all historical adapters.
 * Runtime has both the legacy snake_case `_meta` fields and the additive
 * camelCase `evidence` block; keeping this translation here prevents each MCP
 * tool from silently dropping counts, retention, or degradation state.
 */
export function makeRuntimeEvidenceMetadata(params: {
  body: Record<string, unknown>;
  fallbackSource: string;
  eventCount?: number;
  returnedCount?: number;
  isTruncated?: boolean;
  sourceChain?: string[];
  warnings?: HistoryDiagnostic[];
  errors?: HistoryDiagnostic[];
}): EvidenceMetadata {
  const meta = isRecord(params.body._meta) ? params.body._meta : {};
  const runtimeEvidence = isRecord(meta.evidence) ? meta.evidence : {};
  const source =
    readString(runtimeEvidence.source) ?? readString(meta.source) ?? params.fallbackSource;
  const warnings = mergeDiagnostics(
    params.warnings,
    readDiagnostics(runtimeEvidence.warnings ?? meta.warnings),
  );
  const errors = mergeDiagnostics(
    params.errors,
    readDiagnostics(runtimeEvidence.errors ?? meta.errors),
  );
  const completeness = readCompleteness(
    runtimeEvidence.completeness ?? runtimeEvidence.state ?? meta.completeness,
    errors.length > 0 ? 'partial' : warnings.length > 0 ? 'partial' : 'complete',
  );
  const eventCount =
    readNonNegativeNumber(
      runtimeEvidence.availableCount ??
        runtimeEvidence.available_count ??
        meta.available_count ??
        meta.event_count,
    ) ?? params.eventCount;
  const returnedCount =
    readNonNegativeNumber(
      runtimeEvidence.returnedCount ?? runtimeEvidence.returned_count ?? meta.loaded_count,
    ) ?? params.returnedCount;
  const isTruncated =
    readBoolean(runtimeEvidence.isTruncated ?? runtimeEvidence.is_truncated ?? meta.is_truncated) ??
    params.isTruncated;
  const sourceChain = readStringArray(
    runtimeEvidence.sourceChain ?? runtimeEvidence.source_chain ?? meta.source_chain,
  ) ??
    params.sourceChain ?? [source];
  const asOf =
    readString(runtimeEvidence.asOf ?? runtimeEvidence.as_of ?? meta.asOf) ??
    new Date().toISOString();
  const oldestAvailableAt = readString(
    runtimeEvidence.oldestAvailableAt ??
      runtimeEvidence.oldest_available_at ??
      meta.oldest_available_at,
  );
  const retention = readRetention(runtimeEvidence.retention ?? meta.retention);
  // ABLP-5772 FR-13: a rule-version mismatch is reported, but it does not make
  // the evidence partial — the stored verdicts the Runtime returned still win.
  const ruleVersionWarning = failureRuleVersionMismatch(meta);
  const reportedWarnings = ruleVersionWarning
    ? mergeDiagnostics(warnings, [ruleVersionWarning])
    : warnings;

  return makeEvidenceMetadata({
    source,
    completeness,
    asOf,
    ...(eventCount !== undefined ? { eventCount, availableCount: eventCount } : {}),
    ...(returnedCount !== undefined ? { returnedCount, loadedCount: returnedCount } : {}),
    ...(isTruncated !== undefined ? { isTruncated } : {}),
    sourceChain,
    ...(oldestAvailableAt ? { oldestAvailableAt } : {}),
    ...(retention ? { retention } : {}),
    ...(reportedWarnings.length ? { warnings: reportedWarnings } : {}),
    ...(errors.length ? { errors } : {}),
  });
}

const loggedRuleVersionMismatches = new Set<number>();

/** Test seam: forget which Runtime versions were already logged. */
export function resetFailureRuleVersionMismatchLog(): void {
  loggedRuleVersionMismatches.clear();
}

/**
 * ABLP-5772 FR-13: durable trace reads return `_meta.failureRuleVersion`, the
 * failure rule version the Runtime judged with. When it differs from the
 * version of this package's generated copy, the two can disagree on events
 * that carry no stored `isFailure`, so the response says so (and the process
 * logs it once per Runtime version). An older Runtime sends no version: that
 * is not a mismatch, and its events are judged with the generated rule.
 */
export function failureRuleVersionMismatch(
  meta: Record<string, unknown>,
): HistoryDiagnostic | undefined {
  const runtimeVersion = meta.failureRuleVersion;
  if (
    typeof runtimeVersion !== 'number' ||
    !Number.isSafeInteger(runtimeVersion) ||
    runtimeVersion === FAILURE_RULE_VERSION
  ) {
    return undefined;
  }
  const message =
    `Runtime failure rule version ${runtimeVersion} differs from this package's version ` +
    `${FAILURE_RULE_VERSION}. Stored isFailure verdicts are used as returned; events without ` +
    "one are judged with this package's rule. Update @koreai/arch-mcp-tools or the Runtime so they match.";
  if (!loggedRuleVersionMismatches.has(runtimeVersion)) {
    loggedRuleVersionMismatches.add(runtimeVersion);
    console.error(`${ARCH_MCP_LOG_PREFIX} ${message}`);
  }
  return { source: 'mcp-debug', code: 'FAILURE_RULE_VERSION_MISMATCH', message };
}

/**
 * Build evidence for an upstream failure without weakening Runtime's
 * anti-enumeration contract. A concealed 404 deliberately has no evidence
 * metadata, so callers cannot distinguish it from another project's session.
 */
export function makeRuntimeFailureEvidence(
  result: RuntimeReadFailure,
  source: string,
): EvidenceMetadata | undefined {
  if (result.error.status === 404) return undefined;
  return makeEvidenceMetadata({
    source,
    completeness: 'unavailable',
    errors: [
      {
        source: 'runtime',
        code: result.error.code,
        message: result.error.message,
      },
    ],
  });
}

function runtimeHttpFailure(response: BoundedHttpResult): RuntimeReadFailure {
  const body = isRecord(response.body) ? response.body : undefined;
  const rawError = body?.error;
  const error = isRecord(rawError) ? rawError : undefined;
  return runtimeFailure(
    typeof error?.code === 'string' ? error.code : `HTTP_${response.status}`,
    typeof rawError === 'string'
      ? rawError
      : typeof error?.message === 'string'
        ? error.message
        : response.statusText || 'Runtime debug request failed.',
    response.status,
  );
}

function runtimeFailure(code: string, message: string, status?: number): RuntimeReadFailure {
  return {
    success: false,
    error: {
      code: code.slice(0, 128),
      message: message.slice(0, 512),
      ...(status !== undefined ? { status } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function transportMessage(code: string): string {
  if (code === 'TIMEOUT') return 'Runtime debug request timed out.';
  if (code === 'ABORTED') return 'Runtime debug request was aborted.';
  return 'Runtime debug request failed.';
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim().slice(0, 512)
    : undefined;
}

function readNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const values = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.slice(0, 128));
  return values.length > 0 ? values.slice(0, 32) : undefined;
}

function readCompleteness(value: unknown, fallback: EvidenceCompleteness): EvidenceCompleteness {
  return value === 'complete' ||
    value === 'partial' ||
    value === 'unavailable' ||
    value === 'redacted' ||
    value === 'expired'
    ? value
    : fallback;
}

function readDiagnostics(value: unknown): HistoryDiagnostic[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is Record<string, unknown> =>
        isRecord(entry) &&
        typeof entry.source === 'string' &&
        typeof entry.code === 'string' &&
        typeof entry.message === 'string',
    )
    .slice(0, 32)
    .map((entry) => ({
      source: String(entry.source).slice(0, 128),
      code: String(entry.code).slice(0, 128),
      message: String(entry.message).slice(0, 512),
    }));
}

function mergeDiagnostics(
  first: HistoryDiagnostic[] | undefined,
  second: HistoryDiagnostic[],
): HistoryDiagnostic[] {
  const merged = [...(first ?? []), ...second];
  const seen = new Set<string>();
  return merged
    .filter((entry) => {
      const key = `${entry.source}\u0000${entry.code}\u0000${entry.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 32);
}

function readRetention(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const allowed = new Set([
    'status',
    'reason',
    'windowDays',
    'retainedFrom',
    'retainedUntil',
    'expiresAt',
    'oldestAvailableAt',
    'backend',
  ]);
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!allowed.has(key)) continue;
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
      result[key] = typeof entry === 'string' ? entry.slice(0, 512) : entry;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}
