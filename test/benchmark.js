import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createParser } from '../src/core/parser.mjs';
import { clusterEvents } from '../src/core/clusterer.mjs';
import { correlateIncident } from '../src/core/correlator.mjs';

const count = 100000;
const startMemory = process.memoryUsage().rss;
const start = performance.now();
const parser = createParser({ maxEvents: count });
for (let i = 0; i < count; i++) {
  const second = String(i % 60).padStart(2, '0');
  parser.write(i % 2 ? `2026-01-01T00:00:${second}Z ERROR service timeout ${i}\n` : `{"timestamp":"2026-01-01T00:00:${second}Z","level":"error","msg":"service timeout ${i}"}\n`);
}
const parsed = parser.finish();
const grouped = clusterEvents(parsed.events);
correlateIncident(grouped.clusters);
const elapsed = performance.now() - start;
const rssIncrease = process.memoryUsage().rss - startMemory;
console.log(JSON.stringify({ lines: count, elapsedMs: Math.round(elapsed), rssIncreaseBytes: rssIncrease, clusters: grouped.clusters.length }));
assert.equal(parsed.events.length, count);
assert.equal(parsed.dropped, 0);
assert.ok(rssIncrease < 512 * 1024 * 1024, 'RSS increase exceeds 512 MiB');
assert.ok(elapsed < 1500, '100,000-line pipeline exceeds 1.5 seconds');
