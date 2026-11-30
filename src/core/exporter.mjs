/**
 * Markdown postmortem, JSON report, and diff summary exporters.
 */

export function exportMarkdown(report) {
  const escape = value => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
  const lines = ['# TraceLens Incident Report', '', 'Trigger candidates and downstream spikes reflect temporal correlation, not proven causation.', '', '## Trigger candidates'];
  for (const spike of report?.triggerCandidates || []) lines.push(`- ${escape(spike.template)} — ${new Date(spike.timestampMs).toISOString()} (${spike.count} events)`);
  if (!report?.triggerCandidates?.length) lines.push('- None detected');
  lines.push('', '## Blast radius');
  for (const spike of report?.blastRadius || []) lines.push(`- ${escape(spike.template)} — ${new Date(spike.timestampMs).toISOString()} (${spike.count} events)`);
  if (!report?.blastRadius?.length) lines.push('- None detected');
  lines.push('', '## Clusters', '', '| Template | Count | Level |', '| --- | ---: | --- |');
  for (const cluster of report?.clusters || []) lines.push(`| ${escape(cluster.template)} | ${cluster.count} | ${escape(cluster.level)} |`);
  return lines.join('\n') + '\n';
}

export function exportDiff(diff) {
  const lines = ['# TraceLens Incident Diff', '', '## New templates'];
  for (const item of diff?.newTemplates || []) lines.push(`- ${String(item.template).replace(/[\r\n]+/g, ' ')} (${item.count})`);
  if (!diff?.newTemplates?.length) lines.push('- None');
  lines.push('', '## Increased rates');
  for (const item of diff?.spikingTemplates || []) lines.push(`- ${String(item.template).replace(/[\r\n]+/g, ' ')}: ${item.rateRatio.toFixed(2)}x`);
  if (!diff?.spikingTemplates?.length) lines.push('- None');
  return lines.join('\n') + '\n';
}

export function exportJson(report) {
  return JSON.stringify(report, null, 2);
}
