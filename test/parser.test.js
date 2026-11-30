import test from 'node:test';
import assert from 'node:assert/strict';
import { createParser, parseLogs } from '../src/core/parser.mjs';

test('parses structured and unrecognized records without dropping malformed JSON', () => {
  const events = parseLogs('{"timestamp":"2026-01-01T00:00:00Z","level":"error","msg":"fail"}\n{bad}\n');
  assert.equal(events[0].level, 'ERROR');
  assert.equal(events[0].timestampStatus, 'valid');
  assert.equal(events[1].format, 'generic');
});

test('caps a line across chunks and continues after its newline', () => {
  const parser = createParser({ maxLineLength: 5 });
  parser.write('abc'); parser.write('defgh'); parser.write('ijk\nnext\n');
  const result = parser.finish();
  assert.equal(result.truncations, 1);
  assert.deepEqual(result.events.map(e => e.raw), ['abcde', 'next']);
});

test('groups continuations across chunks and records syslog ambiguity', () => {
  const parser = createParser();
  parser.write('Jan  1 00:00:00 host service failed\n  at ex');
  parser.write('ample\n');
  const { events } = parser.finish();
  assert.equal(events[0].format, 'syslog');
  assert.equal(events[0].timestampStatus, 'ambiguous');
  assert.deepEqual(events[0].stackLines, ['  at example']);
});
