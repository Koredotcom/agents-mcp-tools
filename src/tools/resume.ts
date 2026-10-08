/**
 * debug_resume_session — reattach a known session to a fresh transport.
 *
 * `debug_load_agent` always creates a new session, so recovering from a failed
 * send by loading again restarts the conversation from the entry agent and
 * loses everything the session had gathered. Runtime has always supported
 * reattaching; this exposes it.
 *
 * Two constraints shape the implementation. The reattached session must own a
 * new dedicated socket — falling back to the shared control socket would make
 * the next load supersede this session. And Runtime may return a different
 * session id when it rebuilds the session from the database, which is reported
 * rather than hidden: a caller silently holding an id that no longer refers to
 * its conversation is the defect this ticket exists for.
 */
import { z } from 'zod';
import type { DebugContext } from './index.js';
import type { WebSocketClient } from '../client/websocket-client.js';

const RESUME_TIMEOUT_MS = 30_000;

export const resumeSessionSchema = z.object({
  sessionId: z
    .string()
    .optional()
    .describe('Session ID to reattach (uses the active session if not specified)'),
});

export type ResumeSessionArgs = z.infer<typeof resumeSessionSchema>;

export async function resumeSession(args: ResumeSessionArgs, ctx: DebugContext): Promise<string> {
  const sessionId = args.sessionId || ctx.sessionStore.getActiveSessionId();

  if (!sessionId) {
    return JSON.stringify({
      success: false,
      error:
        'No session specified and no active session. Load an agent first with debug_load_agent.',
    });
  }

  // Only reattach a session this debugger issued. Resuming an arbitrary id
  // would let one caller pull another's live session onto its own socket.
  const known = ctx.sessionStore.getSession(sessionId);
  if (!known) {
    return JSON.stringify({
      success: false,
      error: `Session not found: ${sessionId}`,
    });
  }

  // Knowing a session is not owning it. debug_session records an identity for a
  // conversation another client is driving, and reattaching that would make
  // Runtime close the incumbent socket and displace its user mid-conversation.
  if (known.origin === 'observed') {
    return JSON.stringify({
      success: false,
      error:
        `Session ${sessionId} is observed, not owned by this debugger. ` +
        'It belongs to another client; reattaching it would take the session away from them. ' +
        'Use debug_session to keep watching it, or debug_load_agent to start your own session.',
    });
  }

  // With a registry the reattached session always gets its own socket, so a
  // later load cannot supersede it. Embedders without a registry have only the
  // control socket, which is the same transport their sends already use.
  let wsClient: WebSocketClient;
  if (ctx.sessionConnections) {
    try {
      wsClient = await ctx.sessionConnections.createForLoad();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return JSON.stringify({
        success: false,
        error: `Failed to create an isolated debug session connection: ${message}`,
      });
    }
  } else {
    wsClient = ctx.wsClient;
  }

  return new Promise((resolve) => {
    let settled = false;
    const originalOnSessionResumed = wsClient.onSessionResumed;
    const originalOnSessionExpired = wsClient.onSessionExpired;
    const originalOnError = wsClient.onError;

    const restore = () => {
      wsClient.onSessionResumed = originalOnSessionResumed;
      wsClient.onSessionExpired = originalOnSessionExpired;
      wsClient.onError = originalOnError;
    };

    const finish = (payload: Record<string, unknown>, keepTransport: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      restore();
      if (!keepTransport) ctx.sessionConnections?.discard(wsClient);
      resolve(JSON.stringify(payload));
    };

    const timer = setTimeout(
      () => finish({ success: false, error: 'Timeout waiting for the session to resume' }, false),
      RESUME_TIMEOUT_MS,
    );

    wsClient.onSessionResumed = (resumedSessionId, resumed) => {
      const changed = resumedSessionId !== sessionId;
      ctx.sessionConnections?.register(resumedSessionId, wsClient);
      if (changed) {
        // Runtime rebuilt the session under a new id. Track it so later tools
        // resolve the transport, and tell the caller its id moved. The old id
        // is retired rather than left behind: it can never name that
        // conversation again, and a lingering record reports it as recoverable
        // and invites the caller to keep resuming it.
        const previous = ctx.sessionStore.getSession(sessionId);
        ctx.sessionStore.createSession(
          resumedSessionId,
          previous?.agentId ?? 'unknown',
          previous?.agentDetails,
        );
        // Carry the conversation's own state across. It holds the decision log
        // that debug_explain_decision, flow and analysis read; retiring the old
        // id without it would silently empty them. Runtime's own state, applied
        // below, wins over this copy whenever it sends one.
        if (previous?.state) ctx.sessionStore.updateState(resumedSessionId, previous.state);
        ctx.sessionStore.deleteSession(sessionId);
      }
      // Runtime sent the authoritative state and agent for the reattached
      // session on this very frame. Persist them, or the debugger keeps a stale
      // copy — or nothing at all — and every tool that reads session state
      // answers empty until something else happens to refresh it.
      if (resumed?.state) ctx.sessionStore.updateState(resumedSessionId, resumed.state);
      if (resumed?.agent) ctx.sessionStore.updateAgentDetails(resumedSessionId, resumed.agent);

      // The session owns a transport again, so the release that sent the caller
      // here no longer describes it.
      ctx.sessionStore.markTransportAttached(resumedSessionId);
      finish(
        {
          success: true,
          sessionId: resumedSessionId,
          ...(resumed?.conversationHistory
            ? { conversationHistoryLength: resumed.conversationHistory.length }
            : {}),
          ...(changed ? { requestedSessionId: sessionId, sessionIdChanged: true } : {}),
          message: changed
            ? `Session reattached, but Runtime rebuilt it under a new ID. Use ${resumedSessionId} from now on.`
            : `Session ${resumedSessionId} reattached.`,
        },
        true,
      );
      originalOnSessionResumed?.(resumedSessionId, resumed);
    };

    wsClient.onSessionExpired = (expiredSessionId, reason) => {
      finish(
        {
          success: false,
          error: `Session expired and cannot be reattached: ${reason}`,
          sessionId: expiredSessionId,
        },
        false,
      );
      originalOnSessionExpired?.(expiredSessionId, reason);
    };

    // Runtime answers an internal resume failure with a plain error frame.
    // Without this the tool waited out the full timeout and then blamed the
    // timeout, discarding the only statement of what actually failed.
    wsClient.onError = (message) => {
      finish({ success: false, error: `Failed to reattach the session: ${message}` }, false);
      originalOnError?.(message);
    };

    try {
      wsClient.resumeSession(sessionId);
    } catch (error) {
      // `send` throws on a socket Runtime closed between connect and here. Every
      // other tool path reports that as a result, not as a rejected promise.
      finish(
        { success: false, error: error instanceof Error ? error.message : String(error) },
        false,
      );
    }
  });
}
