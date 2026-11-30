/**
 * Markdown postmortem, JSON report, and diff summary exporters.
 */

export function exportMarkdown(report) {
  // Stage 3 (Build): render full structured postmortem Markdown
  return `# TraceLens Incident Report\n\nClusters: ${report?.clusters?.length ?? 0}\n`;
}

export function exportJson(report) {
  return JSON.stringify(report, null, 2);
}
