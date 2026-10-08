/**
 * ABLP-5747: `debug_get_errors` lists failures as errors, warnings as warnings,
 * and leaves out handled conditions and superseded LLM attempts — on both the
 * live and the historical path.
 */
import { describe, expect, it, vi } from 'vitest';
import { EventBuffer } from '../client/event-buffer.js';
import { FAILURE_RULE_VERSION } from '../client/failure-verdict.generated.js';
import { isTraceWarningEvent } from '../client/trace-error-signal.js';
import { getErrors } from '../tools/errors.js';
import type { DebugContext } from '../tools/index.js';
import type { TraceEventWithId } from '../types.js';
import {
  readFailureVerdictRuleTable,
  resolvedVerdict,
  type LiveFailureVerdictRow,
} from './__fixtures__/failure-verdict-rule-table.js';

function live(type: string, data: Record<string, unknown>) {
  return { id: `e-${type}`, type, timestamp: '2026-10-02T00:00:00.000Z', data };
}

const HISTORICAL = [
  live('error', { message: 'Model rate limit exceeded', code: 'MODEL_RATE_LIMITED' }),
  live('warning', { errorCode: 'W1' }),
  live('agent_error_handled', { errorMessage: 'recovered' }),
  live('llm_call_attempt', { errorType: 'rate_limit' }),
  live('escalation', { reason: 'customer asked' }),
  live('secure_input_pause_failed_closed', { errorCode: 'pause_timeout' }),
];

const requestedUrls: string[] = [];

function context(): DebugContext {
  return {
    sessionStore: { getActiveSessionId: () => 'sess-1' },
    traceStore: {
      // The live buffer already filters; getErrors only categorizes what it returns.
      getErrors: () => [
        live('error', { message: 'boom' }),
        live('warning', { errorCode: 'W1' }),
        live('escalation', { reason: 'x' }),
      ],
    },
    httpClient: {
      baseUrl: 'http://runtime.test',
      getBoundedJson: async (url: string) => {
        requestedUrls.push(url);
        // The durable hasError filter returns failures and escalations only.
        if (url.includes('hasError=true')) {
          return {
            status: 200,
            body: { success: true, traces: HISTORICAL.filter((e) => e.type !== 'warning') },
          };
        }
        if (url.includes('types=warning')) {
          return {
            status: 200,
            body: { success: true, traces: HISTORICAL.filter((e) => e.type === 'warning') },
          };
        }
        return { status: 404, body: { success: false } };
      },
    },
  } as unknown as DebugContext;
}

describe('debug_get_errors classification (ABLP-5747)', () => {
  it('live: a warning event is a warning, not an error', async () => {
    const result = JSON.parse(await getErrors({ includeWarnings: true }, context()));
    expect(result.summary).toMatchObject({ errorCount: 1, warningCount: 1, escalationCount: 1 });
  });

  it('historical: drops handled conditions and superseded attempts', async () => {
    const result = JSON.parse(
      await getErrors(
        { source: 'historical', projectId: 'p1', sessionId: 's1', includeWarnings: true },
        context(),
      ),
    );
    expect(result.success).toBe(true);
    expect(result.errors.map((e: { type: string }) => e.type).sort()).toEqual([
      'error',
      'secure_input_pause_failed_closed',
    ]);
    // Warnings come from their own read: the hasError filter no longer returns them.
    expect(result.warnings.map((e: { type: string }) => e.type)).toEqual(['warning']);
    expect(requestedUrls.some((url) => url.includes('types=warning'))).toBe(true);
    expect(result.escalations).toHaveLength(1);
  });

  it('historical: a hidden warning is not reported as an error', async () => {
    const result = JSON.parse(
      await getErrors(
        { source: 'historical', projectId: 'p1', sessionId: 's1', includeWarnings: false },
        context(),
      ),
    );
    expect(result.summary.errorCount).toBe(2);
    expect(result.warnings).toBeUndefined();
  });
});

/**
 * ABLP-5772 UT-14 (FR-9) and UT-17 (FR-13): `debug_get_errors` judges every row
 * of the platform rule table with the platform rule, prefers the stored
 * `isFailure` a durable read returns, keeps escalations listed as
 * non-failures, and reports a failure rule version mismatch.
 */
function traceFromRow(row: LiveFailureVerdictRow): Record<string, unknown> {
  return {
    id: row.id,
    type: row.type,
    timestamp: '2026-10-03T00:00:00.000Z',
    data: row.data ?? {},
    ...(row.hasError !== undefined ? { hasError: row.hasError } : {}),
    ...(row.has_error !== undefined ? { has_error: row.has_error } : {}),
    ...(row.error !== undefined ? { error: row.error } : {}),
    ...(row.isFailure !== undefined ? { isFailure: row.isFailure } : {}),
  };
}

function historicalContext(
  traces: Record<string, unknown>[],
  meta?: Record<string, unknown>,
): DebugContext {
  return {
    sessionStore: { getActiveSessionId: () => 'sess-1' },
    traceStore: { getErrors: () => [] },
    httpClient: {
      baseUrl: 'http://runtime.test',
      getBoundedJson: async (url: string) => ({
        status: 200,
        body: {
          success: true,
          // The test returns every row from the hasError read, so the
          // classification, not the Runtime filter, decides each verdict.
          traces: url.includes('hasError=true') ? traces : [],
          ...(meta ? { _meta: meta } : {}),
        },
      }),
    },
  } as unknown as DebugContext;
}

