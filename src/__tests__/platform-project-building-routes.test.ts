import { describe, expect, it } from 'vitest';
import type { DebugContext } from '../tools/index.js';
import {
  platformAuthProfiles,
  type PlatformAuthProfilesArgs,
} from '../tools/platform-auth-profiles.js';
import {
  platformIntegrations,
  type PlatformIntegrationsArgs,
} from '../tools/platform-integrations.js';
import { platformMcpServers, type PlatformMcpServersArgs } from '../tools/platform-mcp-servers.js';
import { platformMcpServersSchema } from '../tools/platform-mcp-servers.js';
import {
  platformWorkflows,
  platformWorkflowsSchema,
  type PlatformWorkflowsArgs,
  type PlatformWorkflowsDependencies,
} from '../tools/platform-workflows.js';
import type { StudioApiDependencies } from '../utils/studio-api.js';
import { findSensitiveFieldPath, sanitizeResponse } from '../utils/sanitize.js';

interface ExpectedRequest {
  method?: string;
  path: string;
  body?: unknown;
}

describe('platform_auth_profiles route contract', () => {
  it.each([
    [{ action: 'list', projectId: 'project-1' }, { path: '/api/projects/project-1/auth-profiles' }],
    [
      { action: 'get', projectId: 'project-1', profileId: 'auth-1' },
      { path: '/api/projects/project-1/auth-profiles/auth-1' },
    ],
    [
      {
        action: 'update',
        projectId: 'project-1',
        profileId: 'auth-1',
        name: 'renamed',
        enabled: true,
      },
      {
        method: 'PUT',
        path: '/api/projects/project-1/auth-profiles/auth-1',
        body: { name: 'renamed', enabled: true },
      },
    ],
    [
      { action: 'validate', projectId: 'project-1', profileId: 'auth-1' },
      { method: 'POST', path: '/api/projects/project-1/auth-profiles/auth-1/validate' },
    ],
    [
      { action: 'revoke', projectId: 'project-1', profileId: 'auth-1', confirm: true },
      { method: 'POST', path: '/api/projects/project-1/auth-profiles/auth-1/revoke' },
    ],
    [
      { action: 'delete', projectId: 'project-1', profileId: 'auth-1', confirm: true },
      { method: 'DELETE', path: '/api/projects/project-1/auth-profiles/auth-1?confirm=true' },
    ],
    [
      { action: 'providers', projectId: 'project-1' },
      { path: '/api/projects/project-1/auth-profiles/providers' },
    ],
    [
      { action: 'integrations', projectId: 'project-1' },
      { path: '/api/projects/project-1/auth-profiles/integrations' },
    ],
    [
      {
        action: 'oauth_initiate',
        projectId: 'project-1',
        authProfileRef: 'jira-oauth',
        connector: 'jira',
        isUserConsent: true,
      },
      {
        method: 'POST',
        path: '/api/projects/project-1/auth-profiles/oauth/initiate',
        body: { authProfileRef: 'jira-oauth', connectorName: 'jira', isUserConsent: true },
      },
    ],
  ] satisfies Array<[PlatformAuthProfilesArgs, ExpectedRequest]>)(
    '$# routes correctly',
    async (args, expected) => {
      const recorder = recorderFor(jsonResponse({ success: true }));
      await platformAuthProfiles(args, context(), recorder.dependencies);
      expectRequest(recorder.calls[0], expected);
    },
  );

  it.each([
    { action: 'get', projectId: 'project-1' },
    { action: 'update', projectId: 'project-1' },
    { action: 'validate', projectId: 'project-1' },
    { action: 'revoke', projectId: 'project-1' },
    { action: 'oauth_initiate', projectId: 'project-1' },
    { action: 'create', projectId: 'project-1', authType: 'none' },
    { action: 'create', projectId: 'project-1', name: 'anonymous' },
  ] satisfies PlatformAuthProfilesArgs[])('rejects missing inputs for $action', async (args) => {
    const result = JSON.parse(await platformAuthProfiles(args, context())) as { success: boolean };
    expect(result.success).toBe(false);
  });

  it('rejects ambiguous OAuth profile references', async () => {
    const result = JSON.parse(
      await platformAuthProfiles(
        {
          action: 'oauth_initiate',
          projectId: 'project-1',
          profileId: 'auth-1',
          authProfileRef: 'jira-oauth',
        },
        context(),
      ),
    ) as { success: boolean; error: string };

    expect(result.success).toBe(false);
    expect(result.error).toContain('exactly one');
  });

  it.each([
    {
      action: 'update',
      projectId: 'project-1',
      profileId: 'auth-1',
      config: { headers: { 'X-API-Key': 'unsafe' } },
    },
    {
      action: 'oauth_initiate',
      projectId: 'project-1',
      profileId: 'auth-1',
      connectionConfig: { note: 'Authorization: Bearer unsafe' },
    },
  ] satisfies PlatformAuthProfilesArgs[])(
    'rejects credential-bearing $action input',
    async (args) => {
      const result = JSON.parse(await platformAuthProfiles(args, context())) as {
        success: boolean;
      };
      expect(result.success).toBe(false);
    },
  );

  it('covers complete project metadata, profile-id OAuth, pagination, and failures', async () => {
    const create = recorderFor(jsonResponse({ success: true }));
    await platformAuthProfiles(
      {
        action: 'create',
        projectId: 'project-1',
        name: 'complete',
        authType: 'none',
        scope: 'project',
        visibility: 'shared',
        environment: 'staging',
        category: 'tickets',
        tags: ['jira'],
        description: 'Complete',
        config: {},
      },
      context(),
      create.dependencies,
    );
    expect(JSON.parse(String(create.calls[0]?.options.body))).toMatchObject({
      projectId: 'project-1',
      scope: 'project',
    });

    const oauth = recorderFor(jsonResponse({ success: true }));
    await platformAuthProfiles(
      {
        action: 'oauth_initiate',
        projectId: 'project-1',
        profileId: 'auth-1',
        environment: null,
        isUserConsent: false,
        connectionConfig: { instance: 'acme' },
      },
      context(),
      oauth.dependencies,
    );
    expect(JSON.parse(String(oauth.calls[0]?.options.body))).toEqual({
      authProfileId: 'auth-1',
      environment: null,
      isUserConsent: false,
      connectionConfig: { instance: 'acme' },
    });

    const list = recorderFor(jsonResponse({ success: true }));
    await platformAuthProfiles(
      {
        action: 'list',
        projectId: 'project-1',
        cursor: 'auth-10',
        limit: 25,
        search: 'jira',
        authType: 'oauth2_app',
      },
      context(),
      list.dependencies,
    );
    expect(list.calls[0]?.url).toContain(
      '/auth-profiles?cursor=auth-10&limit=25&search=jira&authType=oauth2_app',
    );

    const upstream = recorderFor(httpErrorResponse());
    expect(
      JSON.parse(
        await platformAuthProfiles(
          { action: 'list', projectId: 'project-1' },
          context(),
          upstream.dependencies,
        ),
      ).success,
    ).toBe(false);
    const unsafeStatus = recorderFor(
      new Response('failed', { status: 502, statusText: 'authorization=sentinel' }),
    );
    const unsafeStatusResult = await platformAuthProfiles(
      { action: 'list', projectId: 'project-1' },
      context(),
      unsafeStatus.dependencies,
    );
    expect(unsafeStatusResult).not.toContain('sentinel');
    expect(unsafeStatusResult).toContain('[REDACTED]');
    const transport = recorderFor(new Error('offline'));
    expect(
      JSON.parse(
        await platformAuthProfiles(
          { action: 'list', projectId: 'project-1' },
          context(),
          transport.dependencies,
        ),
      ).error,
    ).toContain('offline');
  });
});

