/**
 * ABLP-4438 — the debugger must act on Runtime's supersede notice.
 *
 * Runtime now sends a typed `session_replaced` frame immediately before closing
 * a displaced socket with code 4000. Without consuming it the client learns
 * nothing until the next lookup happens to notice a dead socket, and the reason
 * is inferred from a close code rather than stated. Consuming it lets the
 * debugger say plainly that another client took the session over.
 *
 * Uses a real in-process WebSocket server, per the package's testing pattern.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';
import type { WebSocketClient as WebSocketClientType } from '../client/websocket-client.js';
import { WebSocketClient } from '../client/websocket-client.js';
import type { SessionConnectionRegistry } from '../client/session-connection-registry.js';
import { SessionStore } from '../store/session-store.js';
import { MCPDebugServer } from '../server.js';

const servers: WebSocketServer[] = [];
const clients: WebSocketClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** Server that sends one session_replaced frame, then closes 4000 as Runtime does. */
async function supersedingServer(sessionId: string) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  server.on('connection', (socket) => {
    setTimeout(() => {
      socket.send(
        JSON.stringify({
          type: 'session_replaced',
          sessionId,
          reason: 'Another client took ownership of this session.',
          reasonCode: 'superseded',
        }),
      );
      setTimeout(() => socket.close(4000, 'superseded'), 10);
    }, 5);
  });
  const { port } = server.address() as AddressInfo;
  return `ws://127.0.0.1:${port}`;
}

const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));

describe('ABLP-4438 supersede notice is consumed by the debugger', () => {
  it('surfaces the notice through the client callback', async () => {
    const url = await supersedingServer('session-taken');
    const client = new WebSocketClient({ url, reconnect: false });
    clients.push(client);
    client.setAuthToken('test-token');
    const seen: Array<{ sessionId: string; reason: string }> = [];
    client.onSessionReplaced = (sessionId, reason) => seen.push({ sessionId, reason });

    await client.connect();
    await settle();

    expect(seen).toEqual([
      expect.objectContaining({ sessionId: 'session-taken', reason: expect.any(String) }),
    ]);
  });

  it('marks the session as superseded rather than a generic disconnect', async () => {
    const url = await supersedingServer('session-marked');
    const internals = new MCPDebugServer({
      serverUrl: 'https://agents-dev.kore.ai',
    }) as unknown as {
      sessionStore: SessionStore;
      sessionConnections: SessionConnectionRegistry;
    };
    internals.sessionStore.createSession('session-marked', 'probe-agent');

    // A dedicated child transport, configured exactly as a loaded session's is.
    const child = new WebSocketClient({ url, reconnect: false });
    clients.push(child);
    child.setAuthToken('test-token');
    (
      internals as unknown as {
        setupWebSocketHandlers(c: WebSocketClientType, log: boolean): void;
      }
    ).setupWebSocketHandlers(child, false);
    await child.connect();
    await settle();

    const session = internals.sessionStore.getSession('session-marked');
    expect(session?.transportRelease?.reason).toBe('superseded');
  });

  it('leaves an unrelated session untouched', async () => {
    const url = await supersedingServer('session-other');
    const internals = new MCPDebugServer({
      serverUrl: 'https://agents-dev.kore.ai',
    }) as unknown as {
      sessionStore: SessionStore;
    };
    internals.sessionStore.createSession('session-mine', 'probe-agent');

    const child = new WebSocketClient({ url, reconnect: false });
    clients.push(child);
    child.setAuthToken('test-token');
    (
      internals as unknown as {
        setupWebSocketHandlers(c: WebSocketClientType, log: boolean): void;
      }
    ).setupWebSocketHandlers(child, false);
    await child.connect();
    await settle();

    expect(internals.sessionStore.getSession('session-mine')?.transportRelease).toBeUndefined();
  });
});
