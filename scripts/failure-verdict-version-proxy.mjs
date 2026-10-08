#!/usr/bin/env node
/**
 * Test-only failure-rule version proxy (ABLP-5772 LLD D-8, test spec E2E-7).
 *
 * E2E-7's mismatch lane needs a Runtime that reports a failure rule version
 * other than the one in mcp-debug's generated copy, without a product flag, an
 * env var in the published package, or an edit to the committed generated
 * file. This proxy sits between mcp-debug and a real Runtime: every request is
 * forwarded unchanged, and in a JSON response whose body carries
 * `_meta.failureRuleVersion` that one number is replaced. Everything else —
 * status, headers, other bodies, WebSocket upgrades — passes through.
 *
 * It lives in `scripts/`, which the package's `files` list does not publish.
 *
 * Usage (standalone):
 *   node scripts/failure-verdict-version-proxy.mjs --target http://127.0.0.1:13212 --version 2 [--port 0]
 */
import http from 'node:http';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

/** Hop-by-hop headers (RFC 9110 §7.6.1) are never forwarded. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function forwardableHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
}

function isJsonResponse(headers) {
  const type = String(headers['content-type'] ?? '').toLowerCase();
  return type.includes('application/json') || type.includes('+json');
}

/**
 * Replace `_meta.failureRuleVersion` in a JSON body. Returns the new body, or
 * `null` when the body is not JSON or carries no numeric version (it is then
 * forwarded byte-for-byte).
 */
export function rewriteFailureRuleVersion(bodyText, failureRuleVersion) {
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const meta =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed._meta : undefined;
  if (!meta || typeof meta !== 'object' || typeof meta.failureRuleVersion !== 'number') {
    return null;
  }
  meta.failureRuleVersion = failureRuleVersion;
  return JSON.stringify(parsed);
}

/**
 * Start the proxy. Resolves to `{ url, port, stats, close }`; `stats.rewritten`
 * counts responses whose version was replaced, so a caller can prove the
 * mismatch it asserts was actually injected.
 */
export async function startFailureVerdictVersionProxy({
  target,
  failureRuleVersion,
  host = '127.0.0.1',
  port = 0,
}) {
  const upstream = new URL(target);
  if (upstream.protocol !== 'http:') {
    throw new Error('failure-verdict-version-proxy forwards to an http:// Runtime only.');
  }
  if (!Number.isSafeInteger(failureRuleVersion) || failureRuleVersion < 0) {
    throw new Error('failureRuleVersion must be a non-negative integer.');
  }
  const upstreamPort = Number(upstream.port || 80);
  const stats = { requests: 0, rewritten: 0 };
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    stats.requests += 1;
    const headers = forwardableHeaders(req.headers);
    headers.host = upstream.host;
    // An encoded body cannot be rewritten; ask the Runtime for identity.
    headers['accept-encoding'] = 'identity';
    const upstreamReq = http.request(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstreamPort,
        method: req.method,
        path: req.url,
        headers,
      },
      (upstreamRes) => {
        const responseHeaders = forwardableHeaders(upstreamRes.headers);
        const encoded =
          upstreamRes.headers['content-encoding'] &&
          upstreamRes.headers['content-encoding'] !== 'identity';
        if (!isJsonResponse(upstreamRes.headers) || encoded) {
          res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
          upstreamRes.on('error', (error) => res.destroy(error));
          upstreamRes.pipe(res);
          return;
        }
        const chunks = [];
        upstreamRes.on('data', (chunk) => chunks.push(chunk));
        upstreamRes.on('error', (error) => res.destroy(error));
        upstreamRes.on('end', () => {
          const original = Buffer.concat(chunks);
          const rewritten = rewriteFailureRuleVersion(
            original.toString('utf8'),
            failureRuleVersion,
          );
          const body = rewritten === null ? original : Buffer.from(rewritten, 'utf8');
          if (rewritten !== null) stats.rewritten += 1;
          delete responseHeaders['content-length'];
          responseHeaders['content-length'] = String(body.length);
          res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
          res.end(body);
        });
      },
    );
    upstreamReq.on('error', (error) => {
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          success: false,
          error: { code: 'PROXY_UPSTREAM_UNAVAILABLE', message: 'Upstream Runtime unavailable.' },
        }),
      );
    });
    req.pipe(upstreamReq);
  });

  // WebSocket and other upgrades are tunnelled unchanged.
  server.on('upgrade', (req, clientSocket, head) => {
    const upstreamSocket = net.connect(upstreamPort, upstream.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = name.toLowerCase() === 'host' ? upstream.host : req.rawHeaders[i + 1];
        lines.push(`${name}: ${value}`);
      }
      upstreamSocket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
    const closeBoth = () => {
      upstreamSocket.destroy();
      clientSocket.destroy();
    };
    upstreamSocket.on('error', closeBoth);
    clientSocket.on('error', closeBoth);
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : port;

  return {
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    stats,
    close: () =>
      new Promise((resolveClose) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolveClose());
      }),
  };
}

function parseCliArgs(argv) {
  const args = { target: '', version: NaN, port: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') args.target = argv[++i] ?? '';
    else if (arg === '--version') args.version = Number(argv[++i]);
    else if (arg === '--port') args.port = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.target || !Number.isSafeInteger(args.version)) {
    throw new Error(
      'Usage: failure-verdict-version-proxy.mjs --target <url> --version <n> [--port <n>]',
    );
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const proxy = await startFailureVerdictVersionProxy({
      target: args.target,
      failureRuleVersion: args.version,
      port: args.port,
    });
    console.log(
      JSON.stringify({ url: proxy.url, target: args.target, failureRuleVersion: args.version }),
    );
    const shutdown = () => {
      proxy.close().then(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
