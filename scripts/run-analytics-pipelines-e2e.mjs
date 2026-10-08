#!/usr/bin/env node
/** Read-only installed-package smoke test against an existing synthetic project. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = process.env.ARCH_MCP_INSTALLED_BIN;
const projectId = process.env.ARCH_MCP_TEST_PROJECT_ID;
const email = process.env.ARCH_MCP_TEST_EMAIL;
const expectedTenantId = process.env.ARCH_MCP_TEST_TENANT_ID;
if (!bin || !projectId || !email || !expectedTenantId)
  throw new Error(
    'ARCH_MCP_INSTALLED_BIN, ARCH_MCP_TEST_PROJECT_ID, ARCH_MCP_TEST_EMAIL, and ARCH_MCP_TEST_TENANT_ID are required',
  );

// Use Studio's gated local login to exercise the same identity as the prior battle.
const authResponse = await fetch('http://localhost:5173/api/auth/dev-login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email }),
  signal: AbortSignal.timeout(15_000),
});
if (!authResponse.ok) throw new Error(`Local authentication failed: HTTP ${authResponse.status}`);
const auth = await authResponse.json();
const token = auth.accessToken;
if (typeof token !== 'string') throw new Error('Refresh response has no access token');
const scope = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
if (scope.email !== email || scope.tenantId !== expectedTenantId)
  throw new Error('Local login returned an unexpected scope');

const client = new Client({ name: 'installed-analytics-pipeline-qa', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bin, '--server-url', 'http://localhost:3112', '--studio-url', 'http://localhost:5173'],
  stderr: 'pipe',
});
try {
  await client.connect(transport);
  async function call(name, args) {
    const started = performance.now();
    const response = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 60_000,
    });
    const block = response.content?.find((part) => part.type === 'text');
    const result = block ? JSON.parse(block.text) : {};
    console.log(
      JSON.stringify({
        tool: name,
        action: args.action ?? 'invoke',
        ms: Math.round(performance.now() - started),
        success: result.success !== false,
        valid: result.valid ?? result.validation?.valid,
        validationErrors: result.errors
          ?.slice(0, 8)
          .map((item) => ({ code: item.code, path: item.path, severity: item.severity })),
        catalog:
          args.action === 'templates' && Array.isArray(result.data)
            ? result.data
                .slice(0, 12)
                .map((item) => ({ id: item.id ?? item.templateId, name: item.name }))
            : undefined,
        status: result.status ?? null,
        code: result.code ?? result.error?.code ?? null,
        detail:
          result.success === false
            ? JSON.stringify(result.body ?? result.error).slice(0, 500)
            : undefined,
        keys: Object.keys(result).slice(0, 15),
      }),
    );
    return result;
  }
  const connected = await call('platform_connect', {
    serverUrl: 'http://localhost:3112',
    authToken: token,
  });
  if (connected.success === false)
    throw new Error(`MCP connection failed: ${connected.error ?? 'unknown'}`);
  await call('platform_analytics', {
    action: 'report',
    projectId,
    report: 'metrics',
    period: '7d',
  });
  await call('platform_analytics', {
    action: 'report',
    projectId,
    report: 'sessions',
    period: '7d',
    knownSource: 'production',
  });
  await call('platform_analytics', {
    action: 'report',
    projectId,
    report: 'session-metrics',
    period: '7d',
    knownSource: 'production',
  });
  await call('platform_analytics', {
    action: 'report',
    projectId,
    report: 'events',
    period: '7d',
    limit: 10,
  });
  await call('platform_analytics', {
    action: 'report',
    projectId,
    report: 'cost-breakdown',
    period: '7d',
  });
  await call('platform_analytics', {
    action: 'insights',
    projectId,
    report: 'timeseries',
    period: '7d',
  });
  await call('platform_analytics', {
    action: 'pipeline_report',
    projectId,
    pipelineType: 'sentiment_analysis',
    report: 'summary',
    period: '7d',
  });
  await call('platform_analytics', { action: 'evaluated_conversations', projectId, period: '7d' });
  const pipelineList = await call('platform_pipelines', { action: 'list', projectId });
  await call('platform_pipelines', { action: 'nodes', projectId });
  await call('platform_pipelines', { action: 'triggers', projectId });
  const templateCatalog = await call('platform_pipelines', { action: 'templates', projectId });
  await call('platform_pipelines', {
    action: 'project_runs',
    projectId,
    type: 'custom',
    limit: 10,
  });
  await call('platform_pipelines', {
    action: 'run_health',
    projectId,
    type: 'custom',
    window: '24h',
  });
  await call('platform_pipelines', {
    action: 'compare_runs',
    projectId,
    window: '24h',
    groupBy: 'pipeline',
  });
  const knowledge = await call('platform_knowledge_bases', { action: 'list', projectId });
  const bases = knowledge.knowledgeBases ?? knowledge.data?.knowledgeBases ?? knowledge.data ?? [];
  const kbId = Array.isArray(bases) ? (bases[0]?._id ?? bases[0]?.id) : null;
  if (kbId) await call('platform_ingestion_pipelines', { action: 'list', projectId, kbId });
  else
    console.log(
      JSON.stringify({
        tool: 'platform_ingestion_pipelines',
        action: 'list',
        skipped: 'No KB ID returned by list',
      }),
    );
  if (process.env.ARCH_MCP_MUTATION_QA === 'true') {
    for (const prior of pipelineList.pipelines ?? []) {
      if (
        prior.status === 'draft' &&
        typeof prior.name === 'string' &&
        prior.name.startsWith('MCP QA durable ')
      ) {
        await call('platform_pipelines', {
          action: 'delete',
          projectId,
          pipelineId: prior._id ?? prior.id,
          confirm: true,
        });
      }
    }
    const suffix = Date.now().toString(36);
    const durable = await call('platform_pipelines', {
      action: 'create',
      projectId,
      definition: {
        name: `MCP QA durable ${suffix}`,
        steps: [],
        description: 'Temporary MCP lifecycle check',
      },
    });
    if (durable.success === false) throw new Error('Durable pipeline create failed');
    const pipelineId = durable._id ?? durable.id ?? durable.pipeline?._id;
    if (!pipelineId) throw new Error('Durable create response lacks an ID');
    const saved = await call('platform_pipelines', { action: 'get', projectId, pipelineId });
    if (saved._id !== pipelineId) throw new Error('Durable pipeline readback ID mismatch');
    const updated = await call('platform_pipelines', {
      action: 'update',
      projectId,
      pipelineId,
      patch: {
        description: 'MCP QA updated',
        outputSchema: { type: 'object', properties: { score: { type: 'number' } } },
        tags: ['mcp-qa'],
      },
    });
    if (updated.success === false) throw new Error('Durable pipeline update failed');
    const readback = await call('platform_pipelines', { action: 'get', projectId, pipelineId });
    if (
      readback.description !== 'MCP QA updated' ||
      readback.outputSchema?.properties?.score?.type !== 'number' ||
      !readback.tags?.includes('mcp-qa')
    )
      throw new Error('Durable pipeline update was not persisted');
    const removed = await call('platform_pipelines', {
      action: 'delete',
      projectId,
      pipelineId,
      confirm: true,
    });
    if (removed.success === false) throw new Error('Durable pipeline delete failed');
    if (process.env.ARCH_MCP_CLONE_QA === 'true') {
      const template = templateCatalog.data?.find((item) => item.id === 'quality-evaluator');
      if (!template) throw new Error('Quality evaluator template is unavailable');
      const cloned = await call('platform_pipelines', {
        action: 'clone_template',
        projectId,
        templateId: template.id,
        name: `MCP QA cloned ${suffix}`,
      });
      if (cloned.success === false) throw new Error('Template clone failed');
      const cloneId = cloned._id ?? cloned.id;
      if (!cloneId || !Array.isArray(cloned.nodes) || cloned.nodes.length === 0)
        throw new Error('Template clone lacks graph nodes');
      const cloneReadback = await call('platform_pipelines', {
        action: 'get',
        projectId,
        pipelineId: cloneId,
      });
      if (cloneReadback._id !== cloneId || cloneReadback.projectId !== projectId)
        throw new Error('Template clone readback mismatch');
      const activated = await call('platform_pipelines', {
        action: 'activate',
        projectId,
        pipelineId: cloneId,
      });
      if (activated.success !== false) {
        const activeReadback = await call('platform_pipelines', {
          action: 'get',
          projectId,
          pipelineId: cloneId,
        });
        if (activeReadback.status !== 'active')
          throw new Error('Activated template did not become active');
        const deactivated = await call('platform_pipelines', {
          action: 'deactivate',
          projectId,
          pipelineId: cloneId,
        });
        if (deactivated.success === false) throw new Error('Cloned pipeline deactivation failed');
      }
      const cloneRemoved = await call('platform_pipelines', {
        action: 'delete',
        projectId,
        pipelineId: cloneId,
        confirm: true,
      });
      if (cloneRemoved.success === false) throw new Error('Template clone delete failed');
    }
    if (!kbId) throw new Error('No Knowledge Base for ingestion lifecycle check');
    const custom = await call('platform_ingestion_pipelines', {
      action: 'create',
      projectId,
      kbId,
      name: `MCP QA ingestion ${suffix}`,
      description: 'Temporary MCP lifecycle check',
    });
    if (custom.success === false) throw new Error('Ingestion pipeline create failed');
    const ingestionId = custom.pipeline?._id ?? custom.pipeline?.id;
    if (!ingestionId) throw new Error('Ingestion create response lacks an ID');
    const ingestUpdated = await call('platform_ingestion_pipelines', {
      action: 'update',
      projectId,
      kbId,
      pipelineId: ingestionId,
      patch: { description: 'MCP QA updated' },
    });
    if (ingestUpdated.success === false || ingestUpdated.pipeline?.description !== 'MCP QA updated')
      throw new Error('Ingestion update not persisted');
    const ingestionValidation = await call('platform_ingestion_pipelines', {
      action: 'validate',
      projectId,
      kbId,
      definition: ingestUpdated.pipeline,
    });
    if (ingestionValidation.valid !== true)
      throw new Error('Ingestion candidate failed validation');
    await call('platform_ingestion_pipelines', {
      action: 'test_selection',
      projectId,
      kbId,
      pipelineId: ingestionId,
      document: { name: 'receipt.pdf', extension: 'pdf', mimeType: 'application/pdf' },
    });
    if (process.env.ARCH_MCP_PUBLISH_QA === 'true') {
      const published = await call('platform_ingestion_pipelines', {
        action: 'publish',
        projectId,
        kbId,
        pipelineId: ingestionId,
        confirm: true,
      });
      if (published.success === false) throw new Error('Ingestion pipeline publish failed');
      await call('platform_ingestion_pipelines', {
        action: 'fallback_status',
        projectId,
        kbId,
        pipelineId: ingestionId,
      });
    }
    const ingestRemoved = await call('platform_ingestion_pipelines', {
      action: 'delete',
      projectId,
      kbId,
      pipelineId: ingestionId,
      confirm: true,
    });
    if (ingestRemoved.success === false) throw new Error('Ingestion pipeline delete failed');
  }
} finally {
  await client.close();
}
