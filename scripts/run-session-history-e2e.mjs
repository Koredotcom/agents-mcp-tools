#!/usr/bin/env node
import { startFailureVerdictVersionProxy } from './failure-verdict-version-proxy.mjs';
import {
  loadSessionHistoryConfig,
  provisionSessionHistoryFixture,
  readBuiltFailureRuleVersion,
  RunnerFailure,
  runBuiltMcpJourney,
  runFailureVerdictJourney,
  runPreparationCommands,
  startSessionHistoryServices,
  stopOwnedProcesses,
} from './session-history-runner-lib.mjs';
let owned = [];
let proxy;
try {
  const config = await loadSessionHistoryConfig(process.argv.slice(2), 'current');
  await runPreparationCommands(config);
  owned = await startSessionHistoryServices(config);
  const fixture = await provisionSessionHistoryFixture(config);
  const codex = await runBuiltMcpJourney(config, 'codex', fixture);
  const claude = await runBuiltMcpJourney(config, 'claude', fixture);
  if (JSON.stringify(codex) !== JSON.stringify(claude))
    throw new Error('Client metadata changed protocol behavior.');
  // ABLP-5772 E2E-7 (1): the current Runtime's stored verdicts, no version warning.
  await runFailureVerdictJourney(config, 'failure-verdict-current', fixture);
  // E2E-7 (3): the same Runtime behind the D-8 proxy, which reports a rule
  // version one above the built package's, must surface the mismatch warning.
  const builtVersion = await readBuiltFailureRuleVersion();
  proxy = await startFailureVerdictVersionProxy({
    target: config.runtimeBaseUrl,
    failureRuleVersion: builtVersion + 1,
  });
  await runFailureVerdictJourney(config, 'failure-verdict-proxy', fixture, {
    serverUrl: proxy.url,
    expectRuleVersionMismatch: true,
  });
  if (proxy.stats.rewritten < 1)
    throw new RunnerFailure(
      'PROXY_REWROTE_NOTHING',
      'The version proxy rewrote no response, so the mismatch lane proved nothing.',
    );
  console.log(JSON.stringify({ success: true, lane: 'current' }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await proxy?.close();
  await stopOwnedProcesses(owned);
}
