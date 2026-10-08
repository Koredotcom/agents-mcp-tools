#!/usr/bin/env node
/** Installed-package MCP smoke against a run-owned local project. */
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const studioUrl = 'http://localhost:5173';
const runtimeUrl = 'http://localhost:3112';
const bin = process.env.ARCH_MCP_INSTALLED_BIN;
const loginFile = process.env.ARCH_MCP_LOGIN_FILE;
if (!bin || !loginFile)
  throw new Error('ARCH_MCP_INSTALLED_BIN and ARCH_MCP_LOGIN_FILE are required');
const login = JSON.parse(await readFile(loginFile, 'utf8'));
const token = login.accessToken;
if (typeof token !== 'string' || !token) throw new Error('Login file has no accessToken');

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const results = [];
let projectId;
let otherProjectId;
let client;
async function studio(method, path, body) {
  const response = await fetch(`${studioUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: studioUrl,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      `${method} ${path} returned ${response.status}: ${JSON.stringify(value).slice(0, 300)}`,
    );
  return value;
}
async function call(name, args) {
  const started = performance.now();
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 45_000 });
  const text = response.content?.find((part) => part.type === 'text')?.text;
  const value = typeof text === 'string' ? JSON.parse(text) : {};
  const result = {
    tool: name,
    action: args.action ?? null,
    success: !response.isError && value.success !== false && !value.error,
    status: value.status ?? null,
    code: value.code ?? null,
    error: typeof value.error === 'string' ? value.error.slice(0, 220) : (value.error ?? null),
    durationMs: Math.round(performance.now() - started),
    keys: Object.keys(value).slice(0, 12),
  };
  results.push(result);
  console.log(JSON.stringify(result));
  return value;
}
function assertOk(value, label) {
  if (value.success === false || value.error)
    throw new Error(
      `${label} failed: ${typeof value.error === 'string' ? value.error : JSON.stringify(value.error ?? value).slice(0, 240)}`,
    );
}

try {
  const created = await studio('POST', '/api/projects', {
    name: `MCP Complete Surfaces QA ${runId}`,
  });
  projectId = created.project?.id ?? created.data?.id ?? created.id;
  if (typeof projectId !== 'string') throw new Error('Project creation returned no ID');
  const otherCreated = await studio('POST', '/api/projects', { name: `MCP Isolation QA ${runId}` });
  otherProjectId = otherCreated.project?.id ?? otherCreated.data?.id ?? otherCreated.id;
  if (typeof otherProjectId !== 'string')
    throw new Error('Isolation project creation returned no ID');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, '--server-url', runtimeUrl, '--studio-url', studioUrl],
    stderr: 'pipe',
  });
  client = new Client({ name: 'complete-surfaces-live', version: '1.0.0' });
  await client.connect(transport);
  const listed = await client.listTools();
  const serializedTools = JSON.stringify(listed.tools);
  if (serializedTools === undefined) throw new Error('MCP tools could not be serialized');
  console.log(
    JSON.stringify({
      discoveryCount: listed.tools.length,
      discoveryBytes: Buffer.byteLength(serializedTools),
      installedBin: bin,
    }),
  );
  assertOk(await call('platform_connect', { serverUrl: runtimeUrl, authToken: token }), 'connect');
  for (const [tool, action] of [
    ['platform_knowledge_bases', 'list'],
    ['platform_prompt_library', 'list'],
    ['platform_feedback_templates', 'list'],
    ['platform_integrations', 'list'],
    ['platform_memory', 'list_declarations'],
    ['platform_inbox', 'list'],
    ['platform_alerts', 'list'],
    ['platform_deployments', 'list'],
    ['platform_behavior_profiles', 'list'],
    ['platform_guardrails', 'list_policies'],
    ['platform_insights_generator', 'info'],
  ]) {
    assertOk(await call(tool, { action, projectId }), `${tool}:${action}`);
  }
  const profileName = `McpProfile_${runId}`;
  const profile = await call('platform_behavior_profiles', {
    action: 'create',
    projectId,
    profile: { mode: 'structured', name: profileName, priority: 1, whenExpression: 'true' },
  });
  assertOk(profile, 'profile create');
  if (profile.success !== false) {
    assertOk(
      await call('platform_behavior_profiles', { action: 'get', projectId, profileName }),
      'profile get',
    );
    const independent = await studio(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/behavior-profiles/${encodeURIComponent(profileName)}`,
    );
    const foundName = independent.profile?.name ?? independent.data?.name ?? independent.name;
    if (foundName !== profileName)
      throw new Error('Independent profile readback did not match created name');
  }
  const kbName = `McpKB_${runId}`;
  const kb = await call('platform_knowledge_bases', {
    action: 'create',
    projectId,
    name: kbName,
    description: 'Isolated local MCP live test',
  });
  assertOk(kb, 'KB create');
  const kbId =
    kb.data?._id ?? kb.data?.id ?? kb.knowledgeBase?._id ?? kb.knowledgeBase?.id ?? kb.id;
  if (typeof kbId !== 'string') throw new Error('KB creation returned no ID');
  const wrongProjectKb = await call('platform_knowledge_bases', {
    action: 'get',
    projectId: otherProjectId,
    kbId,
  });
  if (wrongProjectKb.code !== 'PROJECT_MISMATCH')
    throw new Error('Cross-project KB ID was not rejected');
  if (kb.success !== false && typeof kbId === 'string') {
    assertOk(await call('platform_knowledge_bases', { action: 'get', projectId, kbId }), 'KB get');
    const independent = await studio(
      'GET',
      `/api/search-ai/knowledge-bases/${encodeURIComponent(kbId)}`,
    );
    const foundName = independent.data?.name ?? independent.knowledgeBase?.name ?? independent.name;
    if (foundName !== kbName) throw new Error('Independent KB readback did not match created name');
    assertOk(
      await call('platform_knowledge_bases', { action: 'health', projectId, kbId }),
      'KB health',
    );
    assertOk(
      await call('platform_knowledge_bases', { action: 'activity', projectId, kbId }),
      'KB activity',
    );
    const indexId = kb.knowledgeBase?.searchIndexId;
    if (typeof indexId !== 'string' || !indexId)
      throw new Error('KB create did not return its linked index ID');
    const wrongProjectIndex = await call('platform_knowledge_bases', {
      action: 'list_sources',
      projectId: otherProjectId,
      indexId,
    });
    if (wrongProjectIndex.code !== 'PROJECT_MISMATCH')
      throw new Error('Cross-project source index was not rejected');
    assertOk(
      await call('platform_knowledge_bases', { action: 'list_sources', projectId, indexId }),
      'source list',
    );
    const sourceName = `McpSource_${runId}`;
    const source = await call('platform_knowledge_bases', {
      action: 'create_source',
      projectId,
      indexId,
      source: { name: sourceName, sourceType: 'manual' },
    });
    assertOk(source, 'source create');
    const sourceId = source.source?._id ?? source.source?.id ?? source.data?._id ?? source.id;
    if (source.success !== false && typeof sourceId === 'string') {
      const sourceList = await call('platform_knowledge_bases', {
        action: 'list_sources',
        projectId,
        indexId,
      });
      assertOk(sourceList, 'source readback');
      const sources = sourceList.sources ?? sourceList.data?.sources ?? [];
      if (!Array.isArray(sources) || !sources.some((item) => item.name === sourceName))
        throw new Error('Linked KB source was not listed after creation');
      assertOk(
        await call('platform_knowledge_bases', {
          action: 'delete_source',
          projectId,
          indexId,
          sourceId,
          confirm: true,
        }),
        'source delete',
      );
    } else if (source.success !== false) throw new Error('Source creation returned no ID');
  }
  const promptName = `McpPrompt_${runId}`;
  const prompt = await call('platform_prompt_library', {
    action: 'create',
    projectId,
    definition: {
      name: promptName,
      initialVersion: { template: 'Help the customer with {{topic}}.', variables: ['topic'] },
    },
  });
  assertOk(prompt, 'prompt create');
  const promptId =
    prompt.data?.prompt?.id ??
    prompt.data?.prompt?._id ??
    prompt.data?.id ??
    prompt.data?._id ??
    prompt.prompt?.id ??
    prompt.prompt?._id ??
    prompt.id;
  if (prompt.success !== false && typeof promptId === 'string') {
    assertOk(
      await call('platform_prompt_library', { action: 'get', projectId, promptId }),
      'prompt get',
    );
    assertOk(
      await call('platform_prompt_library', { action: 'list_versions', projectId, promptId }),
      'prompt versions',
    );
    const independent = await studio(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-library/prompts/${encodeURIComponent(promptId)}`,
    );
    const foundName =
      independent.data?.prompt?.name ??
      independent.data?.name ??
      independent.prompt?.name ??
      independent.name;
    if (foundName !== promptName)
      throw new Error('Independent prompt readback did not match created name');
  } else if (prompt.success !== false) throw new Error('Prompt creation returned no ID');
  const templateName = `McpTemplate_${runId}`;
  const template = await call('platform_feedback_templates', {
    action: 'create',
    projectId,
    definition: {
      name: templateName,
      ratingType: 'thumbs',
      strings: { prompt: 'Was this useful?' },
      comment: { visibility: 'never' },
      voiceCapture: 'not_on_voice',
    },
  });
  assertOk(template, 'template create');
  const templateId = template.data?._id ?? template.data?.id ?? template.id;
  if (template.success !== false && typeof templateId === 'string') {
    assertOk(
      await call('platform_feedback_templates', { action: 'get', projectId, templateId }),
      'template get',
    );
    const independent = await studio(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/survey-templates/${encodeURIComponent(templateId)}`,
    );
    const foundName = independent.data?.name ?? independent.name;
    if (foundName !== templateName)
      throw new Error('Independent template readback did not match created name');
  } else if (template.success !== false) throw new Error('Template creation returned no ID');
  assertOk(
    await call('platform_alerts', { action: 'metrics', projectId, subject: 'others' }),
    'alert metrics',
  );
  const alert = await call('platform_alerts', {
    action: 'create',
    projectId,
    rule: {
      name: `McpAlert_${runId}`,
      metricId: 'others.workflow_failure_count',
      subject: 'others',
      condition: 'gt',
      threshold: 0,
      channels: [{ type: 'email', config: { recipients: ['qa@e2e-smoke.test'] } }],
      enabled: false,
    },
  });
  assertOk(alert, 'alert create');
  const alertId =
    alert.data?.id ??
    alert.data?._id ??
    alert.data?.alert?.id ??
    alert.data?.alert?._id ??
    alert.alert?.id ??
    alert.id;
  if (typeof alertId !== 'string') throw new Error('Alert creation returned no ID');
  if (alert.success !== false && typeof alertId === 'string') {
    assertOk(
      await call('platform_alerts', { action: 'history', projectId, alertId }),
      'alert history',
    );
    assertOk(
      await call('platform_alerts', { action: 'delete', projectId, alertId, confirm: true }),
      'alert delete',
    );
  }
  assertOk(
    await call('platform_guardrails', { action: 'list_providers', projectId }),
    'guardrail providers',
  );
  const guardrail = await call('platform_guardrails', {
    action: 'create_policy',
    projectId,
    policy: { name: `McpGuardrail_${runId}`, settings: {}, status: 'draft' },
  });
  assertOk(guardrail, 'guardrail create');
  const policyId =
    guardrail.data?.id ??
    guardrail.data?._id ??
    guardrail.policy?.id ??
    guardrail.policy?._id ??
    guardrail.id;
  if (typeof policyId !== 'string') throw new Error('Guardrail creation returned no ID');
  if (guardrail.success !== false && typeof policyId === 'string') {
    assertOk(
      await call('platform_guardrails', { action: 'get_policy', projectId, policyId }),
      'guardrail get',
    );
  }
  const insightConfig = {
    days: 1,
    sessionsPerDay: 1,
    positivity: 0.5,
    intents: ['qa'],
    channels: ['web'],
    agentNames: [],
  };
  const preview = await call('platform_insights_generator', {
    action: 'dry_run',
    projectId,
    config: insightConfig,
  });
  if (preview.success !== false) {
    const previewToken = preview.data?.token;
    if (typeof previewToken !== 'string' || typeof preview.configDigest !== 'string')
      throw new Error('Insights dry run did not return token and config digest');
    assertOk(
      await call('platform_insights_generator', {
        action: 'save',
        projectId,
        config: insightConfig,
        token: previewToken,
        expectedConfigDigest: preview.configDigest,
        confirm: true,
      }),
      'insights save',
    );
  } else if (preview.status !== 403) {
    throw new Error(`Insights dry run failed unexpectedly: ${preview.error}`);
  }
  const agentName = `McpDeploy_${runId}`;
  const agent = await call('platform_agents', {
    action: 'create',
    projectId,
    agentName,
    dslContent: `AGENT: ${agentName}\nGOAL: "Help with an isolated local QA test"\n`,
  });
  assertOk(agent, 'agent create');
  if (agent.success !== false) {
    const published = await call('platform_versions', {
      action: 'publish',
      projectId,
      agentName,
      changelog: 'Isolated local MCP deployment test',
      publishMode: 'manual',
    });
    assertOk(published, 'version publish');
    const version =
      published.data?.version?.version ??
      published.data?.version ??
      published.data?.data?.version ??
      published.version;
    if (typeof version !== 'string' && typeof version !== 'number')
      throw new Error('Version publish returned no version');
    if (
      published.success !== false &&
      (typeof version === 'string' || typeof version === 'number')
    ) {
      const deployment = await call('platform_deployments', {
        action: 'create',
        projectId,
        environment: 'dev',
        entryAgentName: agentName,
        agentVersionManifest: { [agentName]: { version: String(version) } },
        label: `MCP QA ${runId}`,
      });
      assertOk(deployment, 'deployment create');
      const deploymentId =
        deployment.data?.deployment?.id ??
        deployment.data?.deployment?._id ??
        deployment.data?.id ??
        deployment.data?._id ??
        deployment.id;
      if (typeof deploymentId !== 'string') throw new Error('Deployment creation returned no ID');
      if (deployment.success !== false && typeof deploymentId === 'string') {
        const readback = await call('platform_deployments', {
          action: 'get',
          projectId,
          deploymentId,
        });
        assertOk(readback, 'deployment get');
        const actualVersion = readback.data?.deployment?.agentVersionManifest?.[agentName]?.version;
        if (String(actualVersion) !== String(version))
          throw new Error(`Deployment readback version differs from published ${String(version)}`);
      }
    }
  }
} catch (error) {
  console.error(JSON.stringify({ fatal: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => undefined);
  if (projectId) {
    try {
      await studio('DELETE', `/api/projects/${encodeURIComponent(projectId)}`);
      console.log(JSON.stringify({ archivedProjectId: projectId }));
    } catch (error) {
      console.error(
        JSON.stringify({
          cleanupError: error instanceof Error ? error.message : String(error),
          projectId,
        }),
      );
      process.exitCode = 1;
    }
  }
  if (otherProjectId) {
    try {
      await studio('DELETE', `/api/projects/${encodeURIComponent(otherProjectId)}`);
      console.log(JSON.stringify({ archivedIsolationProjectId: otherProjectId }));
    } catch (error) {
      console.error(
        JSON.stringify({
          cleanupError: error instanceof Error ? error.message : String(error),
          otherProjectId,
        }),
      );
      process.exitCode = 1;
    }
  }
  const denials = results.filter((result) => !result.success);
  console.log(
    JSON.stringify({
      checked: results.length,
      expectedDenials: denials.length,
      unexpectedFailures: process.exitCode ? 1 : 0,
      p95DurationMs:
        results.map((result) => result.durationMs).sort((a, b) => a - b)[
          Math.ceil(results.length * 0.95) - 1
        ] ?? null,
    }),
  );
}
