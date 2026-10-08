/**
 * ABLP-4438 — a timed-out session must be reattachable, not restarted.
 *
 * `debug_load_agent` always creates a new session, so the debugger's own advice
 * after a failure — load the agent again — necessarily restarts the
 * conversation from the entry agent. Autodoc reported exactly that: "after a
 * debug_send_message timeout, the next message re-bootstrapped from the entry
 * agent".
 *
 * Runtime has supported `resume_session` all along; the debugger simply never
 * exposed it. Two things matter in how it is exposed: the reattached transport
 * must be a new dedicated socket, never the shared control socket, and Runtime
 * may hand back a DIFFERENT session id when it rebuilds the session from the
 * database — that change must be surfaced, never hidden, or the caller is left
 * holding an id that silently no longer refers to its conversation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { WebSocketClient } from '../client/websocket-client.js';
import { SessionStore } from '../store/session-store.js';
import { TraceStore } from '../store/trace-store.js';
import type { DebugContext } from '../tools/index.js';
import { resumeSession } from '../tools/resume.js';

const servers: WebSocketServer[] = [];
const clients: WebSocketClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
});

/** Stands in for Runtime's resume handling. */
async function runtimeStub(reply: (sessionId: string) => Record<string, unknown>) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  await new Promise<void>((r) => server.once('listening', () => r()));
  server.on('connection', (socket: WsSocket) => {
    socket.on('message', (raw) => {
      let msg: { type?: string; sessionId?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type === 'resume_session') socket.send(JSON.stringify(reply(msg.sessionId ?? '')));
    });
  });
  const { port } = server.address() as AddressInfo;
  return `ws://127.0.0.1:${port}`;
}

async function contextFor(url: string, opts: { knownSession?: string } = {}) {
  const control = new WebSocketClient({ url, reconnect: false });
  clients.push(control);
  control.setAuthToken('test-token');
  await control.connect();

  const created: WebSocketClient[] = [];
  const ctx = {
    wsClient: control,
    httpClient: {},
    sessionStore: new SessionStore(),
    traceStore: new TraceStore(),
    authenticate: vi.fn(),
    sessionConnections: {
      createForLoad: vi.fn(async () => {
        const child = new WebSocketClient({ url, reconnect: false });
        clients.push(child);
        child.setAuthToken('test-token');
        await child.connect();
        created.push(child);
        return child;
      }),
      register: vi.fn(),
      get: vi.fn(),
      discard: vi.fn(),
      clear: vi.fn(),
    },
  } as unknown as DebugContext;
  if (opts.knownSession) ctx.sessionStore.createSession(opts.knownSession, 'agent');
  return { ctx, created };
}

describe('ABLP-4438 debug_resume_session', () => {
  it('reattaches a known session on a new dedicated transport', async () => {
    const url = await runtimeStub((sessionId) => ({
      type: 'session_resumed',
      sessionId,
      state: {},
      conversationHistory: [],
    }));
    const { ctx, created } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result).toMatchObject({ success: true, sessionId: 'session-a' });
    expect(created).toHaveLength(1);
    // Never the shared control socket.
    expect(ctx.sessionConnections!.register).toHaveBeenCalledWith('session-a', created[0]);
  });

  it('surfaces a session id that Runtime changed when rebuilding from the database', async () => {
    const url = await runtimeStub(() => ({
      type: 'session_resumed',
      sessionId: 'session-rebuilt',
      state: {},
      conversationHistory: [],
    }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result).toMatchObject({
      success: true,
      sessionId: 'session-rebuilt',
      requestedSessionId: 'session-a',
      sessionIdChanged: true,
    });
  });

  it('reports an expired session instead of hanging', async () => {
    const url = await runtimeStub((sessionId) => ({
      type: 'session_expired',
      sessionId,
      reason: 'Session not found or expired',
    }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.success).toBe(false);
    expect(result.error).toContain('expired');
    expect(ctx.sessionConnections!.discard).toHaveBeenCalled();
  });

  it('refuses an id the debugger never issued, without opening a transport', async () => {
    const url = await runtimeStub(() => ({ type: 'session_resumed', sessionId: 'x', state: {} }));
    const { ctx, created } = await contextFor(url);

    const result = JSON.parse(await resumeSession({ sessionId: 'never-issued' }, ctx));

    expect(result.success).toBe(false);
    expect(created).toHaveLength(0);
  });
});

describe('ABLP-4438 debug_resume_session failure and recovery contract', () => {
  it('returns a tool error instead of rejecting when the socket is already gone', async () => {
    // `WebSocketClient.send` throws on a closed socket. Runtime can close a
    // freshly-connected dedicated socket immediately (4029 capacity, 4001 auth,
    // a rolling pod), and an unguarded send turned that into a rejected promise
    // rather than the `{success:false}` JSON every other tool path returns.
    // debug_load_agent has guarded this since it shipped; resume had not.
    const url = await runtimeStub(() => ({ type: 'session_resumed', sessionId: 'session-a' }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });
    const createForLoad = ctx.sessionConnections!.createForLoad as unknown as {
      mockImplementationOnce: (fn: () => Promise<unknown>) => void;
    };
    createForLoad.mockImplementationOnce(async () => ({
      resumeSession: () => {
        throw new Error('WebSocket is not connected');
      },
      onSessionResumed: undefined,
      onSessionExpired: undefined,
      onError: undefined,
    }));

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.success).toBe(false);
    expect(result.error).toContain('WebSocket is not connected');
    expect(ctx.sessionConnections!.discard).toHaveBeenCalled();
  });

  it('reports the Runtime error rather than waiting out the resume timeout', async () => {
    // Runtime answers an internal failure with a plain error frame. Without an
    // onError handler the tool blocked for the full 30s and then blamed a
    // timeout, discarding the only statement of what actually went wrong.
    // Runtime's error frame carries the text in `message`; see
    // ServerMessages.error in apps/runtime/src/websocket/events.ts.
    const url = await runtimeStub(() => ({
      type: 'error',
      message: 'Failed to resume session',
    }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const started = Date.now();
    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.success).toBe(false);
    expect(result.error).toContain('Failed to resume session');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(ctx.sessionConnections!.discard).toHaveBeenCalled();
  });

  it('clears the stale release marker once the session is reattached', async () => {
    // Nothing else clears it, so a recovered session kept reporting the
    // eviction it had already recovered from.
    const url = await runtimeStub((sessionId) => ({ type: 'session_resumed', sessionId }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });
    ctx.sessionStore.markTransportReleased('session-a', {
      at: new Date(0),
      reason: 'capacity',
    });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.success).toBe(true);
    expect(ctx.sessionStore.getSession('session-a')?.transportRelease).toBeUndefined();
  });

  it('retires the old id when Runtime rebuilds the session under a new one', async () => {
    // The old id can never refer to that conversation again, so leaving it in
    // the store told callers a dead id was recoverable and invited them to
    // resume it forever.
    const url = await runtimeStub(() => ({ type: 'session_resumed', sessionId: 'session-new' }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result).toMatchObject({ sessionIdChanged: true, sessionId: 'session-new' });
    expect(ctx.sessionStore.getSession('session-a')).toBeUndefined();
    expect(ctx.sessionStore.getSession('session-new')).toBeDefined();
  });
});

describe('ABLP-4438 a rebuilt session keeps what the caller was debugging', () => {
  it('carries the conversation state onto the new id', async () => {
    // The decision log lives on the session state. Retiring the old id without
    // moving it left debug_explain_decision, flow and analysis silently empty.
    const url = await runtimeStub(() => ({ type: 'session_resumed', sessionId: 'session-new' }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });
    ctx.sessionStore.updateState('session-a', {
      decisionLog: [
        { turn: 1, timestamp: 1, type: 'routing', outcome: 'handed off to Billing', matched: true },
      ],
    } as never);

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.sessionIdChanged).toBe(true);
    expect(ctx.sessionStore.getDecisionLog('session-new')).toHaveLength(1);
  });
});

