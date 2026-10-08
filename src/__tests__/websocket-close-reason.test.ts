/**
 * ABLP-4438 — a closed debug transport must say why it closed.
 *
 * Runtime distinguishes its closes: 4000 when another client supersedes the
 * session, 4001 for authentication, 4003 for tenancy, 4029 for capacity. The
 * client discarded all of it, so a deliberate supersede was indistinguishable
 * from a network blip and nothing downstream could explain why a session's
 * transport went away.
 *
 * Uses a real in-process WebSocket server rather than a mocked socket, per the
 * package's testing pattern.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'node:net';
import { WebSocketClient } from '../client/websocket-client.js';

const servers: WebSocketServer[] = [];
const clients: WebSocketClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** Starts a server that accepts one connection then closes it with `code`. */
async function serverThatCloses(code: number, reason: string) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  server.on('connection', (socket) => {
    setTimeout(() => socket.close(code, reason), 5);
  });
  const { port } = server.address() as AddressInfo;
  return `ws://127.0.0.1:${port}`;
}

async function connectedClient(url: string) {
  const client = new WebSocketClient({ url, reconnect: false });
  clients.push(client);
  client.setAuthToken('test-token');
  await client.connect();
  return client;
}

/** Resolves once the client observes the socket closing. */
function waitForDisconnect(client: WebSocketClient): Promise<void> {
  return new Promise((resolve) => {
    const previous = client.onDisconnected;
    client.onDisconnected = () => {
      previous?.();
      resolve();
    };
  });
}

describe('ABLP-4438 transport close attribution', () => {
  it('records a Runtime supersede close so it is not mistaken for a network drop', async () => {
    const url = await serverThatCloses(4000, 'superseded');
    const client = await connectedClient(url);
    const disconnected = waitForDisconnect(client);

    await disconnected;

    expect(client.getLastClose()).toEqual(
      expect.objectContaining({ code: 4000, reason: 'superseded' }),
    );
  });

  it.each([
    [4001, 'Authentication required'],
    [4003, 'Tenant membership required'],
    [4029, 'Too many connections'],
  ])('records the %s close code Runtime sent', async (code, reason) => {
    const url = await serverThatCloses(code, reason);
    const client = await connectedClient(url);
    const disconnected = waitForDisconnect(client);

    await disconnected;

    expect(client.getLastClose()?.code).toBe(code);
  });

  it('reports no close attribution before anything has closed', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const client = await connectedClient(`ws://127.0.0.1:${port}`);

    expect(client.getLastClose()).toBeUndefined();
  });
});
