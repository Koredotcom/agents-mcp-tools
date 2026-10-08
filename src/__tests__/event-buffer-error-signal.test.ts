/**
 * ABLP-5737: live `debug_get_errors` must return what the historical path and
 * the event store count as errors. The live buffer checked only `data.error`,
 * `errorType` and `warning`, so an event flagged by `errorCode` (every
 * SECURE_INPUT failure) or by a top-level `has_error` was missing.
 */
import { describe, expect, it } from 'vitest';
import { EventBuffer } from '../client/event-buffer.js';
import type { TraceEventWithId } from '../types.js';
import { isTraceWarningEvent } from '../client/trace-error-signal.js';
import {
  readFailureVerdictRuleTable,
  resolvedVerdict,
} from './__fixtures__/failure-verdict-rule-table.js';

let seq = 0;
function event(
  type: string,
  data: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): TraceEventWithId {
  seq += 1;
  return {
    id: `evt-${seq}`,
    type,
    timestamp: new Date(Date.UTC(2026, 9, 2, 6, 6, seq)).toISOString(),
    sessionId: 'sess-1',
    data,
    ...extra,
  } as unknown as TraceEventWithId;
}

function bufferWith(events: TraceEventWithId[]): EventBuffer {
  const buffer = new EventBuffer();
  for (const e of events) buffer.push(e);
  return buffer;
}

describe('EventBuffer error classification', () => {
  const errorCodeOnly = event('secure_input_pause_failed_closed', { errorCode: 'pause_timeout' });
  const topLevelHasError = event(
    'secure_input_delivery_failed',
    { step: 'x' },
    { has_error: true },
  );
  const errorMessageOnly = event('tool_call', { errorMessage: 'HTTP 500' });
  const genericOnly = event('handoff', { reason: 'billing', code: 'routed', message: 'ok' });
  const legacyError = event('tool_call', { error: 'boom' });

  const all = [errorCodeOnly, topLevelHasError, errorMessageOnly, genericOnly, legacyError];

  it('getErrors returns events flagged by errorCode, errorMessage and top-level has_error', () => {
    const ids = bufferWith(all)
      .getErrors()
      .map((e) => e.id);
    expect(ids).toEqual(
      expect.arrayContaining([errorCodeOnly.id, topLevelHasError.id, errorMessageOnly.id]),
    );
    // Positive control: the legacy shape still counts.
    expect(ids).toContain(legacyError.id);
    // Generic fields never make an error (ABLP-4176).
    expect(ids).not.toContain(genericOnly.id);
  });

  it('search({ hasError }) uses the same rule in both directions', () => {
    const buffer = bufferWith(all);
    const withErrors = buffer.search({ hasError: true }).map((e) => e.id);
    const withoutErrors = buffer.search({ hasError: false }).map((e) => e.id);
    expect(withErrors.sort()).toEqual(
      [errorCodeOnly.id, topLevelHasError.id, errorMessageOnly.id, legacyError.id].sort(),
    );
    expect(withoutErrors).toEqual([genericOnly.id]);
  });
});

describe('handled conditions are not errors (ABLP-5747)', () => {
  const handled = event('agent_error_handled', { errorMessage: 'LLM failed, recovered' });
  const retry = event('tool_call_retry', { errorType: 'timeout' });
  const attempt = event('llm_call_attempt', { errorType: 'rate_limit' });
  const warning = event('warning', { errorCode: 'SET_CONTEXT_PLACEHOLDER_REJECTED' });
  const failure = event('secure_input_pause_failed_closed', { errorCode: 'pause_timeout' });
  const escalation = event('escalation', { reason: 'customer asked' });

  const buffer = bufferWith([handled, retry, attempt, warning, failure, escalation]);

  it('getErrors keeps failures, escalations and warnings, and drops the rest', () => {
    const ids = buffer.getErrors().map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining([failure.id, escalation.id, warning.id]));
    expect(ids).not.toContain(handled.id);
    expect(ids).not.toContain(retry.id);
    expect(ids).not.toContain(attempt.id);
  });

  it('search({ hasError }) applies the same rule', () => {
    const errorIds = buffer.search({ hasError: true }).map((e) => e.id);
    expect(errorIds).toEqual([failure.id]);
    const okIds = buffer.search({ hasError: false }).map((e) => e.id);
    expect(okIds).toEqual(
      expect.arrayContaining([handled.id, retry.id, attempt.id, warning.id, escalation.id]),
    );
  });
});

/**
 * ABLP-5772 UT-14 (FR-9) and UT-17 (FR-13): the live buffer judges every row of
 * the platform rule table with the platform rule, and a stored `isFailure`
 * wins over it.
 */
describe('EventBuffer over the platform rule table', () => {
  const { live } = readFailureVerdictRuleTable();
  const rows = live.map((row) => ({
    row,
    event: event(row.type, row.data ?? {}, {
      ...(row.hasError !== undefined ? { hasError: row.hasError } : {}),
      ...(row.has_error !== undefined ? { has_error: row.has_error } : {}),
      ...(row.error !== undefined ? { error: row.error } : {}),
      ...(row.isFailure !== undefined ? { isFailure: row.isFailure } : {}),
    }),
  }));
  const buffer = bufferWith(rows.map(({ event: e }) => e));

  it('search({ hasError: true }) holds exactly the rows the rule resolves as failures', () => {
    const failureIds = new Set(buffer.search({ hasError: true }).map((e) => e.id));
    for (const { row, event: e } of rows) {
      expect(failureIds.has(e.id), row.id).toBe(resolvedVerdict(row));
    }
  });

  it('search({ hasError: false }) is the exact complement', () => {
    const okIds = new Set(buffer.search({ hasError: false }).map((e) => e.id));
    for (const { row, event: e } of rows) {
      expect(okIds.has(e.id), row.id).toBe(!resolvedVerdict(row));
    }
  });

  it('getErrors lists the failures plus warnings, and nothing else from the table', () => {
    const listed = new Set(buffer.getErrors().map((e) => e.id));
    for (const { row, event: e } of rows) {
      expect(listed.has(e.id), row.id).toBe(resolvedVerdict(row) || isTraceWarningEvent(e));
    }
  });
});

describe('a stored isFailure wins in the live buffer (UT-17)', () => {
  const storedNonFailure = event(
    'tool_call',
    { errorCode: 'E' },
    { isFailure: false, has_error: 1 },
  );
  const storedFailure = event('tool_call', {}, { isFailure: true });
  const unverdicted = event('tool_call', { errorCode: 'E' });
  const escalation = event('escalation', { reason: 'customer asked' });
  const buffer = bufferWith([storedNonFailure, storedFailure, unverdicted, escalation]);

  it('uses the stored verdict when present and the live rule otherwise', () => {
    expect(
      buffer
        .search({ hasError: true })
        .map((e) => e.id)
        .sort(),
    ).toEqual([storedFailure.id, unverdicted.id].sort());
  });

  it('keeps escalations listed, as non-failures', () => {
    const ids = buffer.getErrors().map((e) => e.id);
    expect(ids).toContain(escalation.id);
    expect(ids).not.toContain(storedNonFailure.id);
    expect(buffer.search({ hasError: false }).map((e) => e.id)).toContain(escalation.id);
  });
});
