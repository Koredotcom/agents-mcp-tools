/**
 * ABLP-4438 — a session whose transport was released must say so, and say it
 * in a form a harness can branch on without matching prose.
 *
 * "Session not found" and "the socket went away" are different facts with
 * different remedies. The first means stop; the second means the session is
 * still live and the caller can carry on. Autodoc's harness could not tell
 * them apart, so a recoverable condition looked like a dead session.
 */
import { describe, expect, it, vi } from 'vitest';
import type { WebSocketClient } from '../client/websocket-client.js';
import { SessionConnectionRegistry } from '../client/session-connection-registry.js';
import { SessionStore } from '../store/session-store.js';
import type { DebugContext } from '../tools/index.js';
import { getCurrentState } from '../tools/state.js';
import { sendMessage } from '../tools/interaction.js';
import { describeTransportRelease } from '../tools/transport-release.js';
import { MCPDebugServer } from '../server.js';

function createTransport() {
  return {
    isConnected: vi.fn(() => true),
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(),
    getUrl: vi.fn(() => 'ws://runtime.test/ws'),
    setUrl: vi.fn(),
    getAuthToken: vi.fn((): string | null => 'test-token'),
    setAuthToken: vi.fn(),
    getLastClose: vi.fn(() => ({ code: 4000, reason: 'superseded', initiatedLocally: false })),
    getState: vi.fn(),
    sendMessage: vi.fn(),
  };
}

interface ServerInternals {
  sessionStore: SessionStore;
  sessionConnections: SessionConnectionRegistry;
  context: DebugContext;
}

function serverWithReleasedTransport(sessionId: string) {
  const internals = new MCPDebugServer({
    serverUrl: 'https://agents-dev.kore.ai',
  }) as unknown as ServerInternals;
  const transport = createTransport();
  internals.sessionStore.createSession(sessionId, 'probe-agent');
  internals.sessionConnections.register(sessionId, transport as unknown as WebSocketClient);
  transport.isConnected.mockReturnValue(false);
  expect(internals.sessionConnections.get(sessionId)).toBeUndefined();
  return internals;
}

describe('ABLP-4438 transport release is reported as recoverable', () => {
  it('marks a released transport on the session identity with its close attribution', () => {
    const internals = serverWithReleasedTransport('session-released');

    const session = internals.sessionStore.getSession('session-released');
    expect(session?.transportRelease).toEqual(
      expect.objectContaining({
        // The fixture's close is Runtime's 4000 handover, so the reason names
        // the handover. It read 'disconnected' until the attribution stopped
        // depending on which release path noticed the dead socket first.
        reason: 'superseded',
        close: expect.objectContaining({ code: 4000, reason: 'superseded' }),
      }),
    );
  });

  it('tells a state read the session is recoverable rather than missing', async () => {
    const internals = serverWithReleasedTransport('session-state');

    const result = JSON.parse(
      await getCurrentState({ sessionId: 'session-state' }, internals.context),
    );

    expect(result.success).toBe(false);
    expect(result.recoverable).toBe(true);
    expect(result.reasonCode).toBe('TRANSPORT_RELEASED');
    expect(result.error).not.toContain('Session not found');
  });

  it('tells a send the session is recoverable rather than missing', async () => {
    const internals = serverWithReleasedTransport('session-send');

    const result = JSON.parse(
      await sendMessage(
        { text: 'hello', sessionId: 'session-send', waitForResponse: true, timeout: 5_000 },
        internals.context,
      ),
    );

    expect(result.success).toBe(false);
    expect(result.recoverable).toBe(true);
    expect(result.reasonCode).toBe('TRANSPORT_RELEASED');
  });

  it('still reports a genuinely unknown session id as not found', async () => {
    const internals = new MCPDebugServer({
      serverUrl: 'https://agents-dev.kore.ai',
    }) as unknown as ServerInternals;

    const result = JSON.parse(
      await getCurrentState({ sessionId: 'never-issued' }, internals.context),
    );

    expect(result.error).toContain('Session not found');
    expect(result.recoverable).toBeUndefined();
  });
});