describe('platform_integrations route contract', () => {
  it.each([
    [{ action: 'list', projectId: 'project-1' }, { path: '/api/projects/project-1/connections' }],
    [
      { action: 'get', projectId: 'project-1', connectionId: 'connection-1' },
      { path: '/api/projects/project-1/connections/connection-1' },
    ],
    [
      {
        action: 'update',
        projectId: 'project-1',
        connectionId: 'connection-1',
        displayName: 'Jira updated',
        status: 'active',
      },
      {
        method: 'PUT',
        path: '/api/projects/project-1/connections/connection-1',
        body: { displayName: 'Jira updated', status: 'active' },
      },
    ],
    [
      { action: 'delete', projectId: 'project-1', connectionId: 'connection-1', confirm: true },
      { method: 'DELETE', path: '/api/projects/project-1/connections/connection-1' },
    ],
  ] satisfies Array<[PlatformIntegrationsArgs, ExpectedRequest]>)(
    '$# routes correctly',
    async (args, expected) => {
      const recorder = recorderFor(jsonResponse({ success: true }));
      await platformIntegrations(args, context(), recorder.dependencies);
      expectRequest(recorder.calls[0], expected);
    },
  );

  it('rejects secret-bearing metadata and incomplete creates', async () => {
    const unsafe = JSON.parse(
      await platformIntegrations(
        {
          action: 'create',
          projectId: 'project-1',
          connectorName: 'jira',
          displayName: 'Jira',
          authProfileId: 'auth-1',
          metadata: { password: 'unsafe' },
        },
        context(),
      ),
    ) as { success: boolean };
    const incomplete = JSON.parse(
      await platformIntegrations(
        { action: 'create', projectId: 'project-1', connectorName: 'jira' },
        context(),
      ),
    ) as { success: boolean };
    expect(unsafe.success).toBe(false);
    expect(
      JSON.parse(
        await platformIntegrations(
          {
            action: 'update',
            projectId: 'project-1',
            connectionId: 'connection-1',
            metadata: { note: 'Authorization: Bearer unsafe' },
          },
          context(),
        ),
      ).success,
    ).toBe(false);
    expect(incomplete.success).toBe(false);
  });

  it('covers optional fields, missing ids, and failures', async () => {
    const create = recorderFor(jsonResponse({ success: true }));
    await platformIntegrations(
      {
        action: 'create',
        projectId: 'project-1',
        connectorName: 'jira',
        displayName: 'Jira',
        authProfileId: 'auth-1',
        scope: 'user',
        metadata: { region: 'us' },
      },
      context(),
      create.dependencies,
    );
    expect(JSON.parse(String(create.calls[0]?.options.body))).toMatchObject({
      scope: 'user',
      metadata: { region: 'us' },
    });
    const clearMetadata = recorderFor(jsonResponse({ success: true }));
    await platformIntegrations(
      {
        action: 'update',
        projectId: 'project-1',
        connectionId: 'connection-1',
        metadata: null,
      },
      context(),
      clearMetadata.dependencies,
    );
    expect(JSON.parse(String(clearMetadata.calls[0]?.options.body))).toEqual({ metadata: null });
    for (const action of ['get', 'update', 'test', 'delete'] as const) {
      expect(
        JSON.parse(await platformIntegrations({ action, projectId: 'project-1' }, context()))
          .success,
      ).toBe(false);
    }
    const upstream = recorderFor(httpErrorResponse());
    expect(
      JSON.parse(
        await platformIntegrations(
          { action: 'list', projectId: 'project-1' },
          context(),
          upstream.dependencies,
        ),
      ).success,
    ).toBe(false);
    const transport = recorderFor(new Error('offline'));
    expect(
      JSON.parse(
        await platformIntegrations(
          { action: 'list', projectId: 'project-1' },
          context(),
          transport.dependencies,
        ),
      ).error,
    ).toContain('offline');
  });
});

