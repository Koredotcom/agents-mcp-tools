import { z } from 'zod';

import { HttpResponseDecodeError, type BoundedHttpResult } from '../client/http-client.js';
import type {
  HistoryEnvelope,
  HistoryErrorEnvelope,
  HistoryGetResponse,
  HistoryListResponse,
  HistoryToolResult,
  EvidenceMetadata,
} from '../types.js';
import { ResponseSizeLimitError } from '../utils/bounded-response.js';
import { FetchError } from '../utils/fetch.js';
import { sanitizeResponseBounded } from '../utils/sanitize.js';
import type { DebugContext } from './index.js';
import type { JsonSchema } from '../project-building/contracts.js';
import { resolveRuntimeOwnedPath } from '../utils/url.js';

export const HISTORY_PAGE_MAX = 200;
export const HISTORY_ARRAY_MAX = 20;
export const HISTORY_FILTER_MAX_CHARS = 128;
export const HISTORY_ID_MAX_CHARS = 256;
export const HISTORY_LIST_SEARCH_MAX_CHARS = 256;
export const HISTORY_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const HISTORY_TIMEOUT_MS = 10_000;

const HISTORY_ERROR_CODE_MAX_CHARS = 128;
const HISTORY_ERROR_MESSAGE_MAX_CHARS = 512;

const boundedId = z.string().trim().min(1).max(HISTORY_ID_MAX_CHARS);
const boundedFilter = z.string().trim().min(1).max(HISTORY_FILTER_MAX_CHARS);
const boundedFilterList = z
  .array(
    boundedFilter.refine((value) => !value.includes(','), 'Filter values cannot contain commas'),
  )
  .min(1)
  .max(HISTORY_ARRAY_MAX);
const pagination = {
  limit: z.number().int().min(1).max(HISTORY_PAGE_MAX).default(50),
  offset: z.number().int().min(0).default(0),
  cursor: z.string().trim().min(1).max(HISTORY_ID_MAX_CHARS).optional(),
  snapshot: z.string().trim().min(1).max(64).optional(),
};
const isoTimestamp = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .datetime({ offset: true, message: 'Expected a valid ISO 8601 timestamp' });

export const historyListSortFields = [
  'id',
  'agentName',
  'createdAt',
  'lastActivityAt',
  'messageCount',
  'traceEventCount',
  'errorCount',
  'tokenCount',
  'estimatedCost',
  'status',
  'environment',
  'channel',
] as const;

const historyStringSchema = (maxLength: number): JsonSchema => ({
  type: 'string',
  minLength: 1,
  maxLength,
});
const historyArraySchema: JsonSchema = {
  type: 'array',
  minItems: 1,
  maxItems: HISTORY_ARRAY_MAX,
  items: {
    ...historyStringSchema(HISTORY_FILTER_MAX_CHARS),
    pattern: '^[^,]+$',
  },
};
const historyPaginationSchema = {
  limit: { type: 'integer', minimum: 1, maximum: HISTORY_PAGE_MAX, default: 50 },
  offset: { type: 'integer', minimum: 0, default: 0 },
  cursor: historyStringSchema(HISTORY_ID_MAX_CHARS),
  snapshot: { type: 'string', minLength: 1, maxLength: 64, format: 'date-time' },
};

