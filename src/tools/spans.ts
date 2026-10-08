/**
 * debug_get_span_tree Tool
 *
 * Get hierarchical span tree for execution flow visualization.
 */

import { z } from 'zod';
import type { DebugContext } from './index.js';
import { SpanBuilder } from '../store/span-builder.js';
import {
  buildHistoricalTracesPath,
  makeEvidenceMetadata,
  makeRuntimeEvidenceMetadata,
  makeRuntimeFailureEvidence,
  readRuntimeBounded,
} from './historical-runtime.js';

export const getSpanTreeSchema = z.object({
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  projectId: z.string().optional().describe('Project ID required for historical Runtime reads'),
  source: z
    .enum(['live', 'historical'])
    .optional()
    .default('live')
    .describe('Evidence source. live uses local buffers; historical reads persisted traces.'),
  flat: z
    .boolean()
    .optional()
    .default(false)
    .describe('Return as flat list with depth info instead of tree'),
});

export const legacyGetSpanTreeSchema = z.object({
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  flat: z
    .boolean()
    .optional()
    .default(false)
    .describe('Return as flat list with depth info instead of tree'),
});

export type GetSpanTreeArgs = z.input<typeof getSpanTreeSchema>;

export async function getSpanTree(args: GetSpanTreeArgs, ctx: DebugContext): Promise<string> {
  if ((args.source ?? 'live') === 'historical') {
    return getHistoricalSpanTree(args, ctx);
  }

  // Use active session if not specified
  const sessionId = args.sessionId || ctx.sessionStore.getActiveSessionId();

  if (!sessionId) {
    return JSON.stringify({
      success: false,
      error: 'No session specified and no active session. Load an agent first.',
    });
  }

  // Get events for the session
  const events = ctx.traceStore.getBySession(sessionId);

  if (events.length === 0) {
    return JSON.stringify({
      success: true,
      sessionId,
      tree: [],
      stats: {
        totalSpans: 0,
        maxDepth: 0,
        totalDurationMs: 0,
        byType: {},
      },
      message: 'No trace events yet. Send a message to the agent to generate traces.',
    });
  }

  // Build the span tree
  const builder = new SpanBuilder();
  const tree = builder.buildTree(events);
  const stats = builder.getTreeStats(tree);

  if (args.flat) {
    // Return flat list with depth info
    const flatList = builder.flatten(tree);
    return JSON.stringify({
      success: true,
      sessionId,
      format: 'flat',
      spans: flatList.map((node) => ({
        id: node.id,
        name: node.name,
        type: node.type,
        depth: node.data._depth,
        startTime: node.startTime,
        endTime: node.endTime,
        durationMs: node.durationMs,
        parentId: node.parentId,
      })),
      stats,
    });
  }

  // Return tree format
  const formatTree = (nodes: typeof tree): unknown[] =>
    nodes.map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
      startTime: node.startTime,
      endTime: node.endTime,
      durationMs: node.durationMs,
      children: formatTree(node.children),
    }));

  return JSON.stringify({
    success: true,
    sessionId,
    format: 'tree',
    tree: formatTree(tree),
    stats,
  });
}

async function getHistoricalSpanTree(args: GetSpanTreeArgs, ctx: DebugContext): Promise<string> {
  if (!args.projectId || !args.sessionId) {
    return JSON.stringify({
      success: false,
      source: 'historical',
      error: 'projectId and sessionId are required for historical span reads.',
      evidence: makeEvidenceMetadata({
        source: 'runtime.traces',
        completeness: 'unavailable',
        errors: [
          {
            source: 'mcp-debug',
            code: 'HISTORICAL_TARGET_REQUIRED',
            message: 'A projectId and sessionId are required for historical span reads.',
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
      source: 'durable',
    }),
  );
  if (!result.success) {
    const evidence = makeRuntimeFailureEvidence(result, 'runtime.traces');
    return JSON.stringify({ ...result, source: 'historical', ...(evidence ? { evidence } : {}) });
  }
  const events = Array.isArray(result.body.traces) ? result.body.traces : [];
  if (events.length === 0) {
    return JSON.stringify({
      success: true,
      source: 'historical',
      sessionId: args.sessionId,
      tree: [],
      stats: { totalSpans: 0, maxDepth: 0, totalDurationMs: 0, byType: {} },
      message: 'No durable trace events were retained for this session.',
      evidence: makeRuntimeEvidenceMetadata({
        body: result.body,
        fallbackSource: 'runtime.traces',
        eventCount: 0,
        returnedCount: 0,
        isTruncated: false,
        sourceChain: ['clickhouse_platform_events'],
      }),
    });
  }

  const builder = new SpanBuilder();
  const tree = builder.buildTree(events as never);
  const stats = builder.getTreeStats(tree);
  const evidence = makeRuntimeEvidenceMetadata({
    body: result.body,
    fallbackSource: 'runtime.traces',
    eventCount: events.length,
    returnedCount: events.length,
    isTruncated: asRecord(result.body._meta)?.is_truncated === true,
    sourceChain: ['clickhouse_platform_events'],
  });
  if (args.flat) {
    return JSON.stringify({
      success: true,
      source: 'historical',
      sessionId: args.sessionId,
      format: 'flat',
      spans: builder.flatten(tree).map((node) => ({
        id: node.id,
        name: node.name,
        type: node.type,
        depth: node.data._depth,
        startTime: node.startTime,
        endTime: node.endTime,
        durationMs: node.durationMs,
        parentId: node.parentId,
      })),
      stats,
      evidence,
    });
  }
  const formatTree = (nodes: typeof tree): unknown[] =>
    nodes.map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
      startTime: node.startTime,
      endTime: node.endTime,
      durationMs: node.durationMs,
      children: formatTree(node.children),
    }));
  return JSON.stringify({
    success: true,
    source: 'historical',
    sessionId: args.sessionId,
    format: 'tree',
    tree: formatTree(tree),
    stats,
    evidence,
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