async function historicalErrors(ctx: DebugContext) {
  return JSON.parse(
    await getErrors(
      { source: 'historical', projectId: 'p1', sessionId: 's1', includeWarnings: true },
      ctx,
    ),
  );
}

function ids(entries: Array<{ id: string }> | undefined): string[] {
  return (entries ?? []).map((entry) => entry.id).sort();
}

describe('debug_get_errors over the platform rule table (UT-14)', () => {
  const { live } = readFailureVerdictRuleTable();

  it('historical: errors hold exactly the rows the rule resolves as failures', async () => {
    const result = await historicalErrors(historicalContext(live.map(traceFromRow)));
    expect(result.success).toBe(true);
    expect(ids(result.errors)).toEqual(
      live
        .filter(resolvedVerdict)
        .map((row) => row.id)
        .sort(),
    );
    for (const entry of result.errors as Array<{ isFailure: boolean }>) {
      expect(entry.isFailure).toBe(true);
    }
    // Every non-failure row is a warning, a labelled non-failure, or a handled
    // condition left out; none is counted as an error.
    for (const entry of [...(result.warnings ?? []), ...(result.nonFailures ?? [])]) {
      expect(entry.isFailure).toBe(false);
    }
  });

  it('live: errors hold exactly the rows the rule resolves as failures', async () => {
    const buffer = new EventBuffer();
    for (const row of live) {
      buffer.push({ ...traceFromRow(row), sessionId: 'sess-1' } as unknown as TraceEventWithId);
    }
    const ctx = {
      sessionStore: { getActiveSessionId: () => 'sess-1' },
      traceStore: { getErrors: () => buffer.getErrors() },
    } as unknown as DebugContext;
    const result = JSON.parse(await getErrors({ includeWarnings: true }, ctx));
    expect(ids(result.errors)).toEqual(
      live
        .filter(resolvedVerdict)
        .map((row) => row.id)
        .sort(),
    );
    expect(ids(result.warnings)).toEqual(
      live
        .filter(
          (row) => !resolvedVerdict(row) && isTraceWarningEvent({ type: row.type, data: row.data }),
        )
        .map((row) => row.id)
        .sort(),
    );
  });
});

describe('debug_get_errors prefers the stored isFailure (UT-17)', () => {
  const storedNonFailure = {
    id: 'probe',
    type: 'system.error',
    timestamp: '2026-10-03T00:00:00.000Z',
    has_error: 1,
    isFailure: false,
    data: { errorMessage: 'judged under an older rule' },
  };
  const storedFailure = {
    id: 'stored-failure',
    type: 'tool_call',
    timestamp: '2026-10-03T00:00:01.000Z',
    isFailure: true,
    data: {},
  };
  const unverdicted = {
    id: 'details-fallback',
    type: 'llm_call',
    timestamp: '2026-10-03T00:00:02.000Z',
    // An LLM-call event answered from the /details llm_metrics fallback: no
    // isFailure, so the live rule decides.
    data: { errorMessage: 'HTTP 500' },
  };
  const escalation = {
    id: 'escalation',
    type: 'escalation',
    timestamp: '2026-10-03T00:00:03.000Z',
    data: { reason: 'customer asked' },
  };

  it('a present isFailure wins, and the live rule decides when it is absent', async () => {
    const result = await historicalErrors(
      historicalContext([storedNonFailure, storedFailure, unverdicted, escalation]),
    );
    expect(ids(result.errors)).toEqual(['details-fallback', 'stored-failure']);
    // The stored non-failure is listed, labelled non-failure, not dropped.
    expect(result.nonFailures).toEqual([
      expect.objectContaining({ id: 'probe', isFailure: false }),
    ]);
  });

  it('escalations stay listed, as non-failures', async () => {
    const result = await historicalErrors(historicalContext([escalation]));
    expect(result.escalations).toEqual([
      expect.objectContaining({ id: 'escalation', isFailure: false }),
    ]);
    expect(result.summary.errorCount).toBe(0);
  });

  it('reports a failure rule version mismatch as an evidence warning', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const mismatch = await historicalErrors(
        historicalContext([storedFailure], { failureRuleVersion: FAILURE_RULE_VERSION + 1 }),
      );
      expect(mismatch.evidence.warnings).toEqual([
        expect.objectContaining({
          code: 'FAILURE_RULE_VERSION_MISMATCH',
          message: expect.stringContaining(`version ${FAILURE_RULE_VERSION + 1}`),
        }),
      ]);
      // A version mismatch does not make the evidence partial.
      expect(mismatch.evidence.completeness).toBe('complete');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('failure rule version'));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('adds no warning when the version matches or the Runtime sends none', async () => {
    const matching = await historicalErrors(
      historicalContext([storedFailure], { failureRuleVersion: FAILURE_RULE_VERSION }),
    );
    const prior = await historicalErrors(historicalContext([storedFailure], {}));
    expect(matching.evidence.warnings).toBeUndefined();
    expect(prior.evidence.warnings).toBeUndefined();
  });
});
