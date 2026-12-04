import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createParser } from '../src/core/parser.mjs';
import { createClusterer } from '../src/core/clusterer.mjs';
import { correlateIncident } from '../src/core/correlator.mjs';

function runStreamingBench(count, lineFn) {
  const startMemory = process.memoryUsage().rss;
  const start = performance.now();
  const clusterer = createClusterer({ maxClusters: 10000 });
  const parser = createParser({
    maxEvents: count,
    onEvent(event) {
      clusterer.add(event);
    },
  });
  for (let i = 0; i < count; i++) parser.write(lineFn(i));
  const parsed = parser.finish();
  const clustered = clusterer.finish();
  correlateIncident(clustered.clusters, { timestampStats: clustered.timestampStats });
  const elapsedMs = Math.round(performance.now() - start);
  const rssIncreaseBytes = process.memoryUsage().rss - startMemory;
  return { lines: count, elapsedMs, rssIncreaseBytes, clusters: clustered.clusters.length, dropped: parsed.dropped };
}

// 1. 100,000-line 2-cluster streaming benchmark
const bench100k = runStreamingBench(100000, i => {
  const second = String(i % 60).padStart(2, '0');
  return i % 2
    ? `2026-01-01T00:00:${second}Z ERROR service timeout ${i}\n`
    : `{"timestamp":"2026-01-01T00:00:${second}Z","level":"error","msg":"service timeout ${i}"}\n`;
});
console.log(JSON.stringify({ benchmark: '100k_2cluster', ...bench100k }));
assert.equal(bench100k.dropped, 0);
assert.ok(bench100k.rssIncreaseBytes < 96 * 1024 * 1024, `100k RSS increase ${bench100k.rssIncreaseBytes} exceeds 96 MiB`);
assert.ok(bench100k.elapsedMs < 750, `100k elapsed ${bench100k.elapsedMs}ms exceeds 750ms`);

// 2. 8,000 distinct 8+ token patterns high-diversity benchmark
const bench8k = runStreamingBench(8000, i => {
  const s = String(i % 60).padStart(2, '0');
  return `2026-01-01T00:00:${s}Z ERROR mod${i} action${i} target${i} subsystem${i} code${i} phase${i} detail${i} status${i}\n`;
});
console.log(JSON.stringify({ benchmark: '8k_distinct_patterns', ...bench8k }));
assert.equal(bench8k.dropped, 0);
assert.equal(bench8k.clusters, 8000);
assert.ok(bench8k.rssIncreaseBytes < 128 * 1024 * 1024, `8k RSS increase ${bench8k.rssIncreaseBytes} exceeds 128 MiB`);
assert.ok(bench8k.elapsedMs < 500, `8k distinct patterns elapsed ${bench8k.elapsedMs}ms exceeds 500ms`);
