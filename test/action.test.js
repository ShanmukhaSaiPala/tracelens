import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ACTION_SCRIPT = `
set -e
ARGS=()
if [ -n "$TRACELENS_BASELINE" ]; then
  ARGS+=(diff "$TRACELENS_BASELINE" "$TRACELENS_LOG")
  if [ "$TRACELENS_REDACT" = "false" ]; then ARGS+=(--no-redact); else ARGS+=(--redact); fi
  if [ -n "$TRACELENS_BASE_WIN" ]; then ARGS+=(--baseline-window "$TRACELENS_BASE_WIN"); fi
  if [ -n "$TRACELENS_INC_WIN" ]; then ARGS+=(--incident-window "$TRACELENS_INC_WIN"); fi
else
  ARGS+=(analyze "$TRACELENS_LOG")
  if [ "$TRACELENS_REDACT" != "false" ]; then ARGS+=(--redact); fi
fi
ARGS+=(--out md)
if [ "$TRACELENS_FAIL" = "true" ]; then ARGS+=(--fail-on-spike); fi

STATUS=0
REPORT=$(node "$TRACELENS_ACTION_PATH/bin/tracelens.js" "\${ARGS[@]}") || STATUS=$?
printf '%s\\n' "$REPORT" >> "$GITHUB_STEP_SUMMARY"
exit "$STATUS"
`;

test('repository includes MIT LICENSE matching package.json', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(pkg.license, 'MIT');
  const license = readFileSync('LICENSE', 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(license, /Shanmukha Sai Pala/);
});

test('action.yml declares expected composite inputs and summary execution', () => {
  const yml = readFileSync('action.yml', 'utf8');
  assert.match(yml, /using:\s*composite/);
  assert.match(yml, /log-file:/);
  assert.match(yml, /baseline-file:/);
  assert.match(yml, /fail-on-spike:/);
  assert.match(yml, /GITHUB_STEP_SUMMARY/);
});

test('action script runs single-file analyze and baseline diff and writes GITHUB_STEP_SUMMARY even on exit 1', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tracelens-action-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summarySingle = join(dir, 'summary-single.md');
  const summaryDiff = join(dir, 'summary-diff.md');

  const singleRes = spawnSync('bash', ['-c', ACTION_SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TRACELENS_ACTION_PATH: resolve('.'),
      TRACELENS_LOG: 'test/fixtures/db-cascade.log',
      TRACELENS_BASELINE: '',
      TRACELENS_FAIL: 'true',
      TRACELENS_REDACT: 'true',
      GITHUB_STEP_SUMMARY: summarySingle,
    },
  });
  assert.equal(singleRes.status, 1);
  const singleMd = readFileSync(summarySingle, 'utf8');
  assert.match(singleMd, /# TraceLens Incident Report/);
  assert.match(singleMd, /db timeout/);

  const diffRes = spawnSync('bash', ['-c', ACTION_SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TRACELENS_ACTION_PATH: resolve('.'),
      TRACELENS_LOG: 'test/fixtures/db-cascade.log',
      TRACELENS_BASELINE: 'test/fixtures/baseline.log',
      TRACELENS_FAIL: 'true',
      TRACELENS_REDACT: 'true',
      GITHUB_STEP_SUMMARY: summaryDiff,
    },
  });
  assert.equal(diffRes.status, 1);
  const diffMd = readFileSync(summaryDiff, 'utf8');
  assert.match(diffMd, /# TraceLens Incident Diff/);
  assert.match(diffMd, /## New templates/);

  const baseMixed = join(dir, 'base-mixed.log');
  const incMixed = join(dir, 'inc-mixed.log');
  const summaryMixed = join(dir, 'summary-mixed.md');
  const heartbeats = '2026-01-01T00:00:00Z INFO heartbeat\n2026-01-01T00:00:01Z INFO heartbeat\n';
  const baseMixedContent = `${heartbeats}ERROR build step failed\nERROR build step failed\n`;
  writeFileSync(baseMixed, baseMixedContent);
  writeFileSync(incMixed, `${baseMixedContent}ERROR build step failed\n`);
  const mixedRes = spawnSync('bash', ['-c', ACTION_SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TRACELENS_ACTION_PATH: resolve('.'),
      TRACELENS_LOG: incMixed,
      TRACELENS_BASELINE: baseMixed,
      TRACELENS_FAIL: 'true',
      TRACELENS_REDACT: 'true',
      GITHUB_STEP_SUMMARY: summaryMixed,
    },
  });
  assert.equal(mixedRes.status, 1);
  const mixedMd = readFileSync(summaryMixed, 'utf8');
  assert.match(mixedMd, /## Untimestamped count increases/);
  assert.match(mixedMd, /2 -> 3 events/);
});
