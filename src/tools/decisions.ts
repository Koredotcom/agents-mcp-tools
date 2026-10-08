/**
 * debug_explain_decision Tool
 *
 * Get explanation of a decision with surrounding context.
 * Prefers richer decisionLog data when available, falls back to trace events.
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { TraceEventWithId, DecisionLogEntry } from '../types.js';
import {
  buildHistoricalTracesPath,
  makeEvidenceMetadata,
  makeRuntimeEvidenceMetadata,
  makeRuntimeFailureEvidence,
  readRuntimeBounded,
} from './historical-runtime.js';

export const explainDecisionSchema = z.object({
  eventId: z.string().optional().describe('Specific event ID to explain'),
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  lastN: z.number().optional().default(5).describe('Number of recent decision entries to return'),
  turn: z.number().optional().describe('Get all decisions for a specific conversation turn'),
  type: z
    .string()
    .optional()
    .describe('Filter by decision type (handoff, completion, gather_extraction, etc.)'),
  projectId: z.string().optional().describe('Project ID required for historical Runtime reads'),
  source: z
    .enum(['live', 'historical'])
    .optional()
    .default('live')
    .describe('Evidence source. live uses local logs; historical reads persisted decision traces.'),
});

export const legacyExplainDecisionSchema = z.object({
  eventId: z.string().optional().describe('Specific event ID to explain'),
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  lastN: z.number().optional().default(5).describe('Number of recent decision entries to return'),
  turn: z.number().optional().describe('Get all decisions for a specific conversation turn'),
  type: z
    .string()
    .optional()
    .describe('Filter by decision type (handoff, completion, gather_extraction, etc.)'),
});

export type ExplainDecisionArgs = z.input<typeof explainDecisionSchema>;

export async function explainDecision(
  args: ExplainDecisionArgs,
  ctx: DebugContext,
): Promise<string> {
  if ((args.source ?? 'live') === 'historical') {
    return explainHistoricalDecision(args, ctx);
  }

  const { eventId, lastN = 5 } = args;

  // Use active session if not specified
  const sessionId = args.sessionId || ctx.sessionStore.getActiveSessionId();

  if (!sessionId && !eventId) {
    return JSON.stringify({
      success: false,
      error:
        'No session specified and no active session. Load an agent first, or provide an eventId.',
    });
  }

  // If specific event ID provided, get that event (always use trace path)
  if (eventId) {
    const event = ctx.traceStore.getById(eventId);
    if (!event) {
      return JSON.stringify({
        success: false,
        error: `Event not found: ${eventId}`,
      });
    }
    return JSON.stringify({
      success: true,
      explanation: explainEvent(event, ctx),
    });
  }

  // Check for decision log (richer data from runtime)
  const decisionLog = sessionId ? ctx.sessionStore.getDecisionLog(sessionId) : [];

  if (decisionLog.length > 0) {
    return explainFromDecisionLog(decisionLog, args, sessionId!);
  }

  // Fall back to trace events
  return explainFromTraceEvents(ctx, sessionId!, lastN);
}

async function explainHistoricalDecision(
  args: ExplainDecisionArgs,
  ctx: DebugContext,
): Promise<string> {
  if (!args.projectId || !args.sessionId) {
    return JSON.stringify({
      success: false,
      source: 'historical',
      error: 'projectId and sessionId are required for historical decision reads.',
      evidence: makeEvidenceMetadata({
        source: 'runtime.traces',
        completeness: 'unavailable',
        errors: [
          {
            source: 'mcp-debug',
            code: 'HISTORICAL_TARGET_REQUIRED',
            message: 'A projectId and sessionId are required for historical decision reads.',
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
      types:
        'decision,constraint_check,flow_transition,handoff,escalation,delegate_start,routing_surface,availability_refused',
      source: 'durable',
    }),
  );
  if (!result.success) {
    const evidence = makeRuntimeFailureEvidence(result, 'runtime.traces');
    return JSON.stringify({ ...result, source: 'historical', ...(evidence ? { evidence } : {}) });
  }
  let events = (Array.isArray(result.body.traces) ? result.body.traces : []).filter(isRecord);
  if (args.type) {
    events = events.filter(
      (event) => event.type === args.type || asRecord(event.data)?.type === args.type,
    );
  }
  if (args.turn !== undefined) {
    events = events.filter((event) => {
      const data = asRecord(event.data);
      return data?.turn === args.turn || data?.turnNumber === args.turn;
    });
  }
  const explanations = events
    .slice(0, Math.max(1, Math.trunc(args.lastN ?? 5)))
    .map((event) => explainEvent(event as unknown as TraceEventWithId, ctx));
  return JSON.stringify({
    success: true,
    source: 'historical',
    sessionId: args.sessionId,
    count: explanations.length,
    explanations,
    evidence: makeRuntimeEvidenceMetadata({
      body: result.body,
      fallbackSource: 'runtime.traces',
      eventCount: events.length,
      returnedCount: explanations.length,
      isTruncated: asRecord(result.body._meta)?.is_truncated === true,
      sourceChain: ['clickhouse_platform_events'],
    }),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

// =============================================================================
// DECISION LOG PATH (preferred when available)
// =============================================================================

function explainFromDecisionLog(
  decisionLog: DecisionLogEntry[],
  args: ExplainDecisionArgs,
  sessionId: string,
): string {
  const { lastN = 5, turn, type } = args;

  // Filter by turn
  if (turn !== undefined) {
    const turnEntries = decisionLog.filter((e) => e.turn === turn);
    if (turnEntries.length === 0) {
      return JSON.stringify({
        success: true,
        sessionId,
        turn,
        entries: [],
        message: `No decisions found for turn ${turn}.`,
      });
    }
    return JSON.stringify({
      success: true,
      sessionId,
      turn,
      count: turnEntries.length,
      entries: turnEntries.map(formatDecisionEntry),
      causalChain: buildCausalChain(turnEntries),
    });
  }

  // Filter by type
  if (type) {
    const typeEntries = decisionLog.filter((e) => e.type === type);
    return JSON.stringify({
      success: true,
      sessionId,
      type,
      count: typeEntries.length,
      entries: typeEntries.slice(-lastN).map(formatDecisionEntry),
    });
  }

  // Default: return last N entries grouped by turn
  const recentEntries = decisionLog.slice(-lastN);
  const grouped = groupByTurn(recentEntries);

  return JSON.stringify({
    success: true,
    sessionId,
    count: recentEntries.length,
    totalDecisions: decisionLog.length,
    byTurn: grouped,
  });
}

/**
 * Format a single decision log entry, picking relevant fields
 */
