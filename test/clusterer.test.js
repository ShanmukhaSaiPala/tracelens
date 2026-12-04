import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMessage, clusterEvents } from '../src/core/clusterer.mjs';
import { parseLogs } from '../src/core/parser.mjs';

test('masks dynamic tokens deterministically', () => {
  assert.equal(normalizeMessage('fail 10.1.2.3 42 /tmp/a 2026-01-01T00:00:00Z'), 'fail <IP> <NUM> <PATH> <TS>');
});

test('groups mixed-format events when metadata partitioning is disabled and retains normalized stack sample', () => {
  const events = parseLogs('{"timestamp":"2026-01-01T00:00:00Z","level":"error","msg":"failed 42"}\n  at /tmp/a\n2026-01-01T00:00:01Z failed 43\n');
  const { clusters } = clusterEvents(events, { partitionByMetadata: false });
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].count, 2);
  assert.deepEqual(clusters[0].stackSample, ['at <PATH>']);
  assert.equal(clusters[0].lastSeenMs - clusters[0].firstSeenMs, 1000);
});

test('partitions Nginx 200 and 503 into separate INFO and ERROR clusters', () => {
  const events = parseLogs(
    '192.0.2.10 - - [01/Jan/2026:00:00:01 +0000] "GET /health HTTP/1.1" 200 12\n' +
    '192.0.2.11 - - [01/Jan/2026:00:00:02 +0000] "GET /health HTTP/1.1" 503 12\n' +
    '192.0.2.12 - - [01/Jan/2026:00:00:02 +0000] "GET /health HTTP/1.1" 503 12\n'
  );
  const { clusters } = clusterEvents(events);
  assert.equal(clusters.length, 2);
  const okCluster = clusters.find(c => c.httpStatus === 200);
  const errCluster = clusters.find(c => c.httpStatus === 503);
  assert.equal(okCluster.level, 'INFO');
  assert.equal(okCluster.count, 1);
  assert.equal(errCluster.level, 'ERROR');
  assert.equal(errCluster.count, 2);
});

test('merges varying token positions and reports rejected events at the cap', () => {
  const events = ['connection alpha failed', 'connection beta failed', 'connection gamma failed', 'different event here'].map(message => ({ message, stackLines: [] }));
  const result = clusterEvents(events, { maxClusters: 1, similarityThreshold: 0.6 });
  assert.equal(result.clusters[0].template, 'connection <*> failed');
  assert.equal(result.clusters[0].count, 3);
  assert.equal(result.droppedClusters, 1);
});
