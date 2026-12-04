import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import { once } from 'node:events';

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

test('serve rejects traversal, unsafe methods, and oversized files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-serve-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ['bin', 'src', 'web']) await cp(name, join(dir, name), { recursive: true });
  await writeFile(join(dir, 'package.json'), '{"type":"module","private":"sentinel"}');
  await writeFile(join(dir, 'web', 'large.js'), 'x'.repeat(2 * 1024 * 1024 + 1));
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, [join(dir, 'bin/tracelens.js'), 'serve', '--port', String(port)], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => { child.kill(); });
  await Promise.race([once(child.stderr, 'data'), once(child, 'exit').then(() => { throw new Error('server exited'); })]);
  function get(path, method = 'GET') {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject); req.end();
    });
  }
  assert.equal(await get('/'), 200);
  assert.equal(await get('/', 'HEAD'), 200);
  assert.equal(await get('/', 'POST'), 405);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/%2e%2e%2fpackage.json', '/large.js']) assert.notEqual(await get(path), 200);
});

test('analyze JSON serializes non-empty per-cluster timestampBuckets', () => {
  const result = run('analyze', 'test/fixtures/db-cascade.log', '--out', 'json');
  assert.equal(result.status, 0);
  const parsed = JSON.parse(result.stdout);
  const firstBuckets = parsed.clusters[0].timestampBuckets;
  assert.ok(firstBuckets && typeof firstBuckets === 'object' && Object.keys(firstBuckets).length > 0);
});

test('diff exits 0 on identical untimestamped error logs under --fail-on-spike', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-same-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const logA = join(dir, 'a.log');
  const logB = join(dir, 'b.log');
  const content = 'ERROR repeated build failure\nERROR repeated build failure\n';
  await writeFile(logA, content);
  await writeFile(logB, content);
  const result = run('diff', logA, logB, '--fail-on-spike', '--out', 'json');
  assert.equal(result.status, 0);
});

test('diff exits 3 on incomplete input when errors are dropped beyond 100k cap', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-inc-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseLog = join(dir, 'base.log');
  const incLog = join(dir, 'inc.log');
  await writeFile(baseLog, '2026-01-01T00:00:00Z INFO ok\n');
  const lines = Array.from({ length: 100000 }, () => '2026-01-01T00:00:00Z INFO ok');
  lines.push('2026-01-01T00:00:10Z ERROR dropped beyond cap');
  await writeFile(incLog, lines.join('\n') + '\n');
  const result = run('diff', baseLog, incLog, '--fail-on-spike', '--out', 'json');
  assert.equal(result.status, 3);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.incomplete, true);
  assert.equal(parsed.incidentStats.droppedEvents, 1);
});

test('diff window flags filter out events outside the specified interval', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-win-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseLog = join(dir, 'base.log');
  const incLog = join(dir, 'inc.log');
  await writeFile(baseLog, '2026-01-01T00:00:00Z INFO ok\n2026-01-01T00:00:10Z INFO ok\n');
  await writeFile(incLog, '2026-01-01T00:00:00Z INFO ok\n2026-01-01T00:00:10Z INFO ok\n2026-01-01T00:05:00Z ERROR outside window\n');
  const result = run(
    'diff',
    baseLog,
    incLog,
    '--baseline-window',
    '2026-01-01T00:00:00Z..2026-01-01T00:00:15Z',
    '--incident-window',
    '2026-01-01T00:00:00Z..2026-01-01T00:00:15Z',
    '--fail-on-spike',
    '--out',
    'json'
  );
  assert.equal(result.status, 0);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.newTemplates.length, 0);
});

test('diff exits 0 on identical mixed-status (500 + 503) untimestamped logs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-mixed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const logA = join(dir, 'a.log');
  const logB = join(dir, 'b.log');
  const content = [
    '{"service":"api","httpStatus":500,"message":"upstream failed"}',
    '{"service":"api","httpStatus":500,"message":"upstream failed"}',
    '{"service":"api","httpStatus":500,"message":"upstream failed"}',
    '{"service":"api","httpStatus":503,"message":"upstream failed"}',
  ].join('\n') + '\n';
  await writeFile(logA, content);
  await writeFile(logB, content);
  const result = run('diff', logA, logB, '--fail-on-spike', '--out', 'json');
  assert.equal(result.status, 0);
});

