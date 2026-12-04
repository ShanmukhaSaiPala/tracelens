import test from 'node:test';
import assert from 'node:assert/strict';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';
import { readFileSync } from 'node:fs';
import { parseLogs } from '../src/core/parser.mjs';
import { clusterEvents } from '../src/core/clusterer.mjs';

test('ranks an earlier error spike before downstream cascade', () => {
  const clusters = [
    { templateId: 'a', template: 'db failure', level: 'ERROR', eventTimestamps: [0, 2000, 2000, 2000] },
    { templateId: 'b', template: 'api failure', level: 'ERROR', eventTimestamps: [0, 3000, 3000] },
  ];
  const result = correlateIncident(clusters, { bucketMs: 1000 });
  assert.equal(result.triggerCandidates[0].templateId, 'a');
  assert.equal(result.blastRadius[0].templateId, 'b');
});

test('elevates a single initiating error at t=0 before a downstream burst', () => {
  const events = parseLogs(
    '2026-01-01T00:00:00Z ERROR db connection refused\n' +
    '2026-01-01T00:00:01Z ERROR api timeout\n' +
    '2026-01-01T00:00:01Z ERROR api timeout\n' +
    '2026-01-01T00:00:01Z ERROR api timeout\n'
  );
  const { clusters, timestampStats } = clusterEvents(events);
  const result = correlateIncident(clusters, { bucketMs: 1000, timestampStats });
  assert.match(result.triggerCandidates[0].template, /db connection refused/);
  assert.match(result.blastRadius[0].template, /api timeout/);
});

test('detects a cascade from the synthetic incident fixture', () => {
  const text = readFileSync(new URL('./fixtures/db-cascade.log', import.meta.url), 'utf8');
  const { clusters } = clusterEvents(parseLogs(text), { similarityThreshold: 0.8 });
  const report = correlateIncident(clusters, { bucketMs: 1000 });
  assert.match(report.triggerCandidates[0].template, /db timeout/);
  assert.match(report.blastRadius[0].template, /api unavailable/);
});

test('compares rates with explicit equal durations and represents new templates without a finite ratio', () => {
  const diff = diffIncidents(
    [{ template: 'a', count: 2 }],
    [{ template: 'a', count: 8 }, { template: 'b', count: 3 }],
    { baselineDurationMs: 1000, incidentDurationMs: 1000 }
  );
  assert.equal(diff.rateComparable, true);
  assert.equal(diff.spikingTemplates[0].rateRatio, 4);
  assert.equal(diff.newTemplates[0].rateRatio, null);
});

test('returns rateComparable false when timestamps and explicit durations are missing', () => {
  const diff = diffIncidents([{ template: 'a', count: 2 }], [{ template: 'a', count: 8 }]);
  assert.equal(diff.rateComparable, false);
  assert.equal(diff.durationSource, 'missing_timestamps');
  assert.equal(diff.spikingTemplates.length, 0);
});

test('normalizes unequal 10s vs 20s windows at 1 event/s without false regression', () => {
  const baseLines = Array.from({ length: 10 }, (_, i) => `2026-01-01T00:00:${String(i).padStart(2, '0')}Z ERROR steady error`).join('\n');
  const incLines = Array.from({ length: 20 }, (_, i) => `2026-01-01T00:00:${String(i).padStart(2, '0')}Z ERROR steady error`).join('\n');
  const b = clusterEvents(parseLogs(baseLines));
  const inc = clusterEvents(parseLogs(incLines));
  const diff = diffIncidents(b.clusters, inc.clusters, {
    baselineMinPositiveDeltaMs: b.minPositiveDeltaMs,
    incidentMinPositiveDeltaMs: inc.minPositiveDeltaMs,
  });
  assert.equal(diff.rateComparable, true);
  assert.equal(diff.baselineDurationMs, 10000);
  assert.equal(diff.incidentDurationMs, 20000);
  assert.equal(diff.spikingTemplates.length, 0);
});

test('uses all previous buckets for a later rate spike', () => {
  const clusters = [{ templateId: 'a', template: 'error', level: 'ERROR', eventTimestamps: [0, 1000, 2000, 3000, 3000, 3000, 3000] }];
  const result = correlateIncident(clusters, { bucketMs: 1000 });
  assert.equal(result.triggerCandidates[0].timestampMs, 3000);
  assert.equal(result.triggerCandidates[0].baselineMean, 1);
});

test('detects untimestamped error regression in mixed logs with inferred and explicit durations', () => {
  const heartbeats = '2026-01-01T00:00:00Z INFO heartbeat\n2026-01-01T00:00:01Z INFO heartbeat\n';
  const baseLines = `${heartbeats}ERROR build step failed\nERROR build step failed\n`;
  const incLines = `${heartbeats}ERROR build step failed\nERROR build step failed\nERROR build step failed\n`;
  const b = clusterEvents(parseLogs(baseLines));
  const inc = clusterEvents(parseLogs(incLines));

  const inferred = diffIncidents(b.clusters, inc.clusters, {
    baselineMinPositiveDeltaMs: b.minPositiveDeltaMs,
    incidentMinPositiveDeltaMs: inc.minPositiveDeltaMs,
  });
  assert.equal(inferred.rateComparable, true);
  assert.equal(inferred.spikingTemplates.length, 0);
  assert.equal(inferred.untimestampedRegressions.length, 1);
  assert.equal(inferred.untimestampedRegressions[0].baselineCount, 2);
  assert.equal(inferred.untimestampedRegressions[0].count, 3);

  const explicit = diffIncidents(b.clusters, inc.clusters, {
    baselineDurationMs: 1000,
    incidentDurationMs: 1000,
  });
  assert.equal(explicit.rateComparable, true);
  assert.equal(explicit.spikingTemplates.length, 0);
  assert.equal(explicit.untimestampedRegressions.length, 1);
  assert.equal(explicit.untimestampedRegressions[0].baselineCount, 2);
  assert.equal(explicit.untimestampedRegressions[0].count, 3);
});

test('mixed-log controls: identical logs and timestamped-only additions do not emit untimestampedRegressions', () => {
  const heartbeats = '2026-01-01T00:00:00Z INFO heartbeat\n2026-01-01T00:00:01Z INFO heartbeat\n';
  const baseLines = `${heartbeats}ERROR build step failed\nERROR build step failed\n`;
  const b = clusterEvents(parseLogs(baseLines));

  const identical = diffIncidents(b.clusters, b.clusters, {
    baselineMinPositiveDeltaMs: b.minPositiveDeltaMs,
    incidentMinPositiveDeltaMs: b.minPositiveDeltaMs,
  });
  assert.equal(identical.rateComparable, true);
  assert.equal(identical.spikingTemplates.length, 0);
  assert.equal(identical.untimestampedRegressions.length, 0);

  const tsOnlyInc = clusterEvents(parseLogs(`${baseLines}2026-01-01T00:00:02Z ERROR build step failed\n`));
  const tsOnlyDiff = diffIncidents(b.clusters, tsOnlyInc.clusters, {
    baselineMinPositiveDeltaMs: b.minPositiveDeltaMs,
    incidentMinPositiveDeltaMs: tsOnlyInc.minPositiveDeltaMs,
  });
  assert.equal(tsOnlyDiff.untimestampedRegressions.length, 0);
});
