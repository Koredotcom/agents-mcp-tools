import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createArchKnowledgeCatalog } from '../dist/src/knowledge/catalog.js';

const destination = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../apps/docs-internal/content/guides/arch-mcp-tool-reference.mdx',
);
const catalog = createArchKnowledgeCatalog();
const escape = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const lines = [
  '---',
  "title: 'Arch MCP Tool and Operation Reference'",
  "section: 'guides'",
  'order: 15',
  "description: 'Generated inventory of the Arch MCP feature graph, tools, operations, and evidence maturity.'",
  '---',
  '',
  '# Arch MCP Tool and Operation Reference',
  '',
  '> Generated from the published MCP tool registry and knowledge catalog. Edit tool schemas, descriptions, or `src/knowledge/catalog.ts`, then run `pnpm --filter @koreai/arch-mcp-tools docs:tool-reference`. The live `arch://guidance/v1/manifest` and tool schema remain authoritative for a connected client.',
  '',
  `This build exposes **${catalog.tools.length} tools**, **${catalog.operations.length} operations**, and **${catalog.features.length} feature groups**. An operation marked implemented has a handler and focused contract evidence; it is not proof of a successful deployment in a specific workspace.`,
  '',
  'Read [Build a Project with Arch MCP](/docs/guides/arch-mcp-project-build) for sequence, [Feature recipes](/docs/guides/arch-mcp-feature-recipes) for examples, and [Analytics and pipelines](/docs/guides/arch-mcp-analytics-pipelines) for the three pipeline boundaries.',
  '',
  '## Feature dependencies',
  '',
  '| Feature | Requires | Optional connections |',
  '| --- | --- | --- |',
  ...catalog.features.map((feature) => {
    const required = feature.dependencies
      .filter((edge) => edge.kind === 'requires')
      .map((edge) => edge.to);
    const optional = feature.dependencies
      .filter((edge) => edge.kind !== 'requires')
      .map((edge) => edge.to);
    return `| ${escape(feature.title)} | ${escape(required.join(', ') || '—')} | ${escape(optional.join(', ') || '—')} |`;
  }),
  '',
  '## Tools and operations',
  '',
];
for (const feature of catalog.features) {
  lines.push(
    `### ${feature.title}`,
    '',
    feature.summary,
    '',
    '| Tool | Operations | Evidence |',
    '| --- | --- | --- |',
  );
  for (const toolName of feature.tools) {
    const tool = catalog.tools.find((item) => item.name === toolName);
    const operations = tool.operations.map((operation) => operation.action).join(', ');
    const levels = [...new Set(tool.operations.map((operation) => operation.evidenceLevel))].join(
      ', ',
    );
    lines.push(`| \`${tool.name}\` | ${escape(operations)} | ${escape(levels)} |`);
  }
  lines.push('');
}
lines.push(
  '## How to use an operation',
  '',
  'Read `arch://guidance/v1/tools/{toolName}` for operation safety and `validatesWith`; read `arch://guidance/v1/features/{featureId}` for dependencies. Inspect the MCP input schema for exact fields. After a write, use the stated verification operation and then test the deployed behavior when the feature depends on Runtime or an external service.',
  '',
  'The full `arch://guidance/v1/operations` resource is an audit index. Load feature and tool details on demand during normal builds to keep agent context and Studio request load bounded.',
  '',
);
const output = lines.join('\n');
if (process.argv.includes('--check')) {
  const existing = await readFile(destination, 'utf8').catch(() => '');
  if (existing !== output) {
    process.stderr.write(`Arch MCP tool reference is stale: ${destination}\n`);
    process.exitCode = 1;
  }
} else {
  await writeFile(destination, output);
  process.stdout.write(`Wrote ${destination}\n`);
}
