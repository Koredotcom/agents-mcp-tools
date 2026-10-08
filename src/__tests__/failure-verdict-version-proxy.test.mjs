/**
 * ABLP-5772 LLD D-8: the test-only failure-rule version proxy that drives
 * E2E-7's mismatch lane. Exercised against a real in-process HTTP server
 * standing in for the Runtime's wire (the full E2E-7 lane puts it in front of
 * a real Runtime).
 */
import http from 'node:http';
import net from 'node:net';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import {
  rewriteFailureRuleVersion,
  startFailureVerdictVersionProxy,
} from '../../scripts/failure-verdict-version-proxy.mjs';

const closers = [];
afterEach(async () => {
  while (closers.length) await closers.pop()();
});

async function startUpstream(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      handler(req, res);
    });
  });
  server.on('upgrade', (req, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n',
    );
    socket.on('data', (chunk) => socket.write(chunk));
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  closers.push(
    () =>
      new Promise((resolveClose) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolveClose());
      }),
  );
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

async function startProxy(target, failureRuleVersion = 2) {
  const proxy = await startFailureVerdictVersionProxy({ target, failureRuleVersion });
  closers.push(() => proxy.close());
  return proxy;
}

const tracesBody = {
  success: true,
  total: 2,
  traces: [
    { id: 'e1', isFailure: true },
    { id: 'e2', isFailure: false },
  ],
  _meta: { source: 'clickhouse_platform_events', failureRuleVersion: 1 },
};

describe('failure-verdict version proxy (D-8)', () => {
  it('replaces only _meta.failureRuleVersion in a JSON response', async () => {
    const upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'x-runtime': 'yes' });
      res.end(JSON.stringify(tracesBody));
    });
    const proxy = await startProxy(upstream.url, 7);

    const response = await fetch(`${proxy.url}/api/projects/p/sessions/s/traces?hasError=true`);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('x-runtime')).toBe('yes');
    expect(body).toEqual({ ...tracesBody, _meta: { ...tracesBody._meta, failureRuleVersion: 7 } });
    expect(proxy.stats.rewritten).toBe(1);
  });

  it('forwards method, path, query, body and auth unchanged, asking for an unencoded body', async () => {
    const upstream = await startUpstream((_req, res) => {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end('{"success":true}');
    });
    const proxy = await startProxy(upstream.url);

    const response = await fetch(`${proxy.url}/api/x?a=1&b=two`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer abc',
        'content-type': 'application/json',
        'accept-encoding': 'gzip',
      },
      body: '{"q":1}',
    });

    expect(response.status).toBe(201);
    expect(upstream.seen).toHaveLength(1);
    expect(upstream.seen[0]).toMatchObject({
      method: 'POST',
      url: '/api/x?a=1&b=two',
      body: '{"q":1}',
    });
    expect(upstream.seen[0].headers.authorization).toBe('Bearer abc');
    expect(upstream.seen[0].headers['accept-encoding']).toBe('identity');
    expect(proxy.stats.rewritten).toBe(0);
  });

  it('passes a JSON body without a version, and a non-JSON body, byte for byte', async () => {
    const plain = 'not json { "_meta": { "failureRuleVersion": 1 } }';
    const noVersion = '{"success":true,"_meta":{"source":"memory"}}';
    const upstream = await startUpstream((req, res) => {
      if (req.url === '/text') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(plain);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(noVersion);
      }
    });
    const proxy = await startProxy(upstream.url);

    expect(await (await fetch(`${proxy.url}/text`)).text()).toBe(plain);
    expect(await (await fetch(`${proxy.url}/json`)).text()).toBe(noVersion);
    // Positive control: the same proxy does rewrite when the version is present.
    expect(rewriteFailureRuleVersion(JSON.stringify(tracesBody), 2)).toContain(
      '"failureRuleVersion":2',
    );
    expect(proxy.stats.rewritten).toBe(0);
  });

  it('answers 502 with an error envelope when the Runtime is unreachable', async () => {
    const closed = await startUpstream(() => {});
    const port = new URL(closed.url).port;
    await closers.pop()();
    const proxy = await startProxy(`http://127.0.0.1:${port}`);

    const response = await fetch(`${proxy.url}/health/live`);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      success: false,
      error: { code: 'PROXY_UPSTREAM_UNAVAILABLE', message: 'Upstream Runtime unavailable.' },
    });
  });

  it('tunnels an upgrade (the MCP WebSocket) unchanged', async () => {
    const upstream = await startUpstream(() => {});
    const proxy = await startProxy(upstream.url);

    const echoed = await new Promise((resolveEcho, rejectEcho) => {
      const socket = net.connect(proxy.port, '127.0.0.1', () => {
        socket.write(
          'GET /ws HTTP/1.1\r\nHost: proxy\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n',
        );
      });
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.includes('\r\n\r\n') && !buffer.includes('ping-frame'))
          socket.write('ping-frame');
        if (buffer.includes('ping-frame')) {
          socket.destroy();
          resolveEcho(buffer);
        }
      });
      socket.on('error', rejectEcho);
    });
    expect(echoed).toContain('101 Switching Protocols');
    expect(echoed).toContain('ping-frame');
  });

  it('rejects a non-integer version and a non-http target', async () => {
    await expect(
      startFailureVerdictVersionProxy({ target: 'http://127.0.0.1:1', failureRuleVersion: 1.5 }),
    ).rejects.toThrow('non-negative integer');
    await expect(
      startFailureVerdictVersionProxy({ target: 'https://127.0.0.1:1', failureRuleVersion: 2 }),
    ).rejects.toThrow('http://');
  });

  it('is never published: the package files list excludes scripts/', async () => {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.files.some((entry) => entry === 'scripts' || entry.startsWith('scripts/'))).toBe(
      false,
    );
    expect(pkg.files).toContain('dist');
  });
});
