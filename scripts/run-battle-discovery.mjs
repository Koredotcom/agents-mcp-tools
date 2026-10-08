#!/usr/bin/env node
/** Discover the locally installed MCP contract as an external client would. */
import { writeFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = process.env.ARCH_MCP_INSTALLED_BIN;
const output = process.env.ARCH_MCP_DISCOVERY_FILE;
if (!bin || !output)
  throw new Error('ARCH_MCP_INSTALLED_BIN and ARCH_MCP_DISCOVERY_FILE are required');

const client = new Client({ name: 'external-project-builder-discovery', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bin, '--server-url', 'http://localhost:3112', '--studio-url', 'http://localhost:5173'],
  stderr: 'pipe',
});
try {
  await client.connect(transport);
  const [tools, resources, prompts] = await Promise.all([
    client.listTools(),
    client.listResources(),
    client.listPrompts(),
  ]);
  const contents = {};
  for (const resource of resources.resources) {
    const result = await client.readResource({ uri: resource.uri });
    contents[resource.uri] = result.contents;
  }
  const docs = await client.callTool({ name: 'debug_docs', arguments: {} });
  const docsIndex = JSON.parse(docs.content.find((part) => part.type === 'text').text);
  const topics = {};
  for (const topic of docsIndex.availableTopics ?? []) {
    const result = await client.callTool({ name: 'debug_docs', arguments: { topic: topic.id } });
    topics[topic.id] = result.content;
  }
  const builderPrompt = await client.getPrompt({
    name: 'build-agentic-project',
    arguments: {
      goal: 'Build production-like synthetic banking dispute and ecommerce return assistants',
    },
  });
  const discovery = {
    tools: tools.tools,
    resources: resources.resources,
    prompts: prompts.prompts,
    contents,
    docs,
    topics,
    builderPrompt,
  };
  await writeFile(output, JSON.stringify(discovery, null, 2));
  const serializedTools = JSON.stringify(discovery.tools);
  if (serializedTools === undefined) throw new Error('MCP tools could not be serialized');
  console.log(
    JSON.stringify({
      toolCount: discovery.tools.length,
      resourceCount: discovery.resources.length,
      promptCount: discovery.prompts.length,
      toolBytes: Buffer.byteLength(serializedTools),
      featureTools: discovery.tools
        .filter((tool) =>
          /project|agent|knowledge|prompt|feedback|behavior|guardrail|version|deploy|eval|debug/.test(
            tool.name,
          ),
        )
        .map((tool) => tool.name),
      resources: discovery.resources.map((resource) => resource.uri),
      prompts: discovery.prompts.map((prompt) => prompt.name),
    }),
  );
} finally {
  await client.close();
}