function formatDecisionEntry(entry: DecisionLogEntry): Record<string, unknown> {
  const result: Record<string, unknown> = {
    turn: entry.turn,
    timestamp: entry.timestamp,
    type: entry.type,
    outcome: entry.outcome,
    matched: entry.matched,
  };

  if (entry.condition !== undefined) result.condition = entry.condition;
  if (entry.trigger !== undefined) result.trigger = entry.trigger;
  if (entry.candidates !== undefined) result.candidates = entry.candidates;
  if (entry.selectedReason !== undefined) result.selectedReason = entry.selectedReason;
  if (entry.field !== undefined) result.field = entry.field;
  if (entry.violation !== undefined) result.violation = entry.violation;
  if (entry.oldValue !== undefined) result.oldValue = entry.oldValue;
  if (entry.newValue !== undefined) result.newValue = entry.newValue;
  if (entry.source !== undefined) result.source = entry.source;

  return result;
}

/**
 * Group decision entries by turn number
 */
function groupByTurn(entries: DecisionLogEntry[]): Record<number, Record<string, unknown>[]> {
  const groups: Record<number, Record<string, unknown>[]> = {};
  for (const entry of entries) {
    if (!groups[entry.turn]) {
      groups[entry.turn] = [];
    }
    groups[entry.turn].push(formatDecisionEntry(entry));
  }
  return groups;
}

/**
 * Build a human-readable causal chain from entries in a turn
 */
function buildCausalChain(entries: DecisionLogEntry[]): string[] {
  const sorted = [...entries].sort((a, b) => a.timestamp - b.timestamp);
  return sorted.map((entry, i) => {
    const prefix = i === 0 ? 'START' : `STEP ${i}`;
    const matchStr = entry.matched ? 'MATCHED' : 'NOT MATCHED';
    return `${prefix}: [${entry.type}] ${entry.outcome} (${matchStr})`;
  });
}

// =============================================================================
// TRACE EVENT PATH (fallback)
// =============================================================================

function explainFromTraceEvents(ctx: DebugContext, sessionId: string, lastN: number): string {
  const decisionTypes = [
    'decision',
    'constraint_check',
    'flow_transition',
    'handoff',
    'escalation',
    'delegate_start',
    // ENABLED_WHEN route availability: routes offered/withheld and refusals.
    'routing_surface',
    'availability_refused',
  ];
  const events = ctx.traceStore.getBySession(sessionId, undefined, decisionTypes as any);

  if (events.length === 0) {
    return JSON.stringify({
      success: true,
      sessionId,
      explanations: [],
      message: 'No decision events found. Send messages to the agent to generate decisions.',
    });
  }

  // Get the most recent N decisions
  const recentDecisions = events.slice(0, lastN);
  const explanations = recentDecisions.map((event) => explainEvent(event, ctx));

  return JSON.stringify({
    success: true,
    sessionId,
    count: explanations.length,
    explanations,
  });
}

// =============================================================================
// TRACE EVENT EXPLANATION HELPERS
// =============================================================================

/**
 * Generate explanation for a single event
 */