describe('platform_mcp_servers route contract', () => {
  it.each([
    [{ action: 'list', projectId: 'project-1' }, { path: '/api/projects/project-1/mcp-servers' }],
    [
      { action: 'get', projectId: 'project-1', serverId: 'server-1' },
      { path: '/api/projects/project-1/mcp-servers/server-1' },
    ],
    [
      {
        action: 'update',
        projectId: 'project-1',
        serverId: 'server-1',
        name: 'updated-mcp',
        autoReconnect: true,
      },
      {
        method: 'PUT',
        path: '/api/projects/project-1/mcp-servers/server-1',
        body: { name: 'updated-mcp', autoReconnect: true },
      },
    ],
    [
      { action: 'delete', projectId: 'project-1', serverId: 'server-1', confirm: true },
      { method: 'DELETE', path: '/api/projects/project-1/mcp-servers/server-1' },
    ],
    [
      { action: 'test_connection', projectId: 'project-1', serverId: 'server-1' },
      {
        method: 'POST',
        path: '/api/projects/project-1/mcp-servers/server-1/test-connection',
        body: {},
      },
    ],
    [
      {
        action: 'authorize',
        projectId: 'project-1',
        serverId: 'server-1',
        purpose: 'discovery',
      },
      {
        method: 'POST',
        path: '/api/projects/project-1/mcp-servers/server-1/authorize',
        body: { purpose: 'discovery' },
      },
    ],
    [
      { action: 'grant_status', projectId: 'project-1', serverId: 'server-1' },
      { path: '/api/projects/project-1/mcp-servers/server-1/grant-status' },
    ],
    [
      { action: 'disconnect', projectId: 'project-1', serverId: 'server-1', confirm: true },
      { method: 'POST', path: '/api/projects/project-1/mcp-servers/server-1/disconnect', body: {} },
    ],
    [
      { action: 'discover_preview', projectId: 'project-1', serverId: 'server-1' },
      {
        method: 'POST',
        path: '/api/projects/project-1/mcp-servers/server-1/tools/discover/preview',
        body: {},
      },
    ],
    [
      { action: 'list_tools', projectId: 'project-1', serverId: 'server-1' },
      { path: '/api/projects/project-1/mcp-servers/server-1/tools' },
    ],
    [
      {
        action: 'test_tool',
        projectId: 'project-1',
        serverId: 'server-1',
        toolName: 'create issue',
        input: { summary: 'Help' },
      },
      {
        method: 'POST',
        path: '/api/projects/project-1/mcp-servers/server-1/tools/create%20issue/test',
        body: { input: { summary: 'Help' } },
      },
    ],
  ] satisfies Array<[PlatformMcpServersArgs, ExpectedRequest]>)(
    '$# routes correctly',
    async (args, expected) => {
      const recorder = recorderFor(jsonResponse({ success: true }));
      await platformMcpServers(args, context(), recorder.dependencies);
      expectRequest(recorder.calls[0], expected);
    },
  );

  it('rejects secret test input and missing action identifiers', async () => {
    const unsafe = JSON.parse(
      await platformMcpServers(
        {
          action: 'test_tool',
          projectId: 'project-1',
          serverId: 'server-1',
          toolName: 'unsafe',
          input: { access_token: 'unsafe' },
        },
        context(),
      ),
    ) as { success: boolean };
    const missing = JSON.parse(
      await platformMcpServers(
        { action: 'test_tool', projectId: 'project-1', serverId: 'server-1' },
        context(),
      ),
    ) as { success: boolean };
    expect(unsafe.success).toBe(false);
    expect(
      JSON.parse(
        await platformMcpServers(
          {
            action: 'create',
            projectId: 'project-1',
            name: 'unsafe-url',
            transport: 'http',
            url: 'https://user:sentinel@mcp.example.test',
          },
          context(),
        ),
      ).success,
    ).toBe(false);
    expect(
      JSON.parse(
        await platformMcpServers(
          {
            action: 'test_tool',
            projectId: 'project-1',
            serverId: 'server-1',
            toolName: 'unsafe',
            input: { headers: { 'X-API-Key': 'unsafe' } },
          },
          context(),
        ),
      ).success,
    ).toBe(false);
    expect(missing.success).toBe(false);
    expect(
      platformMcpServersSchema.safeParse({
        action: 'create',
        projectId: 'project-1',
        name: 'inline-auth',
        transport: 'http',
        url: 'https://mcp.example.test',
        authType: 'bearer',
      }).success,
    ).toBe(false);
    expect(
      JSON.parse(
        await platformMcpServers(
          {
            action: 'create',
            projectId: 'project-1',
            name: 'missing-url',
            transport: 'http',
          },
          context(),
        ),
      ).success,
    ).toBe(false);
  });

  it('rejects empty metadata updates before transport', async () => {
    const integrations = recorderFor(jsonResponse({ success: true }));
    const servers = recorderFor(jsonResponse({ success: true }));
    const integrationResult = JSON.parse(
      await platformIntegrations(
        { action: 'update', projectId: 'project-1', connectionId: 'connection-1' },
        context(),
        integrations.dependencies,
      ),
    ) as { success: boolean };
    const serverResult = JSON.parse(
      await platformMcpServers(
        { action: 'update', projectId: 'project-1', serverId: 'server-1' },
        context(),
        servers.dependencies,
      ),
    ) as { success: boolean };

    expect(integrationResult.success).toBe(false);
    expect(serverResult.success).toBe(false);
    expect(integrations.calls).toHaveLength(0);
    expect(servers.calls).toHaveLength(0);
  });

  it('covers complete config, missing ids, confirmations, and failures', async () => {
    const create = recorderFor(jsonResponse({ success: true }));
    await platformMcpServers(
      {
        action: 'create',
        projectId: 'project-1',
        name: 'complete',
        description: 'Complete',
        transport: 'sse',
        url: 'https://mcp.example.test/sse',
        authProfileId: 'auth-1',
        tlsAuthProfileId: 'tls-1',
        consentMode: 'inline',
        priority: 2,
        tags: ['jira'],
        connectionTimeoutMs: 5_000,
        requestTimeoutMs: 10_000,
        autoReconnect: false,
        maxReconnectAttempts: 0,
      },
      context(),
      create.dependencies,
    );
    expect(JSON.parse(String(create.calls[0]?.options.body))).toMatchObject({
      tlsAuthProfileId: 'tls-1',
      autoReconnect: false,
      maxReconnectAttempts: 0,
    });
    for (const action of [
      'get',
      'update',
      'delete',
      'test_connection',
      'authorize',
      'grant_status',
      'disconnect',
      'discover_preview',
      'discover_import',
      'list_tools',
      'test_tool',
    ] as const) {
      expect(
        JSON.parse(await platformMcpServers({ action, projectId: 'project-1' }, context())).success,
      ).toBe(false);
    }
    expect(
      JSON.parse(
        await platformMcpServers(
          { action: 'disconnect', projectId: 'project-1', serverId: 'server-1' },
          context(),
        ),
      ).needsConfirmation,
    ).toBe(true);
    const upstream = recorderFor(httpErrorResponse());
    expect(
      JSON.parse(
        await platformMcpServers(
          { action: 'list', projectId: 'project-1' },
          context(),
          upstream.dependencies,
        ),
      ).success,
    ).toBe(false);
    const transport = recorderFor(new Error('offline'));
    expect(
      JSON.parse(
        await platformMcpServers(
          { action: 'list', projectId: 'project-1' },
          context(),
          transport.dependencies,
        ),
      ).error,
    ).toContain('offline');
  });
});

