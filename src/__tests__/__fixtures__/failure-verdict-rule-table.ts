/**
 * ABLP-5772 UT-14: reads mcp-debug's generated copy of the platform failure
 * rule table (`failure-verdict-rule-table.generated.json`, written by
 * `scripts/generate-failure-verdict.mjs` and covered by `failure-verdict:check`).
 * mcp-debug has no workspace dependencies, so it cannot read the shared-kernel
 * fixture directly.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface LiveFailureVerdictRow {
  id: string;
  type: string;
  data?: Record<string, unknown>;
  hasError?: unknown;
  has_error?: unknown;
  error?: unknown;
  isFailure?: boolean;
  /** The live-predicate verdict (FR-1). */
  expected: boolean;
  /** The resolved verdict when the row carries a stored `isFailure` (FR-13). */
  resolved?: boolean;
}

interface FailureVerdictRuleTable {
  live: LiveFailureVerdictRow[];
}

export function readFailureVerdictRuleTable(): FailureVerdictRuleTable {
  const path = fileURLToPath(
    new URL('./failure-verdict-rule-table.generated.json', import.meta.url),
  );
  const table = JSON.parse(readFileSync(path, 'utf8')) as FailureVerdictRuleTable;
  if (!Array.isArray(table.live) || table.live.length === 0) {
    throw new Error(`No live rows in ${path}`);
  }
  return table;
}

/** The verdict a consumer that prefers the stored `isFailure` must reach. */
export function resolvedVerdict(row: LiveFailureVerdictRow): boolean {
  return row.resolved ?? row.expected;
}