test('diff window flags do not let 100k out-of-window lines exhaust cap before in-window events', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-wincap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseLog = join(dir, 'base.log');
  const incLog = join(dir, 'inc.log');
  await writeFile(baseLog, '2026-01-01T00:05:00Z INFO ok\n');
  const lines = Array.from({ length: 100000 }, () => '2026-01-01T00:00:00Z INFO early noise');
  lines.push('2026-01-01T00:05:00Z ERROR in-window failure');
  lines.push('2026-01-01T00:05:01Z ERROR in-window failure');
  await writeFile(incLog, lines.join('\n') + '\n');
  const result = run(
    'diff',
    baseLog,
    incLog,
    '--baseline-window',
    '2026-01-01T00:04:50Z..2026-01-01T00:05:10Z',
    '--incident-window',
    '2026-01-01T00:04:50Z..2026-01-01T00:05:10Z',
    '--fail-on-spike',
    '--out',
    'json'
  );
  assert.equal(result.status, 1);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.incomplete, false);
  assert.equal(parsed.incidentStats.droppedEvents, 0);
  assert.equal(parsed.incidentStats.totalParsedEvents, 2);
});

test('diff Markdown explains untimestamped error count increases when exiting 1', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-md-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseLog = join(dir, 'base.log');
  const incLog = join(dir, 'inc.log');
  await writeFile(baseLog, 'ERROR build step failed\n');
  await writeFile(incLog, 'ERROR build step failed\nERROR build step failed\n');
  const result = run('diff', baseLog, incLog, '--fail-on-spike', '--out', 'md');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /## Untimestamped count increases/);
  assert.match(result.stdout, /1 -> 2 events/);
});

test('diff ignores oversized lines outside the selected window without exiting 3', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-winoversize-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseLog = join(dir, 'base.log');
  const incLog = join(dir, 'inc.log');
  await writeFile(baseLog, '2026-01-01T00:05:00Z INFO ok\n');
  const hugeOutside = `2026-01-01T00:00:00Z INFO ${'x'.repeat(20000)}\n`;
  await writeFile(incLog, `${hugeOutside}2026-01-01T00:05:00Z INFO ok\n`);
  const result = run(
    'diff',
    baseLog,
    incLog,
    '--baseline-window',
    '2026-01-01T00:04:50Z..2026-01-01T00:05:10Z',
    '--incident-window',
    '2026-01-01T00:04:50Z..2026-01-01T00:05:10Z',
    '--fail-on-spike',
    '--out',
    'json'
  );
  assert.equal(result.status, 0);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.incomplete, false);
  assert.equal(parsed.incidentStats.truncations, 0);
});

test('diff fails on untimestamped error regression in mixed heartbeat logs and passes on controls', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracelens-diff-mixed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const baseLog = join(dir, 'base.log');
  const incLog = join(dir, 'inc.log');
  const tsOnlyLog = join(dir, 'ts-only.log');
  const heartbeats = '2026-01-01T00:00:00Z INFO heartbeat\n2026-01-01T00:00:01Z INFO heartbeat\n';
  const baseContent = `${heartbeats}ERROR build step failed\nERROR build step failed\n`;
  await writeFile(baseLog, baseContent);
  await writeFile(incLog, `${baseContent}ERROR build step failed\n`);
  await writeFile(tsOnlyLog, `${baseContent}2026-01-01T00:00:02Z ERROR build step failed\n`);

  const failRes = run('diff', baseLog, incLog, '--fail-on-spike', '--out', 'md');
  assert.equal(failRes.status, 1);
  assert.match(failRes.stdout, /## Untimestamped count increases/);
  assert.match(failRes.stdout, /2 -> 3 events/);

  const identicalRes = run('diff', baseLog, baseLog, '--fail-on-spike', '--out', 'json');
  assert.equal(identicalRes.status, 0);
  const identicalJson = JSON.parse(identicalRes.stdout);
  assert.equal(identicalJson.untimestampedRegressions.length, 0);

  const tsOnlyRes = run('diff', baseLog, tsOnlyLog, '--fail-on-spike', '--out', 'json');
  assert.equal(tsOnlyRes.status, 0);
  const tsOnlyJson = JSON.parse(tsOnlyRes.stdout);
  assert.equal(tsOnlyJson.untimestampedRegressions.length, 0);
});
