import test from 'node:test';
import assert from 'node:assert/strict';
import { redactText } from '../src/core/redactor.mjs';

test('masks synthetic credentials and email', () => {
  const text = 'Bearer abc123 api_key=abc123 user@example.test eyJabc.def.ghi';
  const result = redactText(text);
  for (const secret of ['abc123', 'user@example.test', 'eyJabc.def.ghi']) assert.ok(!result.includes(secret));
});

test('handles long and malformed synthetic tokens promptly', () => {
  const value = 'x'.repeat(20000);
  const input = `Authorization: Bearer ${value} jwt eyJ${value}.truncated\n` + 'Bearer '.repeat(3000);
  const start = performance.now();
  const result = redactText(input);
  assert.ok(performance.now() - start < 50);
  assert.ok(!result.includes(value));
});

test('masks private IPs only when requested', () => {
  assert.equal(redactText('10.1.2.3'), '10.1.2.3');
  assert.equal(redactText('10.1.2.3 8.8.8.8', { privateIps: true }), '[REDACTED_IP] 8.8.8.8');
});
