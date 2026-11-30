import { parseLogs } from '../src/core/parser.mjs';
import { redactText } from '../src/core/redactor.mjs';
import { clusterEvents } from '../src/core/clusterer.mjs';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';
import { exportMarkdown, exportDiff } from '../src/core/exporter.mjs';

function analyze(input, redact) {
  const events = parseLogs(input);
  if (redact) for (const event of events) {
    event.message = redactText(event.message); event.raw = redactText(event.raw);
    event.service = redactText(event.service); event.stackLines = event.stackLines.map(redactText);
  }
  const grouped = clusterEvents(events);
  return { ...correlateIncident(grouped.clusters), droppedClusters: grouped.droppedClusters };
}
self.onmessage = ({ data }) => {
  try {
    if (typeof data.input !== 'string' || data.input.length > 10 * 1024 * 1024 || (data.baseline != null && (typeof data.baseline !== 'string' || data.baseline.length > 10 * 1024 * 1024))) throw new Error('Input exceeds the 10 MiB character limit.');
    const report = analyze(data.input, data.redact);
    const diff = data.baseline == null ? null : diffIncidents(analyze(data.baseline, data.redact).clusters, report.clusters);
    self.postMessage({ report, markdown: exportMarkdown(report), diff: diff ? exportDiff(diff) : '' });
  } catch (error) { self.postMessage({ error: error.message }); }
};
