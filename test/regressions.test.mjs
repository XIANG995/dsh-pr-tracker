import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const harness = path.join('test', 'regressions-harness.mjs');

function runScenario(scenario, passed) {
  const result = spawnSync(process.execPath, [harness, scenario], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env }
  });
  assert.equal(result.status, 0, `harness exit ${result.status}\n${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, passed);
}

test('fix worktree preparation does not freeze the dependency install policy', () => {
  runScenario('fix', /\[regressions-harness\] fix uses the live install policy/);
});

test('a failed refresh is reported and the next refresh starts a fresh pass', () => {
  runScenario('refresh', /\[regressions-harness\] refresh failure is reported and the next refresh recovers/);
});

test('analysis results are normalized against comments live at completion', () => {
  runScenario('analysis', /\[regressions-harness\] analysis result is reconciled with live comments/);
});

test('agent suggestions survive pulls, updates, storage and failures independently of current items', () => {
  runScenario('suggestions', /\[regressions-harness\] suggestions survive pulls, updates, restart-ready storage and failures/);
});
