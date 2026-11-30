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
