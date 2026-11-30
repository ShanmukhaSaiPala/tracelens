import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const run = (...args) => spawnSync(process.execPath, ['bin/tracelens.js', ...args], { encoding: 'utf8' });
test('analyze emits JSON and rejects invalid format', () => {
  const result = run('analyze', 'test/fixtures/db-cascade.log', '--out', 'json');
  assert.equal(result.status, 0); assert.ok(JSON.parse(result.stdout).clusters.length);
  assert.equal(run('analyze', '--out', 'bad').status, 2);
});
test('diff reports new templates', () => {
  const result = run('diff', 'test/fixtures/baseline.log', 'test/fixtures/db-cascade.log');
  assert.equal(result.status, 0); assert.match(result.stdout, /New templates/);
});
test('redacts input and returns failure status for spikes', () => {
  const input = '2026-01-01T00:00:00Z ERROR bearer Bearer syntheticsecret\n2026-01-01T00:00:02Z ERROR bearer Bearer syntheticsecret\n2026-01-01T00:00:02Z ERROR bearer Bearer syntheticsecret\n';
  const result = spawnSync(process.execPath, ['bin/tracelens.js', 'analyze', '--redact', '--out', 'json', '--fail-on-spike'], { input, encoding: 'utf8' });
  assert.equal(result.status, 1); assert.ok(!result.stdout.includes('syntheticsecret'));
});
