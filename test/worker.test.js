import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatStatus } from '../web/status.js';

async function runWorkerMessage(payload) {
  const prevSelf = globalThis.self;
  const responses = [];
  const workerSelf = {
    postMessage(msg) {
      responses.push(msg);
    },
    onmessage: null,
  };
  globalThis.self = workerSelf;
  try {
    const workerUrl = pathToFileURL(resolve('web/worker.js')).href + `?t=${Date.now()}-${Math.random()}`;
    await import(workerUrl);
    workerSelf.onmessage({ data: payload });
    return responses[0];
  } finally {
    if (prevSelf === undefined) delete globalThis.self;
    else globalThis.self = prevSelf;
  }
}

test('worker: 100,002-event input surfaces droppedEvents and formatStatus marks incomplete', async () => {
  const lines = Array.from({ length: 100002 }, (_, i) => `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z ERROR repeated failure`).join('\n');
  const res = await runWorkerMessage({ input: lines, baseline: null, redact: true });
  assert.equal(res.report.totalParsedEvents, 100000);
  assert.equal(res.report.droppedEvents, 2);
  assert.equal(res.report.clusters[0].count, 100000);
  assert.match(res.markdown, /Completeness & Data Quality/);
  assert.match(res.markdown, /2 dropped events/);

  const status = formatStatus(res.report, res.baselineStats);
  assert.equal(status.incomplete, true);
  assert.equal(status.state, 'warning');
  assert.match(status.text, /Analysis incomplete/);
});

test('worker: enforces 10 MiB character limit and redacts synthetic secrets', async () => {
  const overLimit = await runWorkerMessage({ input: 'x'.repeat(10 * 1024 * 1024 + 1), baseline: null, redact: true });
  assert.match(overLimit.error, /10 MiB/);

  const secretRes = await runWorkerMessage({
    input: '2026-01-01T00:00:00Z ERROR auth failed Bearer syntheticsecret999 user=dev@example.test\n',
    baseline: null,
    redact: true,
  });
  const serialized = JSON.stringify(secretRes);
  assert.ok(!serialized.includes('syntheticsecret999'));
  assert.ok(!serialized.includes('dev@example.test'));
});

test('worker: normalizes unequal 10s vs 20s baseline diff without false regression', async () => {
  const base = Array.from({ length: 10 }, (_, i) => `2026-01-01T00:00:${String(i).padStart(2, '0')}Z ERROR steady`).join('\n');
  const inc = Array.from({ length: 20 }, (_, i) => `2026-01-01T00:00:${String(i).padStart(2, '0')}Z ERROR steady`).join('\n');
  const res = await runWorkerMessage({ input: inc, baseline: base, redact: true });
  assert.equal(res.diffReport.rateComparable, true);
  assert.equal(res.diffReport.spikingTemplates.length, 0);
  const status = formatStatus(res.report, res.baselineStats);
  assert.equal(status.incomplete, false);
  assert.match(status.text, /Analysis complete/);
});

test('worker: untimestamped error count increase renders count-increase section in diff Markdown', async () => {
  const res = await runWorkerMessage({
    input: 'ERROR build step failed\nERROR build step failed\n',
    baseline: 'ERROR build step failed\n',
    redact: true,
  });
  assert.equal(res.diffReport.untimestampedRegressions.length, 1);
  assert.match(res.diff, /## Untimestamped count increases/);
  assert.match(res.diff, /1 -> 2 events/);
});

test('worker: mixed heartbeat log untimestamped error increase renders 2 -> 3 events in diff Markdown', async () => {
  const heartbeats = '2026-01-01T00:00:00Z INFO heartbeat\n2026-01-01T00:00:01Z INFO heartbeat\n';
  const base = `${heartbeats}ERROR build step failed\nERROR build step failed\n`;
  const inc = `${base}ERROR build step failed\n`;
  const res = await runWorkerMessage({ input: inc, baseline: base, redact: true });
  assert.equal(res.diffReport.rateComparable, true);
  assert.equal(res.diffReport.spikingTemplates.length, 0);
  assert.equal(res.diffReport.untimestampedRegressions.length, 1);
  assert.equal(res.diffReport.untimestampedRegressions[0].baselineCount, 2);
  assert.equal(res.diffReport.untimestampedRegressions[0].count, 3);
  assert.match(res.diff, /## Untimestamped count increases/);
  assert.match(res.diff, /2 -> 3 events/);
});

test('serve: serves all workbench HTML, JS, CSS, and core ESM assets with 200 OK', async t => {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['bin/tracelens.js', 'serve', '--port', String(port)], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => child.kill());
  await Promise.race([once(child.stderr, 'data'), once(child, 'exit').then(() => { throw new Error('server exited'); })]);

  async function fetchHead(path) {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'HEAD' }, res => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, contentType: res.headers['content-type'] }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  for (const path of ['/', '/app.js', '/worker.js', '/status.js', '/styles.css', '/src/core/parser.mjs', '/src/core/clusterer.mjs', '/src/core/correlator.mjs', '/src/core/redactor.mjs', '/src/core/exporter.mjs']) {
    const res = await fetchHead(path);
    assert.equal(res.status, 200, `Expected 200 for ${path}`);
    assert.ok(res.contentType, `Expected Content-Type for ${path}`);
  }
});