/** Exact MCP discovery contract; the generic Zod converter intentionally remains unchanged. */
export const SESSION_HISTORY_INPUT_SCHEMA: JsonSchema = {
  type: 'object',
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'projectId'],
      properties: {
        action: { type: 'string', const: 'list' },
        projectId: historyStringSchema(HISTORY_ID_MAX_CHARS),
        ...historyPaginationSchema,
        status: historyArraySchema,
        channel: historyArraySchema,
        agentName: historyArraySchema,
        environment: historyArraySchema,
        disposition: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        outcome: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        hasError: { type: 'boolean' },
        failureCode: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        turnId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        requestId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        traceId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        q: historyStringSchema(HISTORY_LIST_SEARCH_MAX_CHARS),
        mine: { type: 'boolean' },
        from: { type: 'string', minLength: 1, maxLength: 64, format: 'date-time' },
        to: { type: 'string', minLength: 1, maxLength: 64, format: 'date-time' },
        range: {
          type: 'string',
          pattern: '^[1-9]\\d{0,4}d$',
          description: 'Relative lookback from 1d through 99999d; when set, from is ignored.',
        },
        sortBy: { type: 'string', enum: [...historyListSortFields], default: 'lastActivityAt' },
        sortDir: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
        stable: { type: 'boolean', default: false },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'projectId', 'sessionId'],
      properties: {
        action: { type: 'string', const: 'get' },
        projectId: historyStringSchema(HISTORY_ID_MAX_CHARS),
        sessionId: historyStringSchema(HISTORY_ID_MAX_CHARS),
        ...historyPaginationSchema,
        types: historyArraySchema,
        eventType: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        spanId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        hasError: { type: 'boolean' },
        failureCode: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        turnId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        requestId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
        traceId: historyStringSchema(HISTORY_FILTER_MAX_CHARS),
      },
    },
  ],
};

export const SESSION_HISTORY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const historyListSchema = z
  .object({
    action: z.literal('list'),
    projectId: boundedId,
    ...pagination,
    status: boundedFilterList.optional(),
    channel: boundedFilterList.optional(),
    agentName: boundedFilterList.optional(),
    environment: boundedFilterList.optional(),
    disposition: boundedFilter.optional(),
    outcome: boundedFilter.optional(),
    hasError: z.boolean().optional(),
    failureCode: boundedFilter.optional(),
    turnId: boundedFilter.optional(),
    requestId: boundedFilter.optional(),
    traceId: boundedFilter.optional(),
    q: z.string().trim().min(1).max(HISTORY_LIST_SEARCH_MAX_CHARS).optional(),
    mine: z.boolean().optional(),
    from: isoTimestamp.optional(),
    to: isoTimestamp.optional(),
    range: z
      .string()
      .trim()
      .regex(/^[1-9]\d{0,4}d$/, 'Expected a range from 1d through 99999d')
      .optional(),
    sortBy: z.enum(historyListSortFields).default('lastActivityAt'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
    stable: z.boolean().optional().default(false),
  })
  .strict();

export const historyGetSchema = z
  .object({
    action: z.literal('get'),
    projectId: boundedId,
    sessionId: boundedId,
    ...pagination,
    types: boundedFilterList.optional(),
    eventType: boundedFilter.optional(),
    spanId: boundedFilter.optional(),
    hasError: z.boolean().optional(),
    failureCode: boundedFilter.optional(),
    turnId: boundedFilter.optional(),
    requestId: boundedFilter.optional(),
    traceId: boundedFilter.optional(),
  })
  .strict();

export const sessionHistorySchema = z
  .discriminatedUnion('action', [historyListSchema, historyGetSchema])
  .superRefine((args, context) => {
    if (
      args.action === 'list' &&
      !args.range &&
      args.from &&
      args.to &&
      Date.parse(args.from) > Date.parse(args.to)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['from'],
        message: 'from must be before or equal to to',
      });
    }
  });

/** Frozen legacy-v1 history schema: no cursor, snapshot, or failure filters. */
export const legacySessionHistorySchema = z
  .discriminatedUnion('action', [
    historyListSchema.omit({
      cursor: true,
      snapshot: true,
      hasError: true,
      failureCode: true,
      turnId: true,
      requestId: true,
      traceId: true,
      stable: true,
    }),
    historyGetSchema.omit({
      cursor: true,
      snapshot: true,
      hasError: true,
      failureCode: true,
      turnId: true,
      requestId: true,
      traceId: true,
    }),
  ])
  .superRefine((args, context) => {
    if (
      args.action === 'list' &&
      !args.range &&
      args.from &&
      args.to &&
      Date.parse(args.from) > Date.parse(args.to)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['from'],
        message: 'from must be before or equal to to',
      });
    }
  });

export const LEGACY_SESSION_HISTORY_INPUT_SCHEMA: JsonSchema = (() => {
  const schema = JSON.parse(JSON.stringify(SESSION_HISTORY_INPUT_SCHEMA)) as JsonSchema & {
    oneOf: Array<{ properties?: Record<string, unknown> }>;
  };
  for (const variant of schema.oneOf) {
    for (const field of [
      'cursor',
      'snapshot',
      'hasError',
      'failureCode',
      'turnId',
      'requestId',
      'traceId',
      'stable',
    ]) {
      delete variant.properties?.[field];
    }
  }
  return schema;
})();

