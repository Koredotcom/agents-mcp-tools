/**
 * debug_get_errors Tool
 *
 * Get all errors and warnings from the session.
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import {
  isNonFailureTraceType,
  isTraceWarningEvent,
  resolveTraceFailureEvent,
  type TraceFailureVerdictEvent,
} from '../client/trace-error-signal.js';
import {
  buildHistoricalTracesPath,
  makeEvidenceMetadata,
  makeRuntimeEvidenceMetadata,
  makeRuntimeFailureEvidence,
  readRuntimeBounded,
} from './historical-runtime.js';

export const getErrorsSchema = z.object({
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  includeWarnings: z.boolean().optional().default(true).describe('Include warning-level events'),
  projectId: z.string().optional().describe('Project ID required for historical Runtime reads'),
  source: z
    .enum(['live', 'historical'])
    .optional()
    .default('live')
    .describe(
      'Evidence source. live uses local buffers; historical uses persisted Runtime traces.',
    ),
});

export const legacyGetErrorsSchema = z.object({
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  includeWarnings: z.boolean().optional().default(true).describe('Include warning-level events'),
});

export type GetErrorsArgs = z.input<typeof getErrorsSchema>;

type ErrorEventCategory = 'error' | 'escalation' | 'warning' | 'handled' | 'non_failure';

/**
 * ABLP-5772 (FR-9, FR-13): one classification for the live and historical
 * paths. The platform failure rule decides what is an error, and a stored
 * `isFailure` from a durable read wins over the live rule. Escalations stay
 * listed as before. A non-failure the read returned anyway (for example a
 * `system.error` row whose stored verdict is false, matched by the Runtime's
 * outright-error `hasError` clause) is listed as a labelled non-failure;
 * handled conditions and superseded attempts without a stored verdict are
 * left out, as before.
 */
function classifyErrorEvent(event: TraceFailureVerdictEvent): ErrorEventCategory {
  if (event.type === 'escalation') return 'escalation';
  if (resolveTraceFailureEvent(event)) return 'error';
  if (isTraceWarningEvent(event)) return 'warning';
  if (typeof event.isFailure !== 'boolean' && isNonFailureTraceType(event.type)) return 'handled';
  return 'non_failure';
}

export async function getErrors(args: GetErrorsArgs, ctx: DebugContext): Promise<string> {
  if ((args.source ?? 'live') === 'historical') {
    return getHistoricalErrors(args, ctx);
  }

  // Use active session if not specified
  const sessionId = args.sessionId || ctx.sessionStore.getActiveSessionId();

  // Get errors from trace store
  const events = ctx.traceStore.getErrors(sessionId || undefined);

  // Categorize events
  const errors: unknown[] = [];
  const warnings: unknown[] = [];
  const escalations: unknown[] = [];
  const nonFailures: unknown[] = [];

  for (const event of events) {
    const isFailure = resolveTraceFailureEvent(event);
    const formatted = {
      id: event.id,
      type: event.type,
      timestamp: event.timestamp,
      agentName: event.agentName,
      message: event.data.message || event.data.errorMessage || event.data.reason,
      errorType: event.data.errorType,
      stack: event.data.stack,
      context: event.data.context,
      isFailure,
    };

    const category = classifyErrorEvent(event);
    if (category === 'error') {
      errors.push(formatted);
    } else if (category === 'escalation') {
      escalations.push({
        ...formatted,
        priority: event.data.priority,
        reason: event.data.reason,
      });
    } else if (category === 'warning') {
      if (args.includeWarnings) {
        warnings.push(formatted);
      }
    } else if (category === 'non_failure') {
      nonFailures.push(formatted);
    }
  }

  return JSON.stringify({
    success: true,
    sessionId: sessionId || 'all',
    summary: {
      totalIssues: errors.length + warnings.length + escalations.length,
      errorCount: errors.length,
      warningCount: warnings.length,
      escalationCount: escalations.length,
    },
    errors,
    warnings: args.includeWarnings ? warnings : undefined,
    escalations,
    ...(nonFailures.length > 0 ? { nonFailures } : {}),
  });
}