describe('platform_workflows route contract', () => {
  const workflowSource =
    'const token = tokenStep.cowin_access || tokenStep.access_token || fallback;';

  it('preserves source code and the complete writable workflow graph contract', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'update',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      nodes: [
        { id: 'start', nodeType: 'start', name: 'Start', position: { x: 0, y: 0 } },
        {
          id: 'function-1',
          nodeType: 'function',
          name: 'Select token',
          position: { x: 100, y: 0 },
          parentId: 'loop-1',
          config: { code: workflowSource },
        },
      ],
      edges: [
        {
          id: 'edge-1',
          source: 'start',
          sourceHandle: 'on_success',
          target: 'function-1',
          targetHandle: 'loop_body_start',
        },
      ],
      variableNamespaceIds: ['namespace-1'],
      inputSchema: { type: 'object', properties: { caseId: { type: 'string' } } },
      outputSchema: { type: 'object', properties: { selected: { type: 'string' } } },
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: args }));

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { success: boolean; data: typeof args };

    expect(result.success).toBe(true);
    expect(result.data.nodes?.[1]).toMatchObject({
      parentId: 'loop-1',
      config: { code: workflowSource },
    });
    expect(result.data.edges?.[0]).toMatchObject({ targetHandle: 'loop_body_start' });
    expectRequest(recorder.calls[0], {
      method: 'PATCH',
      path: '/api/projects/project-1/workflows/workflow-1',
      body: {
        nodes: args.nodes,
        edges: args.edges,
        variableNamespaceIds: ['namespace-1'],
        inputSchema: args.inputSchema,
        outputSchema: args.outputSchema,
      },
    });
  });

  it('returns workflow source byte-for-byte while still redacting structured credentials', async () => {
    const recorder = recorderFor(
      jsonResponse({
        success: true,
        data: {
          nodes: [
            {
              id: 'function-1',
              config: { code: workflowSource, accessToken: 'credential-value' },
            },
          ],
        },
      }),
    );

    const result = JSON.parse(
      await platformWorkflows(
        { action: 'get', projectId: 'project-1', workflowId: 'workflow-1' },
        context(),
        recorder.workflowDependencies,
      ),
    ) as { data: { nodes: Array<{ config: { code: string; accessToken: string } }> } };

    expect(result.data.nodes[0]?.config).toEqual({
      code: workflowSource,
      accessToken: '[REDACTED]',
    });
  });

  it('accepts legacy null canvas handles and omits them from transport', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'update',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      nodes: [
        {
          id: 'function-1',
          nodeType: 'function',
          name: 'Function',
          position: { x: 0, y: 0 },
          parentId: null,
        },
      ],
      edges: [
        {
          id: 'edge-1',
          source: 'start',
          target: 'function-1',
          targetHandle: null,
        },
      ],
    });
    const recorder = recorderFor(jsonResponse({ success: true }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expect(JSON.parse(String(recorder.calls[0]?.options.body))).toEqual({
      nodes: [
        {
          id: 'function-1',
          nodeType: 'function',
          name: 'Function',
          position: { x: 0, y: 0 },
        },
      ],
      edges: [{ id: 'edge-1', source: 'start', target: 'function-1' }],
    });
  });

  it('rejects credential-bearing workflow payloads before transport', async () => {
    const recorder = recorderFor(jsonResponse({ success: true }));
    const result = JSON.parse(
      await platformWorkflows(
        {
          action: 'execute',
          projectId: 'project-1',
          workflowId: 'workflow-1',
          input: { credential: 'sentinel' },
        },
        context(),
        recorder.workflowDependencies,
      ),
    ) as { success: boolean };

    expect(result.success).toBe(false);
    expect(recorder.calls).toHaveLength(0);
  });

  const nodes = [
    { id: 'start', nodeType: 'start', name: 'Start', position: { x: 0, y: 0 } },
    { id: 'end', nodeType: 'end', name: 'End', position: { x: 200, y: 0 } },
  ];

  it.each([
    [{ action: 'list', projectId: 'project-1' }, { path: '/api/projects/project-1/workflows' }],
    [
      { action: 'get', projectId: 'project-1', workflowId: 'workflow-1' },
      { path: '/api/projects/project-1/workflows/workflow-1' },
    ],
    [
      { action: 'create', projectId: 'project-1', name: 'approval', nodes },
      {
        method: 'POST',
        path: '/api/projects/project-1/workflows',
        body: {
          name: 'approval',
          type: 'cx_automation',
          nodes,
        },
      },
    ],
    [
      {
        action: 'update',
        projectId: 'project-1',
        workflowId: 'workflow-1',
        description: 'Updated',
        nodes,
      },
      {
        method: 'PATCH',
        path: '/api/projects/project-1/workflows/workflow-1',
        body: { description: 'Updated', nodes },
      },
    ],
    [
      { action: 'publish', projectId: 'project-1', workflowId: 'workflow-1', changelog: 'Ready' },
      {
        method: 'POST',
        path: '/api/projects/project-1/workflows/workflow-1/versions/publish',
        body: { changelog: 'Ready' },
      },
    ],
    [
      {
        action: 'execute',
        projectId: 'project-1',
        workflowId: 'workflow-1',
        input: { amount: 42 },
        environment: 'staging',
      },
      {
        method: 'POST',
        path: '/api/projects/project-1/workflows/workflow-1/execute',
        body: { input: { amount: 42 }, environment: 'staging' },
      },
    ],
    [
      { action: 'delete', projectId: 'project-1', workflowId: 'workflow-1', confirm: true },
      { method: 'DELETE', path: '/api/projects/project-1/workflows/workflow-1' },
    ],
  ] satisfies Array<[PlatformWorkflowsArgs, ExpectedRequest]>)(
    '$# routes correctly',
    async (args, expected) => {
      const recorder = recorderFor(jsonResponse({ success: true }));
      await platformWorkflows(args, context(), recorder.workflowDependencies);
      expectRequest(recorder.calls[0], expected);
    },
  );

  it.each([
    { action: 'get', projectId: 'project-1' },
    { action: 'create', projectId: 'project-1', nodes },
    { action: 'create', projectId: 'project-1', name: 'empty' },
    { action: 'update', projectId: 'project-1' },
    { action: 'publish', projectId: 'project-1' },
    { action: 'execute', projectId: 'project-1' },
    { action: 'create_tool', projectId: 'project-1', workflowId: 'workflow-1' },
    { action: 'delete', projectId: 'project-1', workflowId: 'workflow-1' },
  ] satisfies PlatformWorkflowsArgs[])(
    'rejects incomplete or unconfirmed $action',
    async (args) => {
      const result = JSON.parse(await platformWorkflows(args, context())) as { success: boolean };
      expect(result.success).toBe(false);
    },
  );

  it('sanitizes upstream errors and reports transport failures', async () => {
    const upstream = recorderFor(
      new Response(JSON.stringify({ token: 'unsafe', message: 'failed' }), {
        status: 502,
        statusText: 'Bad Gateway',
      }),
    );
    const upstreamResult = JSON.parse(
      await platformWorkflows(
        { action: 'list', projectId: 'project-1' },
        context(),
        upstream.workflowDependencies,
      ),
    ) as { body: { token: string } };
    expect(upstreamResult.body.token).toBe('[REDACTED]');

    const unsafeStatus = recorderFor(
      new Response('failed', { status: 502, statusText: 'authorization=sentinel' }),
    );
    const unsafeStatusResult = await platformWorkflows(
      { action: 'list', projectId: 'project-1' },
      context(),
      unsafeStatus.workflowDependencies,
    );
    expect(unsafeStatusResult).not.toContain('sentinel');
    expect(unsafeStatusResult).toContain('[REDACTED]');

    const transport = recorderFor(new Error('offline'));
    const transportResult = JSON.parse(
      await platformWorkflows(
        { action: 'list', projectId: 'project-1' },
        context(),
        transport.workflowDependencies,
      ),
    ) as { success: boolean; error: string };
    expect(transportResult.success).toBe(false);
    expect(transportResult.error).toContain('offline');
  });

  it('covers optional workflow payloads and empty delete responses', async () => {
    const create = recorderFor(jsonResponse({ success: true }));
    const edges = [{ id: 'edge-1', source: 'start', sourceHandle: 'on_success', target: 'end' }];
    await platformWorkflows(
      {
        action: 'create',
        projectId: 'project-1',
        name: 'complete',
        workflowType: 'internal',
        description: 'Complete',
        nodes,
        edges,
      },
      context(),
      create.workflowDependencies,
    );
    expect(JSON.parse(String(create.calls[0]?.options.body))).toMatchObject({
      type: 'internal',
      description: 'Complete',
      edges,
    });
    // There is one workflow contract, so no create carries a version marker.
    expect(JSON.parse(String(create.calls[0]?.options.body))).not.toHaveProperty(
      'workflowContractVersion',
    );
    const list = recorderFor(jsonResponse({ success: true }));
    await platformWorkflows(
      { action: 'list', projectId: 'project-1', limit: 20, offset: 40 },
      context(),
      list.workflowDependencies,
    );
    expect(list.calls[0]?.url).toContain('/workflows?limit=20&offset=40');
    const tool = recorderFor(jsonResponse({ success: true }));
    await platformWorkflows(
      {
        action: 'create_tool',
        projectId: 'project-1',
        workflowId: 'workflow-1',
        toolName: 'run_complete',
        toolDescription: 'Run it',
        timeoutMs: 2_000,
      },
      context(),
      tool.workflowDependencies,
    );
    expect(JSON.parse(String(tool.calls[0]?.options.body))).toMatchObject({
      description: 'Run it',
      timeoutMs: 2_000,
    });
    const deletion = recorderFor(new Response('not-json', { status: 200, statusText: 'OK' }));
    expect(
      JSON.parse(
        await platformWorkflows(
          { action: 'delete', projectId: 'project-1', workflowId: 'workflow-1', confirm: true },
          context(),
          deletion.workflowDependencies,
        ),
      ).success,
    ).toBe(true);
  });

  it('activates a published version, because publish alone does not make it live', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'activate_version',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      version: '1.2.0',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { active: true } }));

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { success: boolean };

    expect(result.success).toBe(true);
    expectRequest(recorder.calls[0], {
      method: 'POST',
      path: '/api/projects/project-1/workflows/workflow-1/versions/1.2.0/activate',
      body: {},
    });
  });

  it('deactivates a version through the same path', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'deactivate_version',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      version: '1.2.0',
    });
    const recorder = recorderFor(jsonResponse({ success: true }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      method: 'POST',
      path: '/api/projects/project-1/workflows/workflow-1/versions/1.2.0/deactivate',
      body: {},
    });
  });

  it('lists versions so a client can choose which one to activate', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'list_versions',
      projectId: 'project-1',
      workflowId: 'workflow-1',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { items: [] } }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      path: '/api/projects/project-1/workflows/workflow-1/versions',
    });
  });

  it('reads an execution, because execute returns only an id', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'get_execution',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      executionId: 'execution-9',
    });
    const recorder = recorderFor(
      jsonResponse({ success: true, data: { status: 'completed', output: { ok: true } } }),
    );

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { data: { status: string } };

    expect(result.data.status).toBe('completed');
    expectRequest(recorder.calls[0], {
      path: '/api/projects/project-1/workflows/workflow-1/executions/execution-9',
    });
  });

  it('lists executions with paging', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'list_executions',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      limit: 5,
      offset: 10,
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { items: [] } }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      path: '/api/projects/project-1/workflows/workflow-1/executions?limit=5&offset=10',
    });
  });

  it('resolves a human step, without which the run would block forever', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'approve_step',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      executionId: 'execution-9',
      stepId: 'approval-1',
      approvalComment: 'looks right',
    });
    const recorder = recorderFor(jsonResponse({ success: true }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      method: 'POST',
      path: '/api/projects/project-1/workflows/workflow-1/executions/execution-9/steps/approval-1/approve',
      body: { approved: true, comment: 'looks right' },
    });
  });

  it('creates a cron trigger through the triggers API, which workflow create cannot do', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'create_trigger',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      triggerType: 'cron',
      triggerConfig: { cron: '0 9 * * *', tz: 'Asia/Kolkata' },
      environment: 'dev',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { id: 'trigger-1' } }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      method: 'POST',
      path: '/api/projects/project-1/workflows/triggers',
      body: {
        workflowId: 'workflow-1',
        triggerType: 'cron',
        config: { cronExpression: '0 9 * * *', timezone: 'Asia/Kolkata' },
        environment: 'dev',
      },
    });
  });

  it('updates a cron trigger with canonical engine configuration', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'update_trigger',
      projectId: 'project-1',
      triggerId: 'trigger-1',
      triggerConfig: {
        cron: '0 10 * * *',
        tz: 'UTC',
        name: 'daily-check',
      },
    });
    const recorder = recorderFor(jsonResponse({ success: true }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      method: 'PUT',
      path: '/api/projects/project-1/workflows/triggers/trigger-1',
      body: {
        config: {
          cronExpression: '0 10 * * *',
          timezone: 'UTC',
          name: 'daily-check',
        },
      },
    });
  });

  it('filters trigger listing by workflow when requested', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'list_triggers',
      projectId: 'project-1',
      workflowId: 'workflow-1',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: [] }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      path: '/api/projects/project-1/workflows/triggers?workflowId=workflow-1',
    });
  });

  it('fires a trigger with a payload', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'fire_trigger',
      projectId: 'project-1',
      triggerId: 'trigger-1',
      payload: { caseId: 'case-7' },
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { executionId: 'e-1' } }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    // The fire route treats the whole body as the payload, so the payload must
    // NOT be wrapped — a wrapped payload binds no declared start input.
    expectRequest(recorder.calls[0], {
      method: 'POST',
      path: '/api/projects/project-1/workflows/triggers/trigger-1/fire',
      body: { caseId: 'case-7' },
    });
  });

  it('refuses to delete a trigger without confirmation', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'delete_trigger',
      projectId: 'project-1',
      triggerId: 'trigger-1',
    });
    const recorder = recorderFor(jsonResponse({ success: true }));

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { success: boolean; needsConfirmation?: boolean };

    expect(result).toMatchObject({ success: false, needsConfirmation: true });
    expect(recorder.calls).toHaveLength(0);
  });

  it('reads webhook URLs so a webhook trigger can actually be fired', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'webhook_urls',
      projectId: 'project-1',
      workflowId: 'workflow-1',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { draft: 'https://x/y' } }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      path: '/api/projects/project-1/workflows/workflow-1/webhook-urls',
    });
  });

  it('sets workflow status on update, so a workflow can leave draft', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'update',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      status: 'active',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: {} }));

    await platformWorkflows(args, context(), recorder.workflowDependencies);

    expectRequest(recorder.calls[0], {
      method: 'PATCH',
      path: '/api/projects/project-1/workflows/workflow-1',
      body: { status: 'active' },
    });
  });

  it('declares tool parameters on create_tool so the workflow can receive input', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'create_tool',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      toolName: 'run_refund',
      parameters: [
        { name: 'caseId', type: 'string', description: 'Case to refund', required: true },
        { name: 'amount', type: 'number', description: 'Refund amount' },
      ],
      paramMapping: { caseId: '$.caseId', amount: '$.amount' },
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { id: 'tool-1' } }));

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { note?: string };

    expect(result.note).toBeUndefined();
    const body = JSON.parse(String(recorder.calls[0]?.options.body)) as {
      parameters: Array<{ name: string; required: boolean }>;
    };
    expect(body.parameters).toEqual([
      { name: 'caseId', type: 'string', description: 'Case to refund', required: true },
      { name: 'amount', type: 'number', description: 'Refund amount', required: true },
    ]);
  });

  it('warns when create_tool declares no parameters, because the tool then takes none', async () => {
    const args = platformWorkflowsSchema.parse({
      action: 'create_tool',
      projectId: 'project-1',
      workflowId: 'workflow-1',
      toolName: 'run_refund',
    });
    const recorder = recorderFor(jsonResponse({ success: true, data: { id: 'tool-1' } }));

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { note?: string };

    expect(result.note).toContain('takes no arguments');
  });

  it.each([
    { action: 'activate_version', args: { workflowId: 'workflow-1' }, missing: 'version' },
    { action: 'get_execution', args: { workflowId: 'workflow-1' }, missing: 'executionId' },
    { action: 'approve_step', args: { workflowId: 'workflow-1' }, missing: 'stepId' },
    { action: 'create_trigger', args: { workflowId: 'workflow-1' }, missing: 'triggerType' },
    { action: 'update_trigger', args: { triggerId: 'trigger-1' }, missing: 'triggerConfig' },
    { action: 'fire_trigger', args: {}, missing: 'triggerId' },
    { action: 'webhook_urls', args: {}, missing: 'workflowId' },
    { action: 'list_versions', args: {}, missing: 'workflowId' },
  ])('names the missing argument for $action instead of calling the API', async (row) => {
    const args = platformWorkflowsSchema.parse({
      action: row.action,
      projectId: 'project-1',
      ...row.args,
    });
    const recorder = recorderFor(jsonResponse({ success: true }));

    const result = JSON.parse(
      await platformWorkflows(args, context(), recorder.workflowDependencies),
    ) as { success: boolean; error: string };

    expect(result.success).toBe(false);
    expect(result.error).toContain(row.missing);
    expect(recorder.calls).toHaveLength(0);
  });

  it('guides workflow-tool versioning through publish rather than obsolete create', async () => {
    const tool = recorderFor(jsonResponse({ success: true }));
    const result = JSON.parse(
      await platformWorkflows(
        {
          action: 'create_tool',
          projectId: 'project-1',
          workflowId: 'workflow-1',
          toolName: 'run_workflow',
        },
        context(),
        tool.workflowDependencies,
      ),
    ) as { nextActions: string[] };

    expect(result.nextActions.join(' ')).toContain('platform_workflows(action: "publish"');
    expect(result.nextActions.join(' ')).not.toContain('platform_versions(action: "publish")');
    expect(result.nextActions.join(' ')).not.toContain('platform_versions(action: "create")');
  });

  it('covers every workflow upstream-error branch and optional defaults', async () => {
    const failingActions: PlatformWorkflowsArgs[] = [
      { action: 'get', projectId: 'project-1', workflowId: 'workflow-1' },
      { action: 'create', projectId: 'project-1', name: 'workflow', nodes },
      {
        action: 'update',
        projectId: 'project-1',
        workflowId: 'workflow-1',
        name: 'updated',
        workflowType: 'ex_automation',
        edges: [],
      },
      { action: 'publish', projectId: 'project-1', workflowId: 'workflow-1' },
      { action: 'execute', projectId: 'project-1', workflowId: 'workflow-1' },
      {
        action: 'create_tool',
        projectId: 'project-1',
        workflowId: 'workflow-1',
        toolName: 'run_workflow',
      },
      { action: 'delete', projectId: 'project-1', workflowId: 'workflow-1', confirm: true },
    ];
    for (const args of failingActions) {
      const recorder = recorderFor(httpErrorResponse());
      const result = JSON.parse(
        await platformWorkflows(args, context(), recorder.workflowDependencies),
      ) as { success: boolean };
      expect(result.success).toBe(false);
    }
  });
});

