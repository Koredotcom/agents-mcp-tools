#!/usr/bin/env node
import {
  installAllGuidance,
  listBundledSkills,
  uninstallAllGuidance,
} from '../src/guidance-installer.js';

export * from '../src/guidance-installer.js';

const USAGE =
  'Usage: arch-mcp-guidance install|uninstall --client codex|claude --scope user|project ' +
  '[--skill <name>]... | arch-mcp-guidance list';

function parseArgs(args: readonly string[]) {
  const [command, ...rest] = args;
  if (command === 'list') {
    if (rest.length > 0) throw new Error(`Unexpected argument: ${rest[0]}. ${USAGE}`);
    return { command } as const;
  }
  if (command !== 'install' && command !== 'uninstall') {
    throw new Error(`Expected install, uninstall or list. ${USAGE}`);
  }
  let client: string | undefined;
  let scope: string | undefined;
  const skills: string[] = [];
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (flag !== '--client' && flag !== '--scope' && flag !== '--skill') {
      throw new Error(`Unexpected argument: ${flag}. ${USAGE}`);
    }
    if (value === undefined || value.startsWith('--')) throw new Error(`Expected ${flag} <value>`);
    if (flag === '--skill') skills.push(value);
    else if ((flag === '--client' ? client : scope) !== undefined) {
      throw new Error(`Duplicate ${flag}`);
    } else if (flag === '--client') client = value;
    else scope = value;
  }
  if (client !== 'codex' && client !== 'claude') throw new Error('Expected --client codex|claude');
  if (scope !== 'user' && scope !== 'project') throw new Error('Expected --scope user|project');
  return { command, client, scope, skills } as const;
}

export function runGuidanceCli(args: readonly string[] = process.argv.slice(2)): void {
  void main(args).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

async function main(args: readonly string[]): Promise<void> {
  const parsed = parseArgs(args);
  if (parsed.command === 'list') {
    for (const skill of await listBundledSkills()) process.stdout.write(`${skill}\n`);
    return;
  }
  const { command, client, scope, skills } = parsed;
  const options = {
    client,
    scope,
    skills,
    onWarning: (message: string) => process.stderr.write(`Warning: ${message}\n`),
  };
  if (command === 'install') {
    for (const destination of await installAllGuidance(options)) {
      process.stdout.write(`Installed ${destination}\n`);
    }
    return;
  }
  const { removed, skipped } = await uninstallAllGuidance(options);
  for (const destination of removed) process.stdout.write(`Uninstalled ${destination}\n`);
  for (const { destination, reason } of skipped) {
    process.stderr.write(`Skipped ${destination}: ${reason}\n`);
  }
}
