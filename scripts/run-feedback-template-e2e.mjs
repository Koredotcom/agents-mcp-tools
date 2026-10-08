#!/usr/bin/env node
/** Real built-MCP smoke against one run-owned local project; never targets an existing project. */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFile } from 'node:fs/promises';

const studioUrl = process.env.ARCH_FEEDBACK_E2E_STUDIO_URL;
const runtimeUrl = process.env.ARCH_FEEDBACK_E2E_RUNTIME_URL;
const accessToken =
  process.env.ARCH_FEEDBACK_E2E_ACCESS_TOKEN ??
  (process.env.ARCH_FEEDBACK_E2E_LOGIN_FILE
    ? JSON.parse(await readFile(process.env.ARCH_FEEDBACK_E2E_LOGIN_FILE, 'utf8')).accessToken
    : undefined);

if (!studioUrl || !runtimeUrl || !accessToken) {
  console.error(
    'UNVERIFIED: set ARCH_FEEDBACK_E2E_STUDIO_URL, ARCH_FEEDBACK_E2E_RUNTIME_URL and ARCH_FEEDBACK_E2E_ACCESS_TOKEN for a real Studio user with project-create permission.',
  );
  process.exit(2);
}
for (const [name, value] of [
  ['Studio', studioUrl],
  ['Runtime', runtimeUrl],
]) {
  let target;
  try {
    target = new URL(value);
  } catch {
    throw new Error(`${name} URL is invalid`);
  }
  if (
    target.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
  ) {
    console.error(`UNVERIFIED: ${name} target must be a local loopback HTTP URL.`);
    process.exit(2);
  }
}

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const templateName = `McpFeedback_${runId}`;
const agentName = `McpFeedbackAgent_${runId}`;
let client;
let projectId;
let completed = false;