async function getHistoricalErrors(args: GetErrorsArgs, ctx: DebugContext): Promise<string> {
  if (!args.projectId || !args.sessionId) {
    return JSON.stringify({
      success: false,
      source: 'historical',
      error: 'projectId and sessionId are required for historical error reads.',
      evidence: makeEvidenceMetadata({
        source: 'runtime.traces',
        completeness: 'unavailable',
        errors: [
          {
            source: 'mcp-debug',
            code: 'HISTORICAL_TARGET_REQUIRED',
            message: 'A projectId and sessionId are required for historical error reads.',
          },
        ],
      }),
    });
  }
  const result = await readRuntimeBounded(
    ctx,
    buildHistoricalTracesPath(args.projectId, args.sessionId, {
      limit: 1000,
      offset: 0,
      hasError: true,
      source: 'durable',
    }),
  );
  if (!result.success) {
    const evidence = makeRuntimeFailureEvidence(result, 'runtime.traces');
    return JSON.stringify({ ...result, source: 'historical', ...(evidence ? { evidence } : {}) });
  }

  const events: unknown[] = Array.isArray(result.body.traces) ? [...result.body.traces] : [];
  // ABLP-5747: the durable hasError filter matches failures only, so warnings
  // need their own read when they are asked for.
  let warningsUnavailable = false;
  if (args.includeWarnings) {
    const warningResult = await readRuntimeBounded(
      ctx,
      buildHistoricalTracesPath(args.projectId, args.sessionId, {
        limit: 1000,
        offset: 0,
        types: 'warning',
        source: 'durable',
      }),
    );
    if (warningResult.success && Array.isArray(warningResult.body.traces)) {
      const seen = new Set(events.map((event) => asRecord(event)?.id).filter(Boolean));
      for (const warning of warningResult.body.traces) {
        const id = asRecord(warning)?.id;
        if (!id || !seen.has(id)) events.push(warning);
      }
    } else {
      warningsUnavailable = true;
    }
  }
  const errors: unknown[] = [];
  const warnings: unknown[] = [];
  const escalations: unknown[] = [];
  const nonFailures: unknown[] = [];
  for (const rawEvent of events) {
    const event = asRecord(rawEvent);
    if (!event) continue;
    const data = asRecord(event.data) ?? {};
    const verdictInput: TraceFailureVerdictEvent = {
      type: typeof event.type === 'string' ? event.type : '',
      data,
      hasError: event.hasError,
      has_error: event.has_error,
      error: event.error,
      isFailure: event.isFailure,
    };
    const formatted = {
      id: event.id ?? event.eventId,
      type: event.type,
      timestamp: event.timestamp ?? event.eventTime,
      agentName: event.agentName,
      message: data.message ?? data.errorMessage ?? data.reason,
      errorType: data.errorType,
      stack: data.stack,
      context: data.context,
      // FR-13: the stored verdict when the Runtime returned one, else the rule.
      isFailure: resolveTraceFailureEvent(verdictInput),
    };
    const category = classifyErrorEvent(verdictInput);
    if (category === 'escalation') {
      escalations.push({ ...formatted, priority: data.priority, reason: data.reason });
    } else if (category === 'error') {
      errors.push(formatted);
    } else if (category === 'warning') {
      // ABLP-5747: a warning is a warning whether or not warnings are shown.
      if (args.includeWarnings) warnings.push(formatted);
    } else if (category === 'non_failure') {
      nonFailures.push(formatted);
    }
    // 'handled': handled conditions and superseded attempts are not errors.
  }
  const runtimeMeta = asRecord(result.body._meta);
  return JSON.stringify({
    success: true,
    source: 'historical',
    sessionId: args.sessionId,
    summary: {
      totalIssues: errors.length + warnings.length + escalations.length,
      errorCount: errors.length,
      warningCount: warnings.length,
      escalationCount: escalations.length,
    },
    errors,
    warnings: args.includeWarnings ? warnings : undefined,
    ...(warningsUnavailable ? { warningsUnavailable: true } : {}),
    escalations,
    ...(nonFailures.length > 0 ? { nonFailures } : {}),
    evidence: makeRuntimeEvidenceMetadata({
      body: result.body,
      fallbackSource: 'runtime.traces',
      eventCount: events.length,
      returnedCount: events.length,
      isTruncated: runtimeMeta?.is_truncated === true,
      sourceChain: ['clickhouse_platform_events'],
    }),
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
