import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

test('labeled incident corpus achieves 0% FNR, 0% FPR, 100% Top-1 trigger accuracy, and 100% raw-line evidence', () => {
  const corpusDir = 'test/fixtures/incidents';
  const cases = readdirSync(corpusDir).sort();
  assert.ok(cases.length >= 8, `Expected at least 8 labeled cases, got ${cases.length}`);

  let tp = 0, fn = 0, tn = 0, fp = 0;

  for (const name of cases) {
    const dir = join(corpusDir, name);
    const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
    const res = spawnSync(
      process.execPath,
      ['bin/tracelens.js', 'diff', join(dir, 'baseline.log'), join(dir, 'incident.log'), '--out', 'json', '--fail-on-spike'],
      { encoding: 'utf8' }
    );
    const diff = JSON.parse(res.stdout);

    if (expected.expectedRegression) {
      let ok = res.status === 1;
      if (expected.expectedTriggerService) {
        ok = ok && diff.triggerCandidates[0]?.service === expected.expectedTriggerService;
      }
      if (expected.expectedTriggerMatch) {
        ok = ok && new RegExp(expected.expectedTriggerMatch).test(diff.triggerCandidates[0]?.template || '');
      }
      if (expected.expectedTriggerLevel) {
        ok = ok && diff.triggerCandidates[0]?.level === expected.expectedTriggerLevel;
      }
      if (expected.expectedHttpStatus != null) {
        ok = ok && diff.triggerCandidates[0]?.httpStatus === expected.expectedHttpStatus;
      }
      if (expected.expectUntimestamped) {
        ok = ok && diff.untimestampedAnomalies.length > 0;
      }
      if (expected.expectEscalation) {
        ok = ok && diff.escalations.length > 0;
      }
      if (expected.expectDroppedEvents != null) {
        ok = ok && diff.incidentStats?.droppedEvents === expected.expectDroppedEvents;
      }
      // Verify 100% original-line evidence coverage on reported findings
      const findings = [...diff.triggerCandidates, ...diff.newTemplates, ...diff.escalations, ...diff.untimestampedAnomalies];
      ok = ok && findings.length > 0 && findings.every(f => Array.isArray(f.samples) && f.samples.length > 0 && f.samples[0].lineNumber != null);

      if (ok) tp++;
      else fn++;
      assert.ok(ok, `Case ${name} failed positive incident expectations (status=${res.status})`);
    } else {
      const ok = res.status === 0 && diff.escalations.length === 0 && diff.untimestampedAnomalies.length === 0;
      if (ok) tn++;
      else fp++;
      assert.ok(ok, `Case ${name} produced false alarm (status=${res.status})`);
    }
  }

  const fnr = fn / (tp + fn);
  const fpr = fp / (fp + tn);
  assert.equal(fnr, 0, `FNR must be 0%, got ${fnr}`);
  assert.equal(fpr, 0, `FPR must be 0%, got ${fpr}`);
});
