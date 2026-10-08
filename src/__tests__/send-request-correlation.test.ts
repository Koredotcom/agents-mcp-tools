/**
 * ABLP-4438 — each send must resolve with its own answer.
 *
 * The client latched onto whatever `response_start` arrived next for the
 * session and resolved on the matching `response_end`, so two messages in
 * flight resolved off one frame: both callers got the same text, and the first
 * was told its question had been answered when the reply belonged to the
 * second. Autodoc reported this as a message returning "" with no queued
 * status. Reproduced on develop: identical messageId and identical response
 * across both calls, three runs out of three.
 *
 * Runtime now echoes the caller's id as `requestMessageId`, so a reply can be
 * matched to the request that caused it. Absence of the field must keep the
 * historical behaviour, or an older Runtime would strand every send.
 *
 * Uses a real in-process WebSocket server, per the package's testing pattern.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { WebSocketClient } from '../client/websocket-client.js';
import { SessionStore } from '../store/session-store.js';
import { TraceStore } from '../store/trace-store.js';
import type { DebugContext } from '../tools/index.js';
import { sendMessage } from '../tools/interaction.js';

const servers: WebSocketServer[] = [];
const clients: WebSocketClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
});

const SESSION = 'session-under-test';

/**
 * Stands in for Runtime: collects inbound sends, then answers them in the given
 * order with frames that echo each caller's id.
 */
async function runtimeStub(options: {
  echoRequestId: boolean;
  replyOrder: 'reverse' | 'forward';
  /** How many sends to collect before answering. */
  replyAfter?: number;
}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  await new Promise<void>((r) => server.once('listening', () => r()));

  const received: Array<{ text: string; messageId?: string }> = [];
  server.on('connection', (socket: WsSocket) => {
    socket.on('message', (raw) => {
      let msg: { type?: string; text?: string; messageId?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type !== 'send_message') return;
      received.push({ text: msg.text ?? '', messageId: msg.messageId });
      if (received.length < (options.replyAfter ?? 2)) return;

      const order = options.replyOrder === 'reverse' ? [...received].reverse() : received;
      for (const [i, req] of order.entries()) {
        const runtimeMessageId = `runtime-msg-${i}`;
        const echo = options.echoRequestId ? { requestMessageId: req.messageId } : {};
        socket.send(
          JSON.stringify({
            type: 'response_start',
            sessionId: SESSION,
            messageId: runtimeMessageId,
            ...echo,
          }),
        );
        socket.send(
          JSON.stringify({
            type: 'response_end',
            sessionId: SESSION,
            messageId: runtimeMessageId,
            fullText: `answer to: ${req.text}`,
            ...echo,
          }),
        );
      }
    });
  });
  const { port } = server.address() as AddressInfo;
  return `ws://127.0.0.1:${port}`;
}

async function contextFor(url: string) {
  const client = new WebSocketClient({ url, reconnect: false });
  clients.push(client);
  client.setAuthToken('test-token');
  await client.connect();
  const ctx = {
    wsClient: new WebSocketClient({ url: 'ws://unused', reconnect: false }),
    httpClient: {},
    sessionStore: new SessionStore(),
    traceStore: new TraceStore(),
    authenticate: vi.fn(),
    sessionConnections: {
      createForLoad: vi.fn(),
      register: vi.fn(),
      get: vi.fn(() => client),
      discard: vi.fn(),
      clear: vi.fn(),
    },
  } as unknown as DebugContext;
  ctx.sessionStore.createSession(SESSION, 'agent');
  return ctx;
}

describe('ABLP-4438 send/response correlation', () => {
  it('gives each concurrent send its own answer, even when replies arrive out of order', async () => {
    const url = await runtimeStub({ echoRequestId: true, replyOrder: 'reverse' });
    const ctx = await contextFor(url);

    const [first, second] = await Promise.all([
      sendMessage(
        { text: 'where is my order', sessionId: SESSION, waitForResponse: true, timeout: 5_000 },
        ctx,
      ),
      sendMessage(
        { text: 'cancel it instead', sessionId: SESSION, waitForResponse: true, timeout: 5_000 },
        ctx,
      ),
    ]);

    expect(JSON.parse(first).response).toBe('answer to: where is my order');
    expect(JSON.parse(second).response).toBe('answer to: cancel it instead');
    // The defect showed up as both calls sharing one frame identity.
    expect(JSON.parse(first).messageId).not.toBe(JSON.parse(second).messageId);
  });

  it('still resolves a send against an older Runtime that does not echo the request id', async () => {
    // The npm package versions independently of the platform, so a new client
    // routinely runs against a Runtime with no `requestMessageId`. The fallback
    // exists so that caller is answered rather than stranded.
    const url = await runtimeStub({
      echoRequestId: false,
      replyOrder: 'forward',
      replyAfter: 1,
    });
    const ctx = await contextFor(url);

    const only = JSON.parse(
      await sendMessage(
        { text: 'one', sessionId: SESSION, waitForResponse: true, timeout: 5_000 },
        ctx,
      ),
    );

    expect(only.success).toBe(true);
    expect(only.response).toBe('answer to: one');
  });

  it('does not claim correlation it cannot have against an older Runtime', async () => {
    // Asserting only `success` here would pass while both callers received the
    // SAME answer — the exact signature of the defect. State the limit instead:
    // without the echoed id the historical latch is all there is, so two sends
    // resolved from one turn's frames are indistinguishable. Runtime preempts or
    // rejects a second concurrent send on this transport, so this is a property
    // of the fallback rather than a reachable production interleaving.
    const url = await runtimeStub({ echoRequestId: false, replyOrder: 'forward' });
    const ctx = await contextFor(url);

    const [first, second] = await Promise.all([
      sendMessage({ text: 'one', sessionId: SESSION, waitForResponse: true, timeout: 5_000 }, ctx),
      sendMessage({ text: 'two', sessionId: SESSION, waitForResponse: true, timeout: 5_000 }, ctx),
    ]);

    const a = JSON.parse(first);
    const b = JSON.parse(second);
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    // Both answered from the first turn: the fallback cannot separate them.
    expect(a.messageId).toBe(b.messageId);
    expect(a.response).toBe(b.response);
  });
});
