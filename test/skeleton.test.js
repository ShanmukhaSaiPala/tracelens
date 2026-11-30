import test from 'node:test';
import assert from 'node:assert/strict';
import { detectFormat, parseLogs } from '../src/core/parser.mjs';

test('skeleton: detectFormat identifies NDJSON and generic lines', () => {
  assert.equal(detectFormat('{"level":"error","msg":"db timeout"}'), 'ndjson');
  assert.equal(detectFormat('2026-11-30T10:00:00Z ERROR timeout'), 'generic');
});

test('skeleton: parseLogs returns normalized event objects', () => {
  const events = parseLogs('{"level":"info","msg":"started"}\n');
  assert.equal(events.length, 1);
  assert.equal(events[0].format, 'ndjson');
});
