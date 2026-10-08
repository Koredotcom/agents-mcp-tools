#!/usr/bin/env node
/** Interactive installed-package MCP client for black-box project building. */
import { appendFile, readFile } from 'node:fs/promises';
import readline from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = process.env.ARCH_MCP_INSTALLED_BIN;
const loginFile = process.env.ARCH_MCP_LOGIN_FILE;
const evidenceFile = process.env.ARCH_MCP_EVIDENCE_FILE;
if (!bin || !loginFile || !evidenceFile)
  throw new Error(
    'ARCH_MCP_INSTALLED_BIN, ARCH_MCP_LOGIN_FILE and ARCH_MCP_EVIDENCE_FILE are required',
  );
const login = JSON.parse(await readFile(loginFile, 'utf8'));
if (!login.accessToken) throw new Error('Login file has no accessToken');

const client = new Client({ name: 'external-battle-builder', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bin, '--server-url', 'http://localhost:3112', '--studio-url', 'http://localhost:5173'],
  stderr: 'pipe',
});
await client.connect(transport);

function safe(value) {
  const raw = JSON.stringify(value)
    .replaceAll(login.accessToken, '[REDACTED_TOKEN]')
    .replace(/Bearer [A-Za-z0-9._~+/-]+/g, 'Bearer [REDACTED_TOKEN]');
  return JSON.parse(raw);
}
async function record(input, output) {
  const item = safe({ timestamp: new Date().toISOString(), input, output });
  await appendFile(evidenceFile, `${JSON.stringify(item)}\n`);
  process.stdout.write(`${JSON.stringify(item)}\n`);
}
async function processLine(line) {
  let input;
  try {
    input = JSON.parse(line);
    if (input.kind === 'command_file') input = JSON.parse(await readFile(input.path, 'utf8'));
    const start = performance.now();
    let result;
    if (input.kind === 'connect') {
      result = await client.callTool(
        {
          name: 'platform_connect',
          arguments: {
            serverUrl: 'http://localhost:3112',
            authToken: login.accessToken,
          },
        },
        undefined,
        { timeout: input.timeoutMs ?? 60_000 },
      );
    } else if (input.kind === 'tool') {
      const args = input.arguments ?? {};
      result = await client.callTool({ name: input.name, arguments: args }, undefined, {
        timeout: input.timeoutMs ?? 60_000,
      });
    } else if (input.kind === 'resource') {
      result = await client.readResource({ uri: input.uri });
    } else if (input.kind === 'prompt') {
      result = await client.getPrompt({ name: input.name, arguments: input.arguments ?? {} });
    } else if (input.kind === 'list') {
      result = await client.listTools();
    } else if (input.kind === 'close') {
      await record(input, { success: true });
      await client.close();
      process.exit(0);
    } else throw new Error('Expected kind: connect, tool, resource, prompt, list, or close');
    const text = result.content?.find((part) => part.type === 'text')?.text;
    let parsed = result;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    await record(input, {
      durationMs: Math.round(performance.now() - start),
      isError: result.isError ?? false,
      result: parsed,
    });
  } catch (error) {
    await record(input ?? { raw: line }, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const lines = readline.createInterface({ input: process.stdin, terminal: false });
for await (const line of lines) {
  if (line.trim()) await processLine(line);
}
await client.close();