describe('ABLP-4438 a resume uses the state Runtime just sent', () => {
  it('persists the resumed state and agent instead of discarding them', async () => {
    // `session_resumed` carries the authoritative state, conversation history
    // and agent for the reattached session. Forwarding only the id left the
    // store holding nothing (or stale state), so debug_explain_decision, flow
    // and analysis came back empty until some other call refreshed them.
    const url = await runtimeStub((sessionId) => ({
      type: 'session_resumed',
      sessionId,
      state: {
        decisionLog: [
          {
            turn: 2,
            timestamp: 2,
            type: 'routing',
            outcome: 'resumed from Runtime',
            matched: true,
          },
        ],
      },
      conversationHistory: [{ role: 'user', content: 'hello' }],
      agent: { id: 'agent-live', name: 'Billing' },
    }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.success).toBe(true);
    expect(ctx.sessionStore.getDecisionLog('session-a')).toHaveLength(1);
    expect(ctx.sessionStore.getSession('session-a')?.agentDetails?.name).toBe('Billing');
  });

  it('persists the resumed state onto the new id when Runtime rebuilds the session', async () => {
    const url = await runtimeStub(() => ({
      type: 'session_resumed',
      sessionId: 'session-new',
      state: {
        decisionLog: [
          { turn: 3, timestamp: 3, type: 'routing', outcome: 'rebuilt by Runtime', matched: true },
        ],
      },
      conversationHistory: [],
      agent: { id: 'agent-live', name: 'Billing' },
    }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.sessionIdChanged).toBe(true);
    // Runtime's state wins over the stale copy carried from the retired id.
    const log = ctx.sessionStore.getDecisionLog('session-new');
    expect(log).toHaveLength(1);
    expect(log[0]?.outcome).toBe('rebuilt by Runtime');
  });
});

describe('ABLP-4438 resume refuses a session this debugger only observed', () => {
  it('will not reattach a subscribed session onto its own socket', async () => {
    // debug_session (subscribe) records an identity for a session owned by
    // SOMEONE ELSE — a live Studio conversation being watched. Resuming it
    // makes Runtime close the incumbent socket with 4000 and displaces that
    // user mid-conversation, which is the takeover this ticket deferred.
    const url = await runtimeStub((sessionId) => ({ type: 'session_resumed', sessionId }));
    const { ctx, created } = await contextFor(url);
    ctx.sessionStore.createSession(
      'someone-elses-live-session',
      'subscribed',
      undefined,
      'observed',
    );

    const result = JSON.parse(
      await resumeSession({ sessionId: 'someone-elses-live-session' }, ctx),
    );

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/observ|not owned|subscrib/i);
    // and it must not have opened a transport to try
    expect(created).toHaveLength(0);
  });

  it('still reattaches a session this debugger loaded', async () => {
    const url = await runtimeStub((sessionId) => ({ type: 'session_resumed', sessionId }));
    const { ctx } = await contextFor(url, { knownSession: 'session-a' });

    const result = JSON.parse(await resumeSession({ sessionId: 'session-a' }, ctx));

    expect(result.success).toBe(true);
  });
});