describe('project-building secret sanitization', () => {
  it('walks arrays and primitives and sanitizes nested response values', () => {
    expect(findSensitiveFieldPath([{ safe: true }, { nested: { refreshToken: 'unsafe' } }])).toBe(
      '[1].nested.refreshToken',
    );
    expect(findSensitiveFieldPath('plain')).toBeNull();
    expect(findSensitiveFieldPath({ headers: { 'X-API-Key': 'unsafe' } })).toBe(
      'headers.X-API-Key',
    );
    expect(findSensitiveFieldPath({ metadata: { note: 'Authorization: Bearer unsafe' } })).toBe(
      'metadata.note',
    );
    expect(sanitizeResponse(null)).toBeNull();
    expect(sanitizeResponse('plain')).toBe('plain');
    expect(sanitizeResponse('Authorization: Bearer unsafe')).toBe(
      'Authorization=[REDACTED] [REDACTED]',
    );
    expect(sanitizeResponse([{ access_token: 'unsafe' }, { safe: 'ok' }])).toEqual([
      { access_token: '[REDACTED]' },
      { safe: 'ok' },
    ]);
  });
});

function context(): DebugContext {
  return {
    httpClient: {
      getBaseUrl: () => 'https://agents-dev.kore.ai',
      getAuthToken: () => 'token-123',
    },
  } as DebugContext;
}

