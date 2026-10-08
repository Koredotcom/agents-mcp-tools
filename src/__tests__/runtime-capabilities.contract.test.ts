import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { RUNTIME_DEBUG_CAPABILITIES } from '../contract/runtime-capabilities.js';

describe('Runtime historical capability contract', () => {
  it('keeps every declared route anchored to a Runtime route registration', async () => {
    const packageRoot = resolve(new URL('../../', import.meta.url).pathname);
    const [sessionsSource, diagnosticsSource] = await Promise.all([
      readFile(resolve(packageRoot, '../../apps/runtime/src/routes/sessions.ts'), 'utf8'),
      readFile(resolve(packageRoot, '../../apps/runtime/src/routes/diagnostics.ts'), 'utf8'),
    ]);

    expect(sessionsSource).toContain("basePath: '/api/projects/:projectId/sessions'");
    expect(diagnosticsSource).toContain("basePath: '/api/projects/:projectId/diagnostics'");

    const routeSources = new Map([
      ['session-list', sessionsSource],
      ['session-detail', sessionsSource],
      ['session-traces', sessionsSource],
      ['session-analysis', sessionsSource],
      ['session-trace-view', sessionsSource],
      ['session-diagnostics', diagnosticsSource],
      ['agent-diagnostics', diagnosticsSource],
    ]);
    const routeFragments = new Map([
      ['session-list', "openapi.route(\n  'get',\n  '/',"],
      ['session-detail', "openapi.route(\n  'get',\n  '/:id',"],
      ['session-traces', "openapi.route(\n  'get',\n  '/:id/traces',"],
      ['session-analysis', "openapi.route(\n  'get',\n  '/:id/analysis',"],
      ['session-trace-view', "openapi.route(\n  'get',\n  '/:id/trace-view',"],
      ['session-diagnostics', "openapi.route(\n  'get',\n  '/sessions/:sessionId',"],
      ['agent-diagnostics', "openapi.route(\n  'get',\n  '/agents/:agentName',"],
    ]);

    for (const capability of RUNTIME_DEBUG_CAPABILITIES) {
      expect(routeSources.get(capability.id)).toContain(routeFragments.get(capability.id));
    }
  });
});
