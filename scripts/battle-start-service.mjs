#!/usr/bin/env node
/** Launch a local battle-lab service with one shared, ephemeral test JWT. */
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const services = new Map([
  ['runtime', '@agent-platform/runtime'],
  ['studio', '@agent-platform/studio'],
  ['search-ai', '@agent-platform/search-ai'],
  ['search-ai-runtime', '@agent-platform/search-ai-runtime'],
  ['workflow-engine', '@agent-platform/workflow-engine'],
]);
const name = process.argv[2];
const packageName = services.get(name);
const jwtPath = process.env.ARCH_MCP_JWT_FILE;
if (!packageName || !jwtPath) throw new Error('Pass an allowed service name and ARCH_MCP_JWT_FILE');
const jwt = (await readFile(jwtPath, 'utf8')).trim();
if (jwt.length < 64) throw new Error('The local test JWT secret is too short');
const runtimeEnv = await readFile('apps/runtime/.env.local', 'utf8');
function localEnvValue(key) {
  const line = runtimeEnv.split(/\r?\n/).find((candidate) => candidate.startsWith(`${key}=`));
  if (!line) throw new Error(`Missing ${key} in the local Runtime environment`);
  return line.slice(key.length + 1).replace(/^['"]|['"]$/g, '');
}

const pnpm = '/Users/Sri.Harsha/Library/pnpm/pnpm';
const launchScript =
  name === 'search-ai' && process.env.ARCH_MCP_SERVICE_MODE === 'built' ? 'start' : 'dev';
const child = spawn(pnpm, ['--filter', packageName, launchScript], {
  env: {
    ...process.env,
    JWT_SECRET: jwt,
    AUTH_SDK_SESSION_SIGNING_SECRET: jwt,
    AUTH_SDK_BOOTSTRAP_SIGNING_SECRET: jwt,
    RUNTIME_URL: 'http://localhost:3112',
    NEXT_PUBLIC_RUNTIME_URL: 'http://localhost:3112',
    WORKFLOW_ENGINE_URL: 'http://localhost:9080',
    NODE_ENV: 'development',
    ...(name === 'search-ai'
      ? {
          PORT: '3005',
          MONGODB_URL: localEnvValue('MONGODB_URL'),
          ENCRYPTION_MASTER_KEY: localEnvValue('ENCRYPTION_MASTER_KEY'),
          REDIS_URL: localEnvValue('REDIS_URL'),
        }
      : {}),
  },
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
