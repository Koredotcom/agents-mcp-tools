import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MCPDebugServer } from '../server.js';

const active: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(active.splice(0).map((stop) => stop()));
});

async function connectToStudio(url: string): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new MCPDebugServer({ httpUrl: url, studioUrl: url });
  const client = new Client({ name: 'platform-import-export-e2e', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  active.push(async () => {
    await client.close();
    await server.stop();
  });
  return client;
}

function readTextResult(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result.content as Array<{ type?: string; text?: string }> | undefined;
  const first = content?.[0];
  if (!first || first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error(`Expected a text MCP result, received ${JSON.stringify(result)}`);
  }
  return first.text;
}

describe('platform_import_export over MCP protocol and Studio HTTP', () => {
  it('preserves typed contracts, withholds unsafe files, and blocks incomplete replay', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const http = createServer(async (request, response) => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of request) chunks.push(chunk as Uint8Array);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      calls.push({
        method: request.method ?? '',
        path: request.url ?? '',
        body: rawBody ? JSON.parse(rawBody) : null,
      });
      response.setHeader('content-type', 'application/json');
      if (request.method === 'GET' && request.url === '/api/projects/project-1/export') {
        response.end(
          JSON.stringify({
            success: true,
            files: {
              'project.json': JSON.stringify({
                format_version: '2.0',
                description: 'safe authored content',
              }),
              'agents/support.agent.abl': 'GOAL: "Use Basic coverage"',
              'tools/vendor.tools.abl': 'Authorization: Bearer sk-live-abcdefghijklmnopqrstuvwxyz',
            },
            warnings: [],
          }),
        );
        return;
      }
      if (request.method === 'POST' && request.url === '/api/projects/project-1/import/preview') {
        response.end(JSON.stringify({ success: true, preview: { hasBlockingIssues: false } }));
        return;
      }
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'Unexpected Studio call in this scenario' }));
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    active.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');

    const url = `http://127.0.0.1:${address.port}`;
    const client = await connectToStudio(url);
    const tools = (await client.listTools()).tools;
    const importExportTool = tools.find((tool) => tool.name === 'platform_import_export');
    expect(importExportTool).toBeDefined();
    const inputSchema = importExportTool?.inputSchema as {
      properties?: Record<
        string,
        {
          type?: string;
          properties?: Record<string, { type?: string; additionalProperties?: unknown }>;
          additionalProperties?: unknown;
        }
      >;
    };
    expect(inputSchema.properties?.data?.type).toBe('object');
    expect(inputSchema.properties?.data?.properties?.layers?.type).toBe('array');
    expect(inputSchema.properties?.data?.properties?.portabilityOptions?.type).toBe('object');
    expect(inputSchema.properties?.data?.properties?.files?.additionalProperties).toEqual({
      type: 'string',
    });
    expect(inputSchema.properties?.files?.type).toBe('object');

    const typedPreview = JSON.parse(
      readTextResult(
        await client.callTool({
          name: 'platform_import_export',
          arguments: {
            action: 'import_preview',
            projectId: 'project-1',
            data: {
              layers: ['agents', 'tools'],
              excludedLayers: ['knowledge'],
              importMode: 'strict',
              portabilityOptions: {
                adaptToTargetEnvironment: true,
                normalizeEvalReferences: false,
                repairPortableToolBindings: true,
                runPostImportValidation: false,
                omitKnowledgeBaseSources: false,
                futureOption: { enabled: true, limit: 3, value: null },
              },
              conflictResolutions: { 'agents/support.agent.abl': 'keep_source' },
              deleteUnmatched: false,
            },
          },
        }),
      ),
    ) as { success: boolean };
    expect(typedPreview.success).toBe(true);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/projects/project-1/import/preview',
      body: {
        layers: ['agents', 'tools'],
        excludedLayers: ['knowledge'],
        importMode: 'strict',
        portabilityOptions: {
          adaptToTargetEnvironment: true,
          normalizeEvalReferences: false,
          futureOption: { enabled: true, limit: 3, value: null },
        },
        deleteUnmatched: false,
      },
    });

    const exported = JSON.parse(
      readTextResult(
        await client.callTool({
          name: 'platform_import_export',
          arguments: { action: 'export', projectId: 'project-1' },
        }),
      ),
    ) as {
      success: boolean;
      data: {
        files: Record<string, string>;
        withheldFiles: Array<{ path: string; reason: string }>;
        exportIntegrity: { status: string };
      };
    };

    expect(exported.success).toBe(true);
    expect(exported.data.files['agents/support.agent.abl']).toContain('Use Basic coverage');
    expect(exported.data.files['tools/vendor.tools.abl']).toBeUndefined();
    expect(JSON.parse(exported.data.files['project.json']).metadata.portability).toMatchObject({
      status: 'incomplete',
    });
    expect(exported.data.withheldFiles).toEqual([
      { path: 'tools/vendor.tools.abl', reason: 'high_confidence_secret' },
    ]);
    expect(exported.data.exportIntegrity).toEqual({
      status: 'incomplete',
      withheldFiles: [{ path: 'tools/vendor.tools.abl', reason: 'high_confidence_secret' }],
    });

    const replay = JSON.parse(
      readTextResult(
        await client.callTool({
          name: 'platform_import_export',
          arguments: {
            action: 'import_preview',
            projectId: 'project-1',
            files: exported.data.files,
          },
        }),
      ),
    ) as {
      success: boolean;
      status: number;
      error: { code: string };
      requiresResolution: boolean;
    };

    expect(replay).toEqual({
      success: false,
      status: 400,
      error: { code: 'INCOMPLETE_EXPORT_WITHHELD_FILES', message: expect.any(String) },
      requiresResolution: true,
      withheldFiles: [{ path: 'tools/vendor.tools.abl', reason: 'high_confidence_secret' }],
    });
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/projects/project-1/import/preview',
        body: expect.any(Object),
      },
      { method: 'GET', path: '/api/projects/project-1/export', body: null },
    ]);
  });
});
