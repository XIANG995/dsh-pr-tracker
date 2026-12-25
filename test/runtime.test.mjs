import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('runtime rejects new work after dispose, drains admitted work and persists concurrent listener updates', () => {
  const result = spawnSync(process.execPath, [path.join('test', 'runtime-harness.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env }
  });
  assert.equal(result.status, 0, `harness exit ${result.status}\n${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /\[runtime-harness\] lifecycle, listener concurrency and shutdown passed/);
});
