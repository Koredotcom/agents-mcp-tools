/**
 * ABLP-4438 — a returned debug session ID must outlive its dedicated transport.
 *
 * Runtime keeps a loaded Web Debug session alive independently of the WebSocket
 * that created it. The debugger owns two separate things per session: the
 * identity (what the caller holds and re-uses) and the transport (a bounded,
 * evictable resource). Releasing the transport must not destroy the identity,
 * otherwise a session the Runtime still serves is reported to the caller as if
 * it never existed.
 *
 * These cases drive the real server wiring rather than a re-created copy of it,
 * because the defect lives in how the registry and the session store are wired
 * together in `server.ts`, not in either component alone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocketClient } from '../client/websocket-client.js';
import type { SessionConnectionRegistry } from '../client/session-connection-registry.js';
import type { DebugContext } from '../tools/index.js';
import { getCurrentState } from '../tools/state.js';
import { SessionStore } from '../store/session-store.js';
import { MCPDebugServer } from '../server.js';

/** Minimal dedicated-transport double: a child socket the registry can own. */
function createTransport() {
  return {
    isConnected: vi.fn(() => true),
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(),
    getUrl: vi.fn(() => 'ws://runtime.test/ws'),
    setUrl: vi.fn(),
    getAuthToken: vi.fn((): string | null => 'test-token'),
    setAuthToken: vi.fn(),
    getState: vi.fn(),
    sendMessage: vi.fn(),
  };
}

interface ServerInternals {
  sessionStore: SessionStore;
  sessionConnections: SessionConnectionRegistry;
  context: DebugContext;
}

function newServer() {
  const server = new MCPDebugServer({ serverUrl: 'https://agents-dev.kore.ai' });
  return server as unknown as ServerInternals;
}

/**
 * Drives the production release path: the registry notices a dead child socket
 * on the next lookup and releases it. This is the real-world trigger Autodoc
 * hit — a transport dies mid-run while the Runtime session keeps running.
 */
function releaseTransportFor(internals: ServerInternals, sessionId: string) {
  const transport = createTransport();
  internals.sessionStore.createSession(sessionId, 'probe-agent');
  internals.sessionConnections.register(sessionId, transport as unknown as WebSocketClient);
  transport.isConnected.mockReturnValue(false);
  // Lookup observes the dead socket and releases it through onEvict.
  expect(internals.sessionConnections.get(sessionId)).toBeUndefined();
  return transport;
}

describe('ABLP-4438 debug session identity outlives its transport', () => {
  it('keeps the session known to the debugger after its transport is released', () => {
    const internals = newServer();
    releaseTransportFor(internals, 'session-alive-upstream');

    expect(internals.sessionStore.hasSession('session-alive-upstream')).toBe(true);
  });

  it('does not report a loaded session as unknown once its transport is released', async () => {
    const internals = newServer();
    releaseTransportFor(internals, 'session-still-loaded');

    const result = JSON.parse(
      await getCurrentState({ sessionId: 'session-still-loaded' }, internals.context),
    );

    // The Runtime still owns this session; claiming it does not exist is the
    // customer-visible defect. A transport-level failure is acceptable here,
    // an identity-level denial is not.
    expect(result.error).not.toContain('Session not found');
  });

  it('keeps the active-session fallback pointing at the session', () => {
    const internals = newServer();
    releaseTransportFor(internals, 'session-active');

    expect(internals.sessionStore.getActiveSessionId()).toBe('session-active');
  });
});

/**
 * Identity is now bounded by the store itself instead of by transport
 * eviction, so the store must carry its own max size, TTL, and eviction.
 */
describe('SessionStore identity bounds', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([0, -1, 1.5])('rejects invalid session capacity %s', (maxSessions) => {
    expect(() => new SessionStore({ maxSessions })).toThrow(
      'maxSessions must be a positive integer.',
    );
  });

  it.each([0, -1, 1.5])('rejects invalid identity ttl %s', (ttlMs) => {
    expect(() => new SessionStore({ ttlMs })).toThrow('ttlMs must be a positive integer.');
  });

  it('evicts the least recently active session at capacity', () => {
    const store = new SessionStore({ maxSessions: 2 });
    store.createSession('idle', 'agent');
    store.createSession('busy', 'agent');

    // `busy` is used after `idle`, so `idle` is the correct victim even though
    // both were created before the session that forces the eviction.
    store.touchSession('busy');
    store.createSession('newcomer', 'agent');

    expect(store.hasSession('idle')).toBe(false);
    expect(store.hasSession('busy')).toBe(true);
    expect(store.hasSession('newcomer')).toBe(true);
    expect(store.size()).toBe(2);
  });

  it('does not evict when re-creating an existing session id at capacity', () => {
    const store = new SessionStore({ maxSessions: 2 });
    store.createSession('first', 'agent');
    store.createSession('second', 'agent');

    store.createSession('second', 'agent');

    expect(store.size()).toBe(2);
    expect(store.hasSession('first')).toBe(true);
  });

  it('expires an identity once it passes its ttl', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-21T00:00:00.000Z'));
    const store = new SessionStore({ ttlMs: 60_000 });
    store.createSession('stale', 'agent');

    vi.setSystemTime(new Date('2026-09-21T00:00:59.000Z'));
    expect(store.getSession('stale')).toBeDefined();

    vi.setSystemTime(new Date('2026-09-21T00:01:00.000Z'));
    expect(store.getSession('stale')).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  it('resolves the active session record and ignores an unknown active id', () => {
    const store = new SessionStore();
    expect(store.getActiveSession()).toBeUndefined();

    store.createSession('known', 'agent');
    expect(store.getActiveSession()?.id).toBe('known');

    // Selecting a session the store never issued must not repoint the
    // implicit fallback at an id no tool can resolve.
    store.setActiveSession('never-issued');
    expect(store.getActiveSessionId()).toBe('known');

    store.createSession('second', 'agent');
    store.setActiveSession('known');
    expect(store.getActiveSession()?.id).toBe('known');
  });

  it('clears the active-session fallback when that session is evicted', () => {
    const store = new SessionStore({ maxSessions: 1 });
    store.createSession('evicted', 'agent');
    expect(store.getActiveSessionId()).toBe('evicted');

    store.createSession('replacement', 'agent');

    expect(store.hasSession('evicted')).toBe(false);
    expect(store.getActiveSessionId()).toBe('replacement');
  });
});
