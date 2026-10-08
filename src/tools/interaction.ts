/**
 * Interaction Tools
 *
 * debug_send_message - Send a message to the agent
 */

import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { DebugContext } from './index.js';
import { describeTransportRelease } from './transport-release.js';
import { summarizeTurnOutcome } from './turn-outcome.js';

// =============================================================================
// debug_send_message
// =============================================================================

export const sendMessageSchema = z.object({
  text: z.string().describe('Message text to send to the agent'),
  sessionId: z.string().optional().describe('Session ID (uses active session if not specified)'),
  waitForResponse: z
    .boolean()
    .optional()
    .default(true)
    .describe('Wait for agent response before returning'),
  timeout: z.number().optional().default(60000).describe('Timeout in ms when waiting for response'),
});

export type SendMessageArgs = z.infer<typeof sendMessageSchema>;

export async function sendMessage(args: SendMessageArgs, ctx: DebugContext): Promise<string> {
  const { text, waitForResponse = true, timeout = 60000 } = args;

  // Use active session if not specified
  const sessionId = args.sessionId || ctx.sessionStore.getActiveSessionId();

  if (!sessionId) {
    return JSON.stringify({
      success: false,
      error:
        'No session specified and no active session. Load an agent first with debug_load_agent.',
    });
  }

  const wsClient = ctx.sessionConnections?.get(sessionId) ?? ctx.wsClient;
  if (ctx.sessionConnections && wsClient === ctx.wsClient) {
    return JSON.stringify({
      success: false,
      error: `Dedicated connection unavailable for session: ${sessionId}. Reattach it with debug_resume_session; debug_load_agent would start a new conversation.`,
      ...describeTransportRelease(ctx, sessionId),
    });
  }

  // Ensure connected
  if (!wsClient.isConnected()) {
    return JSON.stringify({
      success: false,
      error: 'Not connected to server. Call platform_connect first.',
    });
  }

  // Update session activity
  ctx.sessionStore.touchSession(sessionId);

  // Bound turn-failure attribution to this message: an error from an earlier
  // turn in the same session must not mark this one failed.
  const sentAtMs = Date.now();
  const requestId = `mcp-${randomUUID()}`;
  const sendTurn = () => {
    // Keep compatibility with embedders that still expose the historical
    // two-argument transport while the bundled client forwards messageId to
    // Runtime for durable correlation.
    if (wsClient.sendMessage.length >= 3) {
      wsClient.sendMessage(sessionId, text, requestId);
    } else {
      wsClient.sendMessage(sessionId, text);
    }
  };

  if (!waitForResponse) {
    // Fire and forget
    sendTurn();
    return JSON.stringify({
      success: true,
      turnStatus: 'unknown',
      sessionId,
      requestId,
      // Runtime currently uses the client request id as the default turn
      // identity. Return it immediately so fire-and-forget callers have a
      // durable lookup key even before any trace frame arrives.
      turnId: requestId,
      message: 'Message sent (not waiting for response)',
      sentText: text,
      retryAdvice: buildRetryAdvice(sessionId, requestId),
    });
  }

  // Wait for response
  return new Promise((resolve) => {
    let resolved = false;
    let responseText = '';
    let currentMessageId = '';
    const chunks: string[] = [];

    const timeoutId = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve(
          JSON.stringify({
            success: false,
            error: 'Timeout waiting for response',
            partialResponse: chunks.join(''),
            turnStatus: 'unknown',
            sessionId,
            requestId,
            turnId: requestId,
            retryAdvice: buildRetryAdvice(sessionId, requestId),
          }),
        );
      }
    }, timeout);

    const cleanup = () => {
      wsClient.onResponseStart = originalOnResponseStart;
      wsClient.onResponseChunk = originalOnResponseChunk;
      wsClient.onResponseEnd = originalOnResponseEnd;
      wsClient.onError = originalOnError;
    };

    // Store original handlers
    const originalOnResponseStart = wsClient.onResponseStart;
    const originalOnResponseChunk = wsClient.onResponseChunk;
    const originalOnResponseEnd = wsClient.onResponseEnd;
    const originalOnError = wsClient.onError;

    /**
     * Whether a frame answers THIS send. Runtime echoes the caller's id as
     * `requestMessageId`, which is the only reliable signal when more than one
     * message is in flight on a session. An older Runtime omits it, so fall
     * back to the historical latch rather than stranding the caller.
     */
    const framePresentedForThisRequest = (
      msgSessionId: string,
      requestMessageId: string | undefined,
    ): boolean => {
      if (msgSessionId !== sessionId) return false;
      if (requestMessageId !== undefined) return requestMessageId === requestId;
      return true;
    };

    // Set up temporary handlers
    wsClient.onResponseStart = (msgSessionId, messageId, requestMessageId) => {
      if (framePresentedForThisRequest(msgSessionId, requestMessageId)) {
        currentMessageId = messageId;
      }
      originalOnResponseStart?.(msgSessionId, messageId, requestMessageId);
    };

    wsClient.onResponseChunk = (msgSessionId, messageId, chunk) => {
      if (msgSessionId === sessionId && messageId === currentMessageId) {
        chunks.push(chunk);
      }
      originalOnResponseChunk?.(msgSessionId, messageId, chunk);
    };

    wsClient.onResponseEnd = (msgSessionId, messageId, fullText, requestMessageId) => {
      if (
        framePresentedForThisRequest(msgSessionId, requestMessageId) &&
        messageId === currentMessageId
      ) {
        responseText = fullText;
        clearTimeout(timeoutId);
        if (!resolved) {
          resolved = true;
          cleanup();
          // A response frame is not the same as an answer: the runtime can end
          // a turn with a fallback apology after `execution.failed`. Report the
          // turn outcome so a caller cannot mistake a broken project for a
          // working one.
          const outcome = summarizeTurnOutcome(ctx.traceStore.getBySession(sessionId), {
            sinceMs: sentAtMs,
          });
          const turnId = resolveTurnId(ctx.traceStore.getBySession(sessionId), sentAtMs);
          resolve(
            JSON.stringify({
              success: outcome.status === 'answered',
              turnStatus: outcome.status,
              sessionId,
              requestId,
              turnId: turnId ?? requestId,
              messageId,
              sentText: text,
              response: responseText,
              responseLength: responseText.length,
              ...(outcome.failures.length > 0
                ? {
                    turnFailures: outcome.failures,
                    error: `The agent did not complete this turn: ${outcome.failures
                      .map((failure) => (failure.code ? `${failure.code}: ` : '') + failure.message)
                      .join('; ')}`,
                  }
                : {}),
            }),
          );
        }
      }
      originalOnResponseEnd?.(msgSessionId, messageId, fullText, requestMessageId);
    };

    wsClient.onError = (message) => {
      clearTimeout(timeoutId);
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve(
          JSON.stringify({
            success: false,
            error: message,
            turnStatus: 'unknown',
            sessionId,
            requestId,
            turnId: requestId,
            retryAdvice: buildRetryAdvice(sessionId, requestId),
          }),
        );
      }
      originalOnError?.(message);
    };

    // Send the message
    sendTurn();
  });
}

function resolveTurnId(
  events: ReturnType<DebugContext['traceStore']['getBySession']>,
  sinceMs: number,
): string | undefined {
  for (const event of events) {
    const at = new Date(event.timestamp).getTime();
    if (Number.isFinite(at) && at < sinceMs) continue;
    if (typeof event.turnId === 'string' && event.turnId.length > 0) return event.turnId;
    const dataTurnId = event.data?.turnId ?? event.data?.turn_id;
    if (typeof dataTurnId === 'string' && dataTurnId.length > 0) return dataTurnId;
  }
  return undefined;
}

function buildRetryAdvice(sessionId: string, requestId: string): Record<string, unknown> {
  return {
    action: 'query_before_retry',
    reason: 'The transport outcome is not proof that the turn did not execute.',
    sessionId,
    requestId,
    query: {
      tool: 'debug_session_history',
      action: 'get',
      note: 'Use historical traces and requestId/turnId correlation before resending.',
    },
  };
}