function recorderFor(...responses: Array<Response | Error>) {
  const calls: Array<{ url: string; options: RequestInit; timeoutMs: number }> = [];
  const queue = [...responses];
  const fetchWithTimeout: StudioApiDependencies['fetchWithTimeout'] = async (
    url,
    options = {},
    timeoutMs = 5_000,
  ) => {
    calls.push({ url, options, timeoutMs });
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next ?? jsonResponse({ success: true });
  };
  return {
    calls,
    dependencies: { fetchWithTimeout } satisfies StudioApiDependencies,
    workflowDependencies: { fetchWithTimeout } satisfies PlatformWorkflowsDependencies,
  };
}

function expectRequest(
  call: { url: string; options: RequestInit; timeoutMs: number } | undefined,
  expected: ExpectedRequest,
): void {
  expect(call?.url).toBe(`https://agents-dev.kore.ai${expected.path}`);
  expect(call?.options.method ?? 'GET').toBe(expected.method ?? 'GET');
  if (expected.body === undefined) {
    expect(call?.options.body).toBeUndefined();
  } else {
    expect(JSON.parse(String(call?.options.body))).toEqual(expected.body);
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    statusText: 'OK',
    headers: { 'Content-Type': 'application/json' },
  });
}

function httpErrorResponse(): Response {
  return new Response(JSON.stringify({ error: 'unavailable' }), {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'application/json' },
  });
}
