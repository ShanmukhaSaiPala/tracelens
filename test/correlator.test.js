import test from 'node:test';
import assert from 'node:assert/strict';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';

test('ranks an earlier error spike before downstream cascade', () => {
  const clusters = [{ templateId: 'a', template: 'db failure', level: 'ERROR', eventTimestamps: [0, 2000, 2000, 2000] }, { templateId: 'b', template: 'api failure', level: 'ERROR', eventTimestamps: [0, 3000, 3000] }];
  const result = correlateIncident(clusters, { bucketMs: 1000 });
  assert.equal(result.triggerCandidates[0].templateId, 'a');
  assert.equal(result.blastRadius[0].templateId, 'b');
});
test('compares rates and represents new templates without a finite ratio', () => {
  const diff = diffIncidents([{ template: 'a', count: 2 }], [{ template: 'a', count: 8 }, { template: 'b', count: 3 }]);
  assert.equal(diff.spikingTemplates[0].rateRatio, 4);
  assert.equal(diff.newTemplates[0].rateRatio, null);
});
