export function formatStatus(report, baselineStats = null) {
  const droppedEvents = report?.droppedEvents ?? 0;
  const droppedClusters = report?.droppedClusters ?? 0;
  const truncations = report?.truncations ?? 0;
  const baseDroppedEvents = baselineStats?.droppedEvents ?? 0;
  const baseDroppedClusters = baselineStats?.droppedClusters ?? 0;
  const baseTruncations = baselineStats?.truncations ?? 0;

  const incomplete =
    droppedEvents > 0 ||
    droppedClusters > 0 ||
    truncations > 0 ||
    baseDroppedEvents > 0 ||
    baseDroppedClusters > 0 ||
    baseTruncations > 0;

  if (incomplete) {
    let text = `Analysis incomplete (input cap reached): ${report?.totalParsedEvents ?? 0} events analyzed, ${droppedEvents} events dropped, ${droppedClusters} clusters dropped, ${truncations} lines/events truncated.`;
    if (baseDroppedEvents > 0 || baseDroppedClusters > 0 || baseTruncations > 0) {
      text += ` Baseline: ${baseDroppedEvents} events dropped, ${baseDroppedClusters} clusters dropped, ${baseTruncations} truncated.`;
    }
    return { incomplete: true, state: 'warning', text };
  }

  const ts = report?.timestampStats || {};
  let text = `Analysis complete (${report?.totalParsedEvents ?? 0} events analyzed, 0 dropped, 0 truncated)`;
  if ((ts.missing ?? 0) > 0 || (ts.ambiguous ?? 0) > 0 || (ts.invalid ?? 0) > 0) {
    text += ` — timestamps: ${ts.missing ?? 0} missing, ${ts.ambiguous ?? 0} ambiguous, ${ts.invalid ?? 0} invalid.`;
  }
  return { incomplete: false, state: 'ok', text };
}
