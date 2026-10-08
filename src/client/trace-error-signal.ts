/**
 * ABLP-5737: decides whether a live trace event is an error, the same way the
 * platform event store does (`extractErrorFields` in `@abl/eventstore`, mirrored
 * for Studio as `hasTraceErrorSignal` in `@agent-platform/shared-kernel`). This
 * package is published standalone, so it keeps its own copy; the matrix in
 * `trace-error-signal.test.ts` pins it to the event store's verdicts.
 *
 * Only error-named fields make an error. Generic `reason`, `code`, `detail` and
 * `message` fields never do.
 *
 * ABLP-5772 (FR-1, FR-2, FR-13): the failure predicate below is the platform
 * failure rule's live predicate. Its type lists come from the generated
 * `failure-verdict.generated.ts` (checked by `failure-verdict:check`). The rule
 * order and the condition-blocked delegate check are hand-written here (this
 * package cannot depend on shared-kernel); the consumer tests run them over the
 * generated copy of the platform rule-table fixture, whose delegate rows cover
 * the `toolName`/`tool` keys and the `delegate_to_`/`__delegate__` names.
 */
import {
  ALWAYS_FAILURE_PLATFORM_EVENT_TYPES,
  ALWAYS_FAILURE_TRACE_TYPES,
  HANDLED_ERROR_PLATFORM_EVENT_TYPES,
  HANDLED_ERROR_TRACE_TYPES,
  NON_FAILURE_RUNTIME_TRACE_TYPES,
} from './failure-verdict.generated.js';

const OBJECT_OBJECT = '[object Object]';

function isCleanString(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed !== OBJECT_OBJECT;
}

function hasMessage(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return isCleanString(value);
  if (value instanceof Error) return isCleanString(value.message) || isCleanString(value.name);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (
      isCleanString(obj.message) ||
      isCleanString(obj.error_message) ||
      isCleanString(obj.errorMessage) ||
      isCleanString(obj.detail)
    ) {
      return true;
    }
    try {
      const json = JSON.stringify(value);
      return Boolean(json) && json !== '{}' && json !== 'null';
    } catch {
      return false;
    }
  }
  return isCleanString(String(value));
}

function hasTypeOnErrorField(value: unknown): boolean {
  if (value == null) return false;
  if (value instanceof Error) {
    return isCleanString(value.name) || isCleanString(value.constructor?.name);
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return (
      isCleanString(obj.type) ||
      isCleanString(obj.error_type) ||
      isCleanString(obj.errorType) ||
      isCleanString(obj.code) ||
      isCleanString(obj.name)
    );
  }
  return false;
}

/** True when the payload carries an error-named field with a usable value. */
export function hasTraceErrorSignal(data: Record<string, unknown> | null | undefined): boolean {
  if (!data) return false;
  return (
    hasMessage(data.error_message) ||
    hasMessage(data.errorMessage) ||
    hasMessage(data.error) ||
    isCleanString(data.error_type) ||
    isCleanString(data.errorType) ||
    isCleanString(data.errorCode) ||
    isCleanString(data.error_code) ||
    hasTypeOnErrorField(data.error)
  );
}

/** The fields of a trace event the failure rule reads. */
export interface TraceFailureVerdictEvent {
  type: string;
  data?: Record<string, unknown> | null;
  hasError?: unknown;
  has_error?: unknown;
  error?: unknown;
  /** The stored per-event verdict a durable Runtime read returns (FR-13). */
  isFailure?: unknown;
}

function isDelegateToolName(toolName: string): boolean {
  return toolName === '__delegate__' || toolName.startsWith('delegate_to_');
}

/**
 * A delegate tool call skipped because its condition was not met. It is not an
 * operational failure; the Runtime write path keeps `has_error = 0` for it.
 */
function isConditionBlockedDelegateData(data: Record<string, unknown>): boolean {
  const candidate = data.toolName ?? data.tool ?? data.name;
  const toolName = typeof candidate === 'string' ? candidate : '';
  return (
    isDelegateToolName(toolName) &&
    data.outcome === 'condition_not_met' &&
    data.executionSkipped === true &&
    data.operationalFailure === false
  );
}

/**
 * True when the type is never a failure, whatever the payload carries: a
 * handled or recovered condition (either vocabulary), a superseded provider
 * attempt or a `warning`.
 */
export function isNonFailureTraceType(type: string): boolean {
  return (
    NON_FAILURE_RUNTIME_TRACE_TYPES.includes(type) ||
    HANDLED_ERROR_TRACE_TYPES.includes(type) ||
    HANDLED_ERROR_PLATFORM_EVENT_TYPES.includes(type)
  );
}

/**
 * A trace event that is a real failure, judged from its own fields. The rules
 * apply in order (ABLP-5772 live rule table):
 *
 * 1. a non-failure runtime trace type (`llm_call_attempt`, `warning`) → false;
 * 2. a handled error type, in either vocabulary → false;
 * 3. a condition-blocked delegate tool call → false;
 * 4. an always-failure type, in either vocabulary → true;
 * 5. a top-level `hasError`/`has_error` (`true` or `1`)/`error === true` flag,
 *    `data.has_error === true`, or an error-named payload field → true;
 * 6. otherwise false.
 */
export function isTraceFailureEvent(event: TraceFailureVerdictEvent): boolean {
  const { type } = event;
  if (isNonFailureTraceType(type)) return false;
  const data = event.data ?? {};
  if (type === 'tool_call' && isConditionBlockedDelegateData(data)) return false;
  if (
    ALWAYS_FAILURE_TRACE_TYPES.includes(type) ||
    ALWAYS_FAILURE_PLATFORM_EVENT_TYPES.includes(type)
  ) {
    return true;
  }
  return (
    event.hasError === true ||
    event.has_error === true ||
    event.has_error === 1 ||
    event.error === true ||
    data.has_error === true ||
    hasTraceErrorSignal(data)
  );
}

/**
 * The stored verdict when the event carries one (a durable Runtime read,
 * FR-13), otherwise the live predicate. Older Runtimes send no `isFailure`, so
 * their events are judged here with the generated rule.
 */
export function resolveTraceFailureEvent(event: TraceFailureVerdictEvent): boolean {
  return typeof event.isFailure === 'boolean' ? event.isFailure : isTraceFailureEvent(event);
}

/** A warning, whether emitted as a `warning` event or flagged with `data.warning`. */
export function isTraceWarningEvent(event: {
  type: string;
  data?: Record<string, unknown> | null;
}): boolean {
  return event.type === 'warning' || Boolean(event.data?.warning);
}