type ParsedHistoryArgs = z.input<typeof sessionHistorySchema>;

const historyRecordSchema = z.object({}).passthrough();
const nonNegativeInteger = z.number().int().min(0);
const historyDiagnosticSchema = z
  .object({
    source: z.string().min(1),
    code: z.string().min(1),
    message: z.string().min(1),
  })
  .passthrough();
const evidenceMetadataSchema = z
  .object({
    source: z.string().min(1),
    completeness: z.enum(['complete', 'partial', 'unavailable', 'redacted', 'expired']),
    asOf: z.string().optional(),
    retention: z.record(z.unknown()).optional(),
    warnings: z.array(historyDiagnosticSchema).optional(),
    errors: z.array(historyDiagnosticSchema).optional(),
  })
  .passthrough();
const historyMetaSchema = z
  .object({
    source: z.string().min(1),
    event_count: nonNegativeInteger,
    loaded_count: nonNegativeInteger.optional(),
    available_count: nonNegativeInteger.optional(),
    is_truncated: z.boolean(),
    source_chain: z.array(z.string()),
    warnings: z.array(historyDiagnosticSchema).optional(),
    errors: z.array(historyDiagnosticSchema).optional(),
    evidence: evidenceMetadataSchema.optional(),
  })
  .passthrough();
