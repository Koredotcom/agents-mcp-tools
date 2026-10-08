/**
 * ABLP-5737: pins this package's copy of the error rule to the event store's
 * verdicts (`extractErrorFields(data).has_error`), captured for the same payload
 * matrix as the runtime parity test `trace-error-signal-parity.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  hasTraceErrorSignal,
  isTraceFailureEvent,
  resolveTraceFailureEvent,
} from '../client/trace-error-signal.js';
import { analyzeTraces } from '../tools/analysis.js';
import type { TraceEventWithId } from '../types.js';
import {
  readFailureVerdictRuleTable,
  resolvedVerdict,
} from './__fixtures__/failure-verdict-rule-table.js';

const EVENT_STORE_VERDICTS: Array<[string, Record<string, unknown> | null, boolean]> = [
  ['null payload', null, false],
  ['empty payload', {}, false],
  ['error string', { error: 'boom' }, true],
  ['blank error string', { error: '   ' }, false],
  ['[object Object] error string', { error: '[object Object]' }, false],
  ['error object with message', { error: { message: 'boom' } }, true],
  ['error object with code only', { error: { code: 'E_TIMEOUT' } }, true],
  ['empty error object', { error: {} }, false],
  ['null error', { error: null }, false],
  ['Error instance', { error: new Error('boom') }, true],
  ['errorMessage', { errorMessage: 'boom' }, true],
  ['error_message', { error_message: 'boom' }, true],
  ['errorType', { errorType: 'Timeout' }, true],
  ['error_type', { error_type: 'Timeout' }, true],
  ['errorCode', { errorCode: 'pause_timeout' }, true],
  ['error_code', { error_code: 'E1' }, true],
  ['blank errorCode', { errorCode: '' }, false],
  ['reason only', { reason: 'x' }, false],
  ['code only', { code: 'luhn_failed' }, false],
  ['message only', { message: 'm' }, false],
  ['detail only', { detail: 'd' }, false],
  ['data.has_error only', { has_error: true }, false],
  ['numeric errorCode', { errorCode: 42 }, false],
];

describe('hasTraceErrorSignal matches the event store', () => {
  it.each(EVENT_STORE_VERDICTS)('%s', (_label, data, expected) => {
    expect(hasTraceErrorSignal(data)).toBe(expected);
  });
});

/**
 * ABLP-5772 UT-6/UT-14 (FR-1, FR-2, FR-9): the predicate composed from the
 * generated lists agrees with the platform live predicate on every row of the
 * shared rule table, and so does session analysis.
 */
describe('the composed failure predicate matches the platform rule table', () => {
  const { live } = readFailureVerdictRuleTable();

  it.each(live.map((row) => [row.id, row] as const))('%s live verdict', (_id, row) => {
    expect(isTraceFailureEvent(row)).toBe(row.expected);
  });

  it.each(live.map((row) => [row.id, row] as const))('%s resolved verdict', (_id, row) => {
    expect(resolveTraceFailureEvent(row)).toBe(resolvedVerdict(row));
  });

  it('session analysis counts exactly the resolved failures, stored verdicts included', () => {
    const traces = live.map(
      (row, index) =>
        ({
          ...row,
          id: row.id,
          sessionId: 'sess-1',
          timestamp: new Date(Date.UTC(2026, 9, 3, 0, 0, index)),
          data: row.data ?? {},
        }) as unknown as TraceEventWithId,
    );
    const expectedFailures = live.filter((row) => resolvedVerdict(row)).length;
    // Positive control: some rows carry a stored verdict that differs from the live rule.
    expect(live.some((row) => row.isFailure !== undefined && row.isFailure !== row.expected)).toBe(
      true,
    );
    // Positive control: the table has failures and non-failures.
    expect(expectedFailures).toBeGreaterThan(0);
    expect(expectedFailures).toBeLessThan(traces.length);
    expect(analyzeTraces(traces).summary.errors).toBe(expectedFailures);
  });
});