function explainEvent(event: TraceEventWithId, ctx: DebugContext): Record<string, unknown> {
  const base = {
    eventId: event.id,
    eventType: event.type,
    timestamp: event.timestamp,
    agentName: event.agentName,
  };

  switch (event.type) {
    case 'decision':
      return {
        ...base,
        summary: `Decision made: ${event.data.decision || 'unknown'}`,
        decision: event.data.decision,
        reason: event.data.reason,
        options: event.data.options,
        selectedOption: event.data.selectedOption,
        confidence: event.data.confidence,
        context: getContextForEvent(event, ctx),
      };

    case 'constraint_check': {
      const passed = event.data.passed ?? event.data.result;
      return {
        ...base,
        summary: `Constraint "${event.data.constraint || event.data.condition}" ${passed ? 'passed' : 'FAILED'}`,
        constraint: event.data.constraint || event.data.condition,
        passed,
        expression: event.data.expression,
        actualValue: event.data.actualValue,
        expectedValue: event.data.expectedValue,
        message: event.data.message,
        context: getContextForEvent(event, ctx),
      };
    }

    case 'flow_transition':
      return {
        ...base,
        summary: `Flow transition: ${event.data.from || 'start'} -> ${event.data.to}`,
        fromStep: event.data.from,
        toStep: event.data.to,
        trigger: event.data.trigger,
        condition: event.data.condition,
        context: getContextForEvent(event, ctx),
      };

    case 'handoff': {
      const handoffTarget = event.data.to || event.data.target;
      return {
        ...base,
        summary: `Handoff to: ${handoffTarget}`,
        target: handoffTarget,
        reason: event.data.reason,
        returnExpected: event.data.returnExpected,
        context: event.data.context,
        precedingEvents: getContextForEvent(event, ctx),
      };
    }

    case 'escalation':
      return {
        ...base,
        summary: `Escalation (${event.data.priority}): ${event.data.reason}`,
        reason: event.data.reason,
        priority: event.data.priority,
        context: event.data.context,
        precedingEvents: getContextForEvent(event, ctx),
      };

    case 'delegate_start':
      return {
        ...base,
        summary: `Delegating to agent: ${event.data.agent}`,
        targetAgent: event.data.agent,
        input: event.data.input,
        useResult: event.data.useResult,
        context: getContextForEvent(event, ctx),
      };

    case 'routing_surface': {
      const offered = (event.data.offered ?? {}) as { handoffs?: string[]; delegates?: string[] };
      const withheld = Array.isArray(event.data.withheld)
        ? (event.data.withheld as Array<{ target?: string; reason?: string; condition?: string }>)
        : [];
      const names = [...(offered.handoffs ?? []), ...(offered.delegates ?? [])];
      return {
        ...base,
        summary: `Routes offered: ${names.length > 0 ? names.join(', ') : 'none'}${
          withheld.length > 0
            ? `; withheld: ${withheld.map((w) => `${w.target} (${w.reason})`).join(', ')}`
            : ''
        }`,
        offered,
        withheld,
      };
    }

    case 'availability_refused':
      return {
        ...base,
        summary: `Route to ${event.data.target} refused (${event.data.reason}); failure policy: ${event.data.failurePolicy}`,
        target: event.data.target,
        section: event.data.section,
        route: event.data.route,
        reason: event.data.reason,
        entries: event.data.entries,
        failurePolicy: event.data.failurePolicy,
        context: getContextForEvent(event, ctx),
      };

    default:
      return {
        ...base,
        summary: `Event: ${event.type}`,
        data: event.data,
        context: getContextForEvent(event, ctx),
      };
  }
}

/**
 * Get preceding events for context
 */
function getContextForEvent(event: TraceEventWithId, ctx: DebugContext): unknown[] {
  // Get events from the same span or parent span
  const spanEvents = event.spanId ? ctx.traceStore.getBySpan(event.spanId) : [];

  // Filter to events before this one
  const eventTime = new Date(event.timestamp).getTime();
  const precedingEvents = spanEvents
    .filter((e) => new Date(e.timestamp).getTime() < eventTime)
    .slice(-5) // Last 5 preceding events
    .map((e) => ({
      type: e.type,
      timestamp: e.timestamp,
      summary: getEventSummary(e),
    }));

  return precedingEvents;
}

/**
 * Get a brief summary of an event
 */
function getEventSummary(event: TraceEventWithId): string {
  switch (event.type) {
    case 'llm_call':
      return `LLM call (${event.data.model || 'unknown'})`;
    case 'tool_call':
      return `Tool: ${event.data.tool || event.data.toolName}`;
    case 'agent_enter':
      return `Entered agent: ${event.agentName || event.data.agentName}`;
    case 'flow_step_enter':
      return `Entered step: ${event.data.step || event.data.stepName}`;
    case 'dsl_collect':
      return `Collecting: ${(event.data.fields as string[])?.join(', ') || 'fields'}`;
    case 'dsl_prompt':
      return `Prompt: ${(event.data.prompt as string)?.substring(0, 50) || 'sent'}...`;
    case 'dsl_respond':
      return `Response: ${(event.data.message as string)?.substring(0, 50) || 'sent'}...`;
    default:
      return event.type;
  }
}
