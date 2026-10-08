import { describe, expect, it, vi } from 'vitest';

import { diagnose } from '../tools/diagnose.js';
import type { DebugContext } from '../tools/index.js';

function diagnosticResponse() {
  return {
    success: true,
    data: {
      status: 'degraded',
      target: { type: 'session', id: 'session/1', agentName: 'Agent/1' },
      findings: [],
      summary: { errors: 0, warnings: 1, infos: 0, analyzersRun: ['config'] },
      config: { tools: { total: 1, bound: 1, failed: [] } },
      timestamp: '2026-09-15T00:00:00.000Z',
    },
    _meta: { evidence: { source: 'runtime.diagnostics', completeness: 'complete' } },
  };
}

function context(get: unknown): DebugContext {
  return { httpClient: { get } } as unknown as DebugContext;
}

describe('debug_diagnose Runtime contract', () => {
  it('uses the historical session route with encoded identifiers and preserves evidence', async () => {
    const get = vi.fn(async () => diagnosticResponse());

    const result = await diagnose(
      {
        projectId: 'project/1',
        sessionId: 'session/1?ended',
        depth: 'deep',
      },
      context(get),
    );

    expect(get).toHaveBeenCalledWith(
      '/api/projects/project%2F1/diagnostics/sessions/session%2F1%3Fended?depth=deep',
    );
    expect(result).toContain('Evidence: runtime.diagnostics (complete)');
    expect(result).toContain('DIAGNOSIS: Agent/1');
  });

  it('supports the agent config-only route', async () => {
    const get = vi.fn(async () => diagnosticResponse());

    const result = await diagnose(
      { projectId: 'project', agentName: 'Agent/1', configOnly: true },
      context(get),
    );

    expect(get).toHaveBeenCalledWith('/api/projects/project/diagnostics/agents/Agent%2F1');
    expect(result).toContain('INSPECT: Agent/1');
    expect(result).toContain('Evidence: runtime.diagnostics (complete)');
  });

  it('fails closed for malformed Runtime success payloads', async () => {
    const get = vi.fn(async () => ({ success: true, data: { status: 'healthy' } }));

    const result = JSON.parse(
      await diagnose({ projectId: 'project', sessionId: 'session' }, context(get)),
    );

    expect(result).toMatchObject({
      success: false,
      error: 'Diagnostic request failed: Runtime returned a malformed diagnostic response.',
    });
  });

  it('returns actionable transport failures without leaking request details', async () => {
    const get = vi.fn(async () => {
      throw new Error('GET failed: authorization=secret-token');
    });

    const result = JSON.parse(
      await diagnose({ projectId: 'project', sessionId: 'session' }, context(get)),
    );

    expect(result).toMatchObject({ success: false, hint: expect.stringContaining('runtime') });
    expect(result.error).not.toContain('secret-token');
  });
});
