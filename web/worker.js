import { createParser } from '../src/core/parser.mjs';
import { redactText } from '../src/core/redactor.mjs';
import { createClusterer } from '../src/core/clusterer.mjs';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';
import { exportMarkdown, exportDiff } from '../src/core/exporter.mjs';

const MAX_INPUT_CHARS = 10 * 1024 * 1024;

function redactEvent(event) {
  event.message = redactText(event.message);
  event.raw = redactText(event.raw);
  event.service = redactText(event.service);
  if (event.stackLines && event.stackLines.length > 0) {
    event.stackLines = event.stackLines.map(redactText);
  }
}

function analyze(input, redact) {
  const clusterer = createClusterer();
  const parser = createParser({
    onEvent(event) {
      if (redact) redactEvent(event);
      clusterer.add(event);
    },
  });
  parser.write(input);
  const parsed = parser.finish();
  const clustered = clusterer.finish();
  return {
    ...correlateIncident(clustered.clusters, { timestampStats: clustered.timestampStats }),
    totalParsedEvents: parsed.emitted,
    droppedClusters: clustered.droppedClusters,
    droppedEvents: parsed.dropped,
    truncations: parsed.truncations,
    minPositiveDeltaMs: clustered.minPositiveDeltaMs,
  };
}

function pickStats(report) {
  if (!report) return null;
  return {
    totalParsedEvents: report.totalParsedEvents,
    droppedEvents: report.droppedEvents,
    droppedClusters: report.droppedClusters,
    truncations: report.truncations,
    timestampStats: report.timestampStats,
  };
}

self.onmessage = ({ data }) => {
  try {
    if (
      typeof data.input !== 'string' ||
      data.input.length > MAX_INPUT_CHARS ||
      (data.baseline != null && (typeof data.baseline !== 'string' || data.baseline.length > MAX_INPUT_CHARS))
    ) {
      throw new Error('Input exceeds the 10 MiB character limit.');
    }
    const report = analyze(data.input, Boolean(data.redact));
    const baselineReport = data.baseline == null ? null : analyze(data.baseline, Boolean(data.redact));
    const baselineStats = pickStats(baselineReport);
    const incidentStats = pickStats(report);
    const diffReport =
      baselineReport == null
        ? null
        : diffIncidents(baselineReport.clusters, report.clusters, {
            baselineMinPositiveDeltaMs: baselineReport.minPositiveDeltaMs,
            incidentMinPositiveDeltaMs: report.minPositiveDeltaMs,
            baselineStats,
            incidentStats,
          });
    self.postMessage({
      report,
      markdown: exportMarkdown(report),
      diff: diffReport ? exportDiff(diffReport) : '',
      diffReport,
      baselineStats,
    });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
