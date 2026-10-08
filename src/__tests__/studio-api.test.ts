import { describe, expect, it } from 'vitest';
import {
  buildStudioHeaders,
  deriveStudioUrl,
  formatStudioFailure,
  postStudioJson,
  readResponseBody,
  requestStudioJson,
  StudioResponseTooLargeError,
  StudioResponseBodyTimeoutError,
} from '../utils/studio-api.js';
import type { DebugContext } from '../tools/index.js';

describe('deriveStudioUrl', () => {
  it('keeps remote deployments on the connected origin', () => {
    expect(deriveStudioUrl('https://agents-dev.kore.ai')).toBe('https://agents-dev.kore.ai');
  });

  it('does not rewrite explicit remote ports to the local Studio port', () => {
    expect(deriveStudioUrl('https://agents-dev.kore.ai:8443')).toBe(
      'https://agents-dev.kore.ai:8443',
    );
  });

  it('rewrites explicit local runtime ports to the local Studio port', () => {
    expect(deriveStudioUrl('http://localhost:3112')).toBe('http://localhost:5173');
    expect(deriveStudioUrl('http://127.0.0.1:3112')).toBe('http://127.0.0.1:5173');
  });

  it('returns unparsable URLs unchanged', () => {
    expect(deriveStudioUrl('not a url')).toBe('not a url');
  });
});

describe('buildStudioHeaders', () => {
  it('includes the derived Studio origin for server-side Studio API calls', () => {
    const ctx = {
      httpClient: {
        getBaseUrl: () => 'http://localhost:3112',
        getAuthToken: () => 'token-123',
      },
    } as unknown as DebugContext;

    expect(buildStudioHeaders(ctx)).toEqual({
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
      Authorization: 'Bearer token-123',
    });
  });

  it('prefers an explicit split-port Studio origin', () => {
    const ctx = {
      studioBaseUrl: 'http://127.0.0.1:15173',
      httpClient: {
        getBaseUrl: () => 'http://127.0.0.1:13112',
        getAuthToken: () => 'token-123',
      },
    } as unknown as DebugContext;

    expect(buildStudioHeaders(ctx)).toMatchObject({ Origin: 'http://127.0.0.1:15173' });
  });
});

describe('requestStudioJson', () => {
  const boundedContext = {
    httpClient: {
      getBaseUrl: () => 'http://localhost:3112',
      getAuthToken: () => 'test-token',
    },
  } as unknown as DebugContext;

  it('rejects declared and streamed oversized responses without exposing the body', async () => {
    const declared = requestStudioJson(
      boundedContext,
      { method: 'GET', path: '/api/test', maxResponseBytes: 8 },
      {
        fetchWithTimeout: async () =>
          new Response('private_key=secret', { headers: { 'Content-Length': '18' } }),
      },
    );
    await expect(declared).rejects.toBeInstanceOf(StudioResponseTooLargeError);

    const streamed = requestStudioJson(
      boundedContext,
      { method: 'GET', path: '/api/test', maxResponseBytes: 8 },
      {
        fetchWithTimeout: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('private_'));
                controller.enqueue(new TextEncoder().encode('key=secret'));
                controller.close();
              },
            }),
          ),
      },
    );
    await expect(streamed).rejects.toBeInstanceOf(StudioResponseTooLargeError);
  });

  it('times out a response body that stalls after headers', async () => {
    const stalled = requestStudioJson(
      boundedContext,
      { method: 'GET', path: '/api/test', maxResponseBytes: 1024, bodyTimeoutMs: 20 },
      {
        fetchWithTimeout: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{'));
              },
            }),
          ),
      },
    );
    await expect(stalled).rejects.toBeInstanceOf(StudioResponseBodyTimeoutError);
  });

  it('routes builder requests to an explicit split-port Studio origin', async () => {
    const calls: string[] = [];
    const ctx = {
      studioBaseUrl: 'http://127.0.0.1:15173',
      httpClient: {
        getBaseUrl: () => 'http://127.0.0.1:13112',
        getAuthToken: () => 'token-123',
      },
    } as unknown as DebugContext;

    const result = await requestStudioJson(
      ctx,
      { method: 'GET', path: '/api/arch-mcp/capabilities' },
      {
        fetchWithTimeout: async (url) => {
          calls.push(url);
          return new Response('{}', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(calls).toEqual(['http://127.0.0.1:15173/api/arch-mcp/capabilities']);
  });

  it('supports empty and non-JSON bodies without weakening request defaults', async () => {
    expect(await readResponseBody(new Response(''))).toBeNull();
    expect(await readResponseBody(new Response('plain response'))).toBe('plain response');

    const calls: Array<{ url: string; options?: RequestInit; timeoutMs?: number }> = [];
    const ctx = {
      httpClient: {
        getBaseUrl: () => 'https://agents-dev.kore.ai',
        getAuthToken: () => undefined,
      },
    } as unknown as DebugContext;
    const result = await postStudioJson(ctx, '/api/test', { ok: true }, undefined, {
      fetchWithTimeout: async (url, options, timeoutMs) => {
        calls.push({ url, options, timeoutMs });
        return new Response(null, { status: 204 });
      },
    });

    expect(result).toMatchObject({ ok: true, body: null });
    expect(calls[0]).toMatchObject({
      url: 'https://agents-dev.kore.ai/api/test',
      options: { method: 'POST', body: '{"ok":true}' },
      timeoutMs: 30_000,
    });
  });

  it('treats a failed body read as empty and preserves the existing 404 guidance', async () => {
    const unreadable = new Response(
      new ReadableStream({
        pull() {
          throw new Error('private_key=secret');
        },
      }),
    );
    expect(await readResponseBody(unreadable)).toBeNull();
    const failure = formatStudioFailure('/api/missing', {
      status: 404,
      statusText: 'Not Found',
      body: { token: 'secret' },
    });
    expect(JSON.parse(failure)).toMatchObject({ success: false, status: 404 });
    expect(failure).toContain('import contract');
    expect(failure).not.toContain('secret');
  });

  it('preserves Retry-After in the shared Studio failure formatter', () => {
    expect(
      JSON.parse(
        formatStudioFailure('/api/projects/p/integrations', {
          status: 429,
          statusText: 'Too Many Requests',
          body: { error: 'Rate limited' },
          retryAfter: '23',
        }),
      ),
    ).toMatchObject({ success: false, status: 429, retryAfter: '23' });
  });
});
