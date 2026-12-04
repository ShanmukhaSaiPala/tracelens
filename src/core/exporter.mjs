/**
 * Markdown postmortem, plain-text, JSON report, and diff summary exporters.
 */

function escapeCell(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
}

function formatMeta(item) {
  const parts = [item.service || 'unknown', item.level || 'INFO'];
  if (item.httpStatus != null) parts.push(`HTTP ${item.httpStatus}`);
  return `[${parts.join(' | ')}]`;
}

function appendSampleQuotes(lines, samples) {
  for (const s of (samples || []).slice(0, 2)) {
    const lineTag = s.lineNumber != null ? `L${s.lineNumber}` : 'line';
    const raw = String(s.raw ?? '').replace(/[\r\n]+/g, ' \\n ');
    lines.push(`  > ${lineTag}: ${raw}`);
  }
}

function hasCompletenessIssues(stats) {
  if (!stats) return false;
  const ts = stats.timestampStats || {};
  return Boolean(
    (stats.droppedEvents ?? 0) > 0 ||
    (stats.droppedClusters ?? 0) > 0 ||
    (stats.truncations ?? 0) > 0 ||
    (ts.missing ?? 0) > 0 ||
    (ts.ambiguous ?? 0) > 0 ||
    (ts.invalid ?? 0) > 0
  );
}

function formatStatsLine(label, stats) {
  const ts = stats.timestampStats || {};
  return `- **${label}:** ${stats.totalParsedEvents ?? '?'} events analyzed, ${stats.droppedEvents ?? 0} dropped events, ${stats.droppedClusters ?? 0} dropped clusters, ${stats.truncations ?? 0} truncations (timestamps: ${ts.valid ?? 0} valid, ${ts.missing ?? 0} missing, ${ts.ambiguous ?? 0} ambiguous, ${ts.invalid ?? 0} invalid)`;
}

export function exportMarkdown(report) {
  const lines = [
    '# TraceLens Incident Report',
    '',
    'Trigger candidates and downstream spikes reflect temporal correlation, not proven causation.',
    '',
    '## Trigger candidates',
  ];
  for (const spike of report?.triggerCandidates || []) {
    lines.push(`- ${formatMeta(spike)} ${escapeCell(spike.template)} — ${new Date(spike.timestampMs).toISOString()} (${spike.count} events)`);
    appendSampleQuotes(lines, spike.samples);
  }
  if (!report?.triggerCandidates?.length) lines.push('- None detected');

  lines.push('', '## Blast radius');
  for (const spike of report?.blastRadius || []) {
    lines.push(`- ${formatMeta(spike)} ${escapeCell(spike.template)} — ${new Date(spike.timestampMs).toISOString()} (${spike.count} events)`);
    appendSampleQuotes(lines, spike.samples);
  }
  if (!report?.blastRadius?.length) lines.push('- None detected');

  if (report?.untimestampedAnomalies?.length) {
    lines.push('', '## Untimestamped anomalies');
    for (const item of report.untimestampedAnomalies) {
      lines.push(`- ${formatMeta(item)} ${escapeCell(item.template)} (${item.untimestampedCount ?? item.count} untimestamped events)`);
      appendSampleQuotes(lines, item.samples);
    }
  }

  lines.push('', '## Clusters', '', '| Service | Level | Status | Template | Count |', '| --- | --- | ---: | --- | ---: |');
  for (const cluster of report?.clusters || []) {
    const status = cluster.httpStatus != null ? String(cluster.httpStatus) : '-';
    lines.push(`| ${escapeCell(cluster.service ?? 'unknown')} | ${escapeCell(cluster.level)} | ${status} | ${escapeCell(cluster.template)} | ${cluster.count} |`);
  }

  if (hasCompletenessIssues(report)) {
    lines.push('', '## Completeness & Data Quality', formatStatsLine('Input', report));
  }

  return lines.join('\n') + '\n';
}

export function exportDiff(diff) {
  const lines = ['# TraceLens Incident Diff', ''];
  if (diff?.rateComparable) {
    lines.push(`Window comparison (${diff.durationSource}): baseline ${(diff.baselineDurationMs / 1000).toFixed(2)}s vs incident ${(diff.incidentDurationMs / 1000).toFixed(2)}s.`);
  } else {
    lines.push(`Window comparison (${diff?.durationSource ?? 'missing_timestamps'}): rate comparison disabled (missing timestamps or explicit durations).`);
  }

  lines.push('', '## New templates');
  for (const item of diff?.newTemplates || []) {
    lines.push(`- ${formatMeta(item)} ${escapeCell(item.template)} (${item.count})`);
    appendSampleQuotes(lines, item.samples);
  }
  if (!diff?.newTemplates?.length) lines.push('- None');

  lines.push('', '## Escalations');
  for (const item of diff?.escalations || []) {
    const baseTag = item.baselineHttpStatus != null ? `${item.baselineLevel}/${item.baselineHttpStatus}` : item.baselineLevel;
    const incTag = item.incidentHttpStatus != null ? `${item.incidentLevel}/${item.incidentHttpStatus}` : item.incidentLevel;
    lines.push(`- [${escapeCell(item.service ?? 'unknown')}] ${escapeCell(item.template)}: ${baseTag} (${item.baselineCount}) -> ${incTag} (${item.incidentCount})`);
    appendSampleQuotes(lines, item.samples);
  }
  if (!diff?.escalations?.length) lines.push('- None');

  lines.push('', '## Increased rates');
  for (const item of diff?.spikingTemplates || []) {
    lines.push(`- ${formatMeta(item)} ${escapeCell(item.template)}: ${item.rateRatio.toFixed(2)}x (${item.baselineRatePerSec.toFixed(3)}/s -> ${item.incidentRatePerSec.toFixed(3)}/s)`);
    appendSampleQuotes(lines, item.samples);
  }
  if (!diff?.spikingTemplates?.length) lines.push('- None');

  if (diff?.untimestampedRegressions?.length) {
    lines.push('', '## Untimestamped count increases');
    for (const item of diff.untimestampedRegressions) {
      lines.push(`- ${formatMeta(item)} ${escapeCell(item.template)}: ${item.baselineCount} -> ${item.count} events`);
      appendSampleQuotes(lines, item.samples);
    }
  }

  if (hasCompletenessIssues(diff?.baselineStats) || hasCompletenessIssues(diff?.incidentStats)) {
    lines.push('', '## Completeness & Data Quality');
    if (diff?.baselineStats) lines.push(formatStatsLine('Baseline', diff.baselineStats));
    if (diff?.incidentStats) lines.push(formatStatsLine('Incident', diff.incidentStats));
  }

  return lines.join('\n') + '\n';
}

export function exportText(report) {
  return exportMarkdown(report).replace(/^#+\s*/gm, '').replace(/^>\s*/gm, '  ');
}

export function exportDiffText(diff) {
  return exportDiff(diff).replace(/^#+\s*/gm, '').replace(/^>\s*/gm, '  ');
}

export function exportJson(report) {
  return JSON.stringify(report, null, 2);
}
