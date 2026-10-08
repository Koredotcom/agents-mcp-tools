/**
 * debug_get_errors Tool
 *
 * Get all errors and warnings from the session.
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';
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

  for (const event of events) {
    const formatted = {
      id: event.id,
      type: event.type,
      timestamp: event.timestamp,
      agentName: event.agentName,
      message: event.data.message || event.data.errorMessage || event.data.reason,
      errorType: event.data.errorType,
      stack: event.data.stack,
      context: event.data.context,
    };

    if (event.type === 'error') {
      errors.push(formatted);
    } else if (event.type === 'escalation') {
      escalations.push({
        ...formatted,
        priority: event.data.priority,
        reason: event.data.reason,
      });
    } else if (event.data.warning) {
      if (args.includeWarnings) {
        warnings.push(formatted);
      }
    } else {
      // Other error-like events
      errors.push(formatted);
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

  const events = Array.isArray(result.body.traces) ? result.body.traces : [];
  const errors: unknown[] = [];
  const warnings: unknown[] = [];
  const escalations: unknown[] = [];
  for (const rawEvent of events) {
    const event = asRecord(rawEvent);
    if (!event) continue;
    const data = asRecord(event.data) ?? {};
    const formatted = {
      id: event.id ?? event.eventId,
      type: event.type,
      timestamp: event.timestamp ?? event.eventTime,
      agentName: event.agentName,
      message: data.message ?? data.errorMessage ?? data.reason,
      errorType: data.errorType,
      stack: data.stack,
      context: data.context,
    };
    if (event.type === 'escalation') {
      escalations.push({ ...formatted, priority: data.priority, reason: data.reason });
    } else if (data.warning && args.includeWarnings) {
      warnings.push(formatted);
    } else {
      errors.push(formatted);
    }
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
    escalations,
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