describe('ABLP-4438 supersede attribution survives the lookup that notices it', () => {
  it('keeps "superseded" when a later dead-socket lookup releases the entry', () => {
    // The supersede notice arrives first and records why. The next tool call
    // then calls `sessionConnections.get()`, which finds the closed socket and
    // releases it as a generic 'disconnected' — overwriting the specific reason
    // this fix exists to state. The close code is the durable evidence, so the
    // reason is derived from it rather than from whichever path looked first.
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      {
        onEvict: (sessionId, release) => {
          released.push({ sessionId, release });
        },
      },
    );
    const released: { sessionId: string; release: { reason: string } }[] = [];

    const client = createTransport();
    client.isConnected.mockReturnValue(false);
    registry.register('session-superseded', client as unknown as WebSocketClient);

    expect(registry.get('session-superseded')).toBeUndefined();
    expect(released).toHaveLength(1);
    expect(released[0]?.release.reason).toBe('superseded');
  });

  it('still reports a plain disconnect when Runtime did not supersede', () => {
    const released: { reason: string }[] = [];
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      { onEvict: (_sessionId, release) => released.push(release) },
    );

    const client = createTransport();
    client.isConnected.mockReturnValue(false);
    client.getLastClose.mockReturnValue({
      code: 1006,
      reason: '',
      initiatedLocally: false,
    });
    registry.register('session-dropped', client as unknown as WebSocketClient);

    expect(registry.get('session-dropped')).toBeUndefined();
    expect(released[0]?.reason).toBe('disconnected');
  });

  it('does not call a locally-initiated close a supersede', () => {
    const released: { reason: string }[] = [];
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      { onEvict: (_sessionId, release) => released.push(release) },
    );

    const client = createTransport();
    client.isConnected.mockReturnValue(false);
    client.getLastClose.mockReturnValue({
      code: 4000,
      reason: 'superseded',
      initiatedLocally: true,
    });
    registry.register('session-local', client as unknown as WebSocketClient);

    expect(registry.get('session-local')).toBeUndefined();
    expect(released[0]?.reason).toBe('disconnected');
  });
});

describe('ABLP-4438 a release the debugger performed is not a takeover', () => {
  it('keeps "capacity" when the debugger evicted the slot itself', () => {
    // The socket may well have been superseded earlier, but the release being
    // recorded is the debugger making room. Reporting it as another client's
    // takeover blames the wrong actor for the caller's own action.
    const released: { reason: string }[] = [];
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      { maxConnections: 1, onEvict: (_sessionId, release) => released.push(release) },
    );

    const first = createTransport();
    const second = createTransport();
    registry.register('session-1', first as unknown as WebSocketClient);
    registry.register('session-2', second as unknown as WebSocketClient);

    expect(released[0]?.reason).toBe('capacity');
  });

  it('keeps "context_reset" when a workspace switch tears everything down', () => {
    const released: { reason: string }[] = [];
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      { onEvict: (_sessionId, release) => released.push(release) },
    );

    registry.register('session-1', createTransport() as unknown as WebSocketClient);
    registry.clear();

    expect(released[0]?.reason).toBe('context_reset');
  });
});

describe('ABLP-4438 evicting a retired id must not kill the live session', () => {
  it('keeps the socket alive when the same client serves another session', () => {
    // A rebuilt session registers its transport under the new id while the old
    // id still maps to it. Evicting the retired id then disconnected the LIVE
    // session's socket, and the session only discovered it on the next lookup.
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      { maxConnections: 2 },
    );

    const shared = createTransport();
    registry.register('session-old', shared as unknown as WebSocketClient);
    registry.register('session-new', shared as unknown as WebSocketClient);
    // A third session forces the oldest entry out.
    registry.register('session-other', createTransport() as unknown as WebSocketClient);

    expect(shared.disconnect).not.toHaveBeenCalled();
    expect(registry.get('session-new')).toBe(shared as unknown as WebSocketClient);
  });

  it('still disconnects a client no other session is using', () => {
    const registry = new SessionConnectionRegistry(
      createTransport() as unknown as WebSocketClient,
      { maxConnections: 1 },
    );

    const lonely = createTransport();
    registry.register('session-1', lonely as unknown as WebSocketClient);
    registry.register('session-2', createTransport() as unknown as WebSocketClient);

    expect(lonely.disconnect).toHaveBeenCalled();
  });
});

describe('ABLP-4438 an observed session is not advertised as recoverable', () => {
  it('does not offer the resume remedy for a session the debugger only watches', () => {
    // The recoverable flag steers the caller — and an LLM caller especially —
    // straight into debug_resume_session. For a subscribed session that means
    // displacing its real owner, so the advice must not be given at all.
    const internals = new MCPDebugServer({
      serverUrl: 'https://agents-dev.kore.ai',
    }) as unknown as ServerInternals;
    internals.sessionStore.createSession('observed-session', 'subscribed', undefined, 'observed');

    const projection = describeTransportRelease(internals.context, 'observed-session');

    expect(projection).toEqual({});
  });

  it('still advertises recoverability for a session the debugger loaded', () => {
    const internals = serverWithReleasedTransport('loaded-session');

    const projection = describeTransportRelease(internals.context, 'loaded-session') as {
      recoverable?: boolean;
    };

    expect(projection.recoverable).toBe(true);
  });
});