const historyListResponseSchema = z
  .object({
    success: z.literal(true),
    total: nonNegativeInteger,
    offset: nonNegativeInteger,
    limit: z.number().int().min(1).max(HISTORY_PAGE_MAX),
    sessions: z.array(historyRecordSchema).max(HISTORY_PAGE_MAX),
    _meta: z
      .object({
        evidence: evidenceMetadataSchema,
        nextCursor: z.string().optional(),
        snapshot: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
const historyGetResponseSchema = z
  .object({
    success: z.literal(true),
    total: nonNegativeInteger,
    offset: nonNegativeInteger,
    limit: z.number().int().min(1).max(HISTORY_PAGE_MAX),
    traces: z.array(historyRecordSchema).max(HISTORY_PAGE_MAX),
    _meta: historyMetaSchema,
  })
  .passthrough();

export function buildSessionHistoryPath(args: ParsedHistoryArgs): string {
  const projectId = encodeURIComponent(args.projectId);
  const params = new URLSearchParams();
  params.set('limit', String(args.limit));
  params.set('offset', String(args.offset));
  if (args.cursor) params.set('cursor', args.cursor);
  if (args.snapshot) params.set('snapshot', args.snapshot);

  if (args.action === 'get') {
    appendArray(params, 'types', args.types);
    appendValue(params, 'eventType', args.eventType);
    appendValue(params, 'spanId', args.spanId);
    if (args.hasError !== undefined) params.set('hasError', String(args.hasError));
    appendValue(params, 'failureCode', args.failureCode);
    appendValue(params, 'turnId', args.turnId);
    appendValue(params, 'requestId', args.requestId);
    appendValue(params, 'traceId', args.traceId);
    return `/api/projects/${projectId}/sessions/${encodeURIComponent(args.sessionId)}/traces?${params.toString()}`;
  }

  appendArray(params, 'status', args.status);
  appendArray(params, 'channel', args.channel);
  appendArray(params, 'agentName', args.agentName);
  appendArray(params, 'environment', args.environment);
  appendValue(params, 'disposition', args.disposition);
  appendValue(params, 'outcome', args.outcome);
  if (args.hasError !== undefined) params.set('hasError', String(args.hasError));
  appendValue(params, 'failureCode', args.failureCode);
  appendValue(params, 'turnId', args.turnId);
  appendValue(params, 'requestId', args.requestId);
  appendValue(params, 'traceId', args.traceId);
  appendValue(params, 'q', args.q);
  if (args.mine !== undefined) params.set('mine', String(args.mine));
  if (!args.range) appendValue(params, 'from', args.from);
  appendValue(params, 'to', args.to);
  appendValue(params, 'range', args.range);
  appendValue(params, 'sortBy', args.sortBy);
  appendValue(params, 'sortDir', args.sortDir);
  if (args.stable && !args.cursor && !args.snapshot) {
    params.set('snapshot', new Date().toISOString());
  }
  return `/api/projects/${projectId}/sessions?${params.toString()}`;
}

export async function sessionHistory(args: unknown, ctx: DebugContext): Promise<HistoryToolResult> {
  const parsed = sessionHistorySchema.parse(args);
  try {
    const response = await ctx.httpClient.getBoundedJson(
      resolveRuntimeOwnedPath(ctx.httpClient, buildSessionHistoryPath(parsed)),
      {
        timeoutMs: HISTORY_TIMEOUT_MS,
        maxResponseBytes: HISTORY_RESPONSE_MAX_BYTES,
      },
    );
    return createHistoryResult(normalizeHistoryResponse(parsed.action, response));
  } catch (error) {
    return createHistoryResult(normalizeHistoryFailure(error));
  }
}

function normalizeHistoryResponse(
  action: ParsedHistoryArgs['action'],
  response: BoundedHttpResult,
): HistoryEnvelope {
  if (response.status < 200 || response.status >= 300 || isUnsuccessfulBody(response.body)) {
    return normalizeHttpFailure(response);
  }

  const parsed =
    action === 'list'
      ? historyListResponseSchema.safeParse(response.body)
      : historyGetResponseSchema.safeParse(response.body);
  if (!parsed.success) {
    return historyError('MALFORMED_RESPONSE', 'Runtime returned a malformed history response.', {
      status: response.status,
    });
  }
  if (action === 'list') {
    const list = parsed.data as HistoryListResponse;
    const meta = asRecord(list._meta) ?? {};
    const evidence = isRecord(meta.evidence)
      ? normalizeEvidenceMetadata(meta.evidence, 'runtime.sessions', meta)
      : normalizeEvidenceMetadata(
          {
            source: 'runtime.sessions',
            completeness: meta.partial === true ? 'partial' : 'complete',
            ...(meta.snapshot ? { asOf: meta.snapshot } : {}),
          },
          'runtime.sessions',
          meta,
        );
    return {
      ...list,
      _meta: {
        ...meta,
        evidence,
      },
    };
  }
  const history = parsed.data as HistoryGetResponse;
  const meta = history._meta;
  const evidence =
    isRecord(meta.evidence) && typeof meta.evidence.source === 'string'
      ? normalizeEvidenceMetadata(meta.evidence, meta.source, meta)
      : normalizeEvidenceMetadata(
          {
            source: meta.source,
            completeness: meta.errors?.length ? 'partial' : 'complete',
            ...(meta.warnings?.length ? { warnings: meta.warnings } : {}),
            ...(meta.errors?.length ? { errors: meta.errors } : {}),
          },
          meta.source,
          meta,
        );
  return {
    ...history,
    _meta: {
      ...meta,
      evidence,
    },
  };
}

function normalizeEvidenceMetadata(
  raw: Record<string, unknown>,
  fallbackSource: string,
  meta: Record<string, unknown>,
): EvidenceMetadata {
  const counts = asRecord(raw.counts);
  const sourceChain = Array.isArray(raw.sourceChain)
    ? raw.sourceChain.filter((value): value is string => typeof value === 'string')
    : Array.isArray(meta.source_chain)
      ? meta.source_chain.filter((value): value is string => typeof value === 'string')
      : undefined;
  const completeness =
    raw.completeness === 'complete' ||
    raw.completeness === 'partial' ||
    raw.completeness === 'unavailable' ||
    raw.completeness === 'redacted' ||
    raw.completeness === 'expired'
      ? raw.completeness
      : raw.state === 'complete' ||
          raw.state === 'partial' ||
          raw.state === 'unavailable' ||
          raw.state === 'redacted' ||
          raw.state === 'expired'
        ? raw.state
        : 'complete';
  const availableCount =
    typeof raw.availableCount === 'number'
      ? raw.availableCount
      : typeof counts?.availableCount === 'number'
        ? counts.availableCount
        : typeof meta.available_count === 'number'
          ? meta.available_count
          : undefined;
  const returnedCount =
    typeof raw.returnedCount === 'number'
      ? raw.returnedCount
      : typeof counts?.loadedCount === 'number'
        ? counts.loadedCount
        : typeof meta.loaded_count === 'number'
          ? meta.loaded_count
          : undefined;
  const isTruncated =
    typeof raw.isTruncated === 'boolean'
      ? raw.isTruncated
      : typeof counts?.isTruncated === 'boolean'
        ? counts.isTruncated
        : typeof meta.is_truncated === 'boolean'
          ? meta.is_truncated
          : undefined;
  return {
    ...raw,
    source: typeof raw.source === 'string' ? raw.source : fallbackSource,
    completeness,
    state: completeness,
    ...(sourceChain?.length ? { sourceChain } : {}),
    ...(availableCount !== undefined ? { availableCount } : {}),
    ...(returnedCount !== undefined ? { returnedCount } : {}),
    ...(isTruncated !== undefined ? { isTruncated } : {}),
  } as EvidenceMetadata;
}

function normalizeHttpFailure(response: BoundedHttpResult): HistoryErrorEnvelope {
  const fallbackCode = `HTTP_${response.status}`;
  const fallbackMessage = response.statusText || 'Runtime history request failed.';
  const body = asRecord(response.body);
  const rawError = body?.error;
  if (typeof rawError === 'string') {
    return historyError(fallbackCode, rawError, { status: response.status });
  }
  const error = asRecord(rawError);
  return historyError(
    typeof error?.code === 'string' ? error.code : fallbackCode,
    typeof error?.message === 'string' ? error.message : fallbackMessage,
    { status: response.status },
  );
}

function normalizeHistoryFailure(error: unknown): HistoryErrorEnvelope {
  if (error instanceof HttpResponseDecodeError) {
    return historyError('MALFORMED_RESPONSE', 'Runtime returned malformed JSON.', {
      status: error.status,
    });
  }
  if (error instanceof ResponseSizeLimitError) {
    return historyError('RESPONSE_TOO_LARGE', 'Runtime history response exceeded 2 MiB.');
  }
  if (error instanceof FetchError) {
    const code = error.code === 'UNKNOWN' ? 'NETWORK_ERROR' : error.code;
    return historyError(code, transportMessage(code));
  }
  return historyError('NETWORK_ERROR', 'Runtime history request failed.');
}

function historyError(
  code: string,
  message: string,
  options: { status?: number } = {},
): HistoryErrorEnvelope {
  return {
    success: false,
    error: {
      ...(options.status !== undefined ? { status: options.status } : {}),
      code: safeDiagnosticText(code, 'NETWORK_ERROR', HISTORY_ERROR_CODE_MAX_CHARS),
      message: safeDiagnosticText(
        message,
        'Runtime history request failed.',
        HISTORY_ERROR_MESSAGE_MAX_CHARS,
      ),
    },
  };
}

function createHistoryResult(envelope: HistoryEnvelope): HistoryToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    ...(envelope.success ? {} : { isError: true }),
  };
}

function safeDiagnosticText(value: string, fallback: string, maxLength: number): string {
  try {
    const sanitized = sanitizeResponseBounded(value.slice(0, maxLength), {
      maxStringLength: maxLength,
    });
    return typeof sanitized === 'string' && sanitized.length > 0
      ? sanitized.slice(0, maxLength)
      : fallback;
  } catch {
    return fallback;
  }
}

function transportMessage(code: string): string {
  switch (code) {
    case 'TIMEOUT':
      return 'Runtime history request timed out.';
    case 'CONNECTION_REFUSED':
      return 'Runtime history connection was refused.';
    case 'DNS_LOOKUP_FAILED':
      return 'Runtime history host could not be resolved.';
    default:
      return 'Runtime history network request failed.';
  }
}

function isUnsuccessfulBody(value: unknown): boolean {
  return asRecord(value)?.success === false;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function appendArray(params: URLSearchParams, name: string, values?: string[]): void {
  if (values) params.set(name, values.join(','));
}

function appendValue(params: URLSearchParams, name: string, value?: string): void {
  if (value !== undefined) params.set(name, value);
}