try {
  for (const [url, name] of [
    [`${studioUrl}/auth/login`, 'Studio'],
    [`${runtimeUrl}/health`, 'Runtime'],
  ]) {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${name} readiness returned ${response.status}`);
  }

  const created = await studioRequest('POST', '/api/projects', {
    name: `MCP Feedback QA ${runId}`,
  });
  projectId = created.project?.id ?? created.data?.id ?? created.id;
  if (typeof projectId !== 'string' || !projectId)
    throw new Error('Project create returned no ID; manual cleanup may be required.');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      process.env.ARCH_FEEDBACK_E2E_INSTALLED_BIN ?? 'dist/bin/mcp-debug.js',
      '--server-url',
      runtimeUrl,
      '--studio-url',
      studioUrl,
    ],
    cwd: process.cwd(),
    stderr: 'inherit',
  });
  client = new Client({ name: 'feedback-template-e2e', version: '1.0.0' });
  await client.connect(transport);
  const connected = await call('platform_connect', {
    serverUrl: runtimeUrl,
    authToken: accessToken,
  });
  if (connected.success !== true) throw new Error('MCP connection failed');

  const definition = {
    name: templateName,
    ratingType: 'thumbs',
    strings: { prompt: 'How did we do?' },
    comment: { visibility: 'never' },
    voiceCapture: 'not_on_voice',
  };
  const template = await call('platform_feedback_templates', {
    action: 'create',
    projectId,
    definition,
  });
  assertSuccess(template, 'template create');
  const templateId = template.data?._id ?? template.data?.id ?? template.id;
  if (typeof templateId !== 'string' || !templateId)
    throw new Error('Template create returned no ID');

  const read = await call('platform_feedback_templates', { action: 'get', projectId, templateId });
  assertSuccess(read, 'template get');
  const independentRead = await studioRequest(
    'GET',
    `/api/projects/${encodeURIComponent(projectId)}/survey-templates/${encodeURIComponent(templateId)}`,
  );
  if ((independentRead.data?.name ?? independentRead.name) !== templateName)
    throw new Error('Independent Studio GET did not find created template');

  const createdAgent = await call('platform_agents', { action: 'create', projectId, agentName });
  assertSuccess(createdAgent, 'agent create');
  const agentRead = await call('platform_agents', { action: 'get', projectId, agentName });
  assertSuccess(agentRead, 'agent get');
  const expectedSourceHash =
    agentRead.data?.agent?.sourceHash ?? agentRead.data?.sourceHash ?? null;
  const dslContent = `AGENT: ${agentName}\nRICH_CONTENT:\n  FEEDBACK:\n    FEEDBACK_TEMPLATE: ${templateName}`;
  const edited = await call('platform_agents', {
    action: 'edit_dsl',
    projectId,
    agentName,
    dslContent,
    expectedSourceHash,
  });
  assertSuccess(edited, 'guarded agent edit');

  const afterEdit = await studioRequest(
    'GET',
    `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentName)}`,
  );
  const storedDsl = afterEdit.agent?.dslContent ?? afterEdit.dslContent;
  if (storedDsl !== dslContent) throw new Error('Independent Studio GET did not observe saved DSL');

  const stale = await call('platform_agents', {
    action: 'edit_dsl',
    projectId,
    agentName,
    dslContent: `${dslContent}\n# stale`,
    expectedSourceHash,
  });
  if (stale.success !== false || stale.status !== 409)
    throw new Error('Stale revision was not rejected with 409');

  const refs = await call('platform_feedback_templates', {
    action: 'references',
    projectId,
    templateId,
  });
  assertSuccess(refs, 'template references');
  const deniedDelete = await call('platform_feedback_templates', {
    action: 'delete',
    projectId,
    templateId,
    confirm: true,
  });
  if (deniedDelete.success !== false || deniedDelete.status !== 409)
    throw new Error('Referenced template delete was not rejected with 409');

  completed = true;
  console.log(
    JSON.stringify({
      status: 'PASS',
      scope: 'single-actor real HTTP smoke',
      projectId,
      checked: [
        'template create/read',
        'agent create/edit',
        'independent reads',
        'stale hash',
        'reference guard',
      ],
      remaining: [
        'cross-actor ACL',
        'all rating variants',
        'published render',
        'legacy inline parity',
      ],
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      status: 'FAIL',
      scope: 'single-actor real HTTP smoke',
      projectId: projectId ?? null,
      message: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => undefined);
  if (projectId) {
    try {
      const archived = await studioRequest(
        'DELETE',
        `/api/projects/${encodeURIComponent(projectId)}`,
      );
      if (
        typeof archived.archivedAt !== 'string' &&
        typeof archived.data?.archivedAt !== 'string'
      ) {
        throw new Error('Project archive returned no archivedAt marker');
      }
      const afterArchive = await fetch(
        `${studioUrl}/api/projects/${encodeURIComponent(projectId)}`,
        {
          headers: { Authorization: `Bearer ${accessToken}`, Origin: studioUrl },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (afterArchive.status !== 404)
        throw new Error(`Archived project remained readable: ${afterArchive.status}`);
      console.log(
        JSON.stringify({
          status: 'ARCHIVED',
          projectId,
          note: 'Project is archived for the platform deletion grace period.',
        }),
      );
    } catch {
      console.error(JSON.stringify({ status: 'CLEANUP_FAILED', projectId, completed }));
      process.exitCode = 1;
    }
  }
}

async function studioRequest(method, path, body) {
  const response = await fetch(`${studioUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Origin: studioUrl,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}`);
  return result;
}

async function call(name, arguments_) {
  const result = await client.callTool({ name, arguments: arguments_ });
  const content = result.content?.[0];
  if (!content || content.type !== 'text') throw new Error(`${name} returned no text result`);
  const body = JSON.parse(content.text);
  if (result.isError && body.success !== false)
    throw new Error(`${name} returned a protocol error`);
  return body;
}

function assertSuccess(body, name) {
  if (body.success === false) throw new Error(`${name} failed`);
}
