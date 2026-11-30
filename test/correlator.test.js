import test from 'node:test';
import assert from 'node:assert/strict';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';
import { readFileSync } from 'node:fs';
import { parseLogs } from '../src/core/parser.mjs';
import { clusterEvents } from '../src/core/clusterer.mjs';

test('ranks an earlier error spike before downstream cascade', () => {
  const clusters = [{ templateId: 'a', template: 'db failure', level: 'ERROR', eventTimestamps: [0, 2000, 2000, 2000] }, { templateId: 'b', template: 'api failure', level: 'ERROR', eventTimestamps: [0, 3000, 3000] }];
  const result = correlateIncident(clusters, { bucketMs: 1000 });
  assert.equal(result.triggerCandidates[0].templateId, 'a');
  assert.equal(result.blastRadius[0].templateId, 'b');
});
test('detects a cascade from the synthetic incident fixture', () => {
  const text = readFileSync(new URL('./fixtures/db-cascade.log', import.meta.url), 'utf8');
  const { clusters } = clusterEvents(parseLogs(text), { similarityThreshold: 0.8 });
  const report = correlateIncident(clusters, { bucketMs: 1000 });
  assert.match(report.triggerCandidates[0].template, /db timeout/);
  assert.match(report.blastRadius[0].template, /api unavailable/);
});
test('compares rates and represents new templates without a finite ratio', () => {
  const diff = diffIncidents([{ template: 'a', count: 2 }], [{ template: 'a', count: 8 }, { template: 'b', count: 3 }]);
  assert.equal(diff.spikingTemplates[0].rateRatio, 4);
  assert.equal(diff.newTemplates[0].rateRatio, null);
});
test('uses all previous buckets for a later rate spike', () => {
  const clusters = [{ templateId: 'a', template: 'error', level: 'ERROR', eventTimestamps: [0, 1000, 2000, 3000, 3000, 3000, 3000] }];
  const result = correlateIncident(clusters, { bucketMs: 1000 });
  assert.equal(result.triggerCandidates[0].timestampMs, 3000);
  assert.equal(result.triggerCandidates[0].baselineMean, 1);
});
