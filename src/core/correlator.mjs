export function correlateIncident(clusters, options = {}) {
  const times = clusters.flatMap(c => c.eventTimestamps || []).filter(Number.isFinite);
  if (!times.length) return { triggerCandidates: [], blastRadius: [], timeline: [], clusters, bucketMs: options.bucketMs ?? 60000 };
  let min = Infinity, max = -Infinity;
  for (const t of times) { min = Math.min(min, t); max = Math.max(max, t); }
  const bucketMs = options.bucketMs ?? Math.max(1000, Math.ceil((max - min + 1) / 60 / 1000) * 1000);
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) throw new RangeError('bucketMs must be positive');
  const origin = Math.floor(min / bucketMs) * bucketMs;
  const count = Math.floor((max - origin) / bucketMs) + 1;
  if (count > (options.maxBuckets ?? 10000)) throw new RangeError('too many buckets');
  const timeline = Array.from({ length: count }, (_, i) => ({ timestampMs: origin + i * bucketMs, count: 0 }));
  const spikes = [];
  for (const cluster of clusters) {
    const buckets = Array(count).fill(0);
    for (const time of cluster.eventTimestamps || []) if (Number.isFinite(time)) { const i = Math.floor((time - origin) / bucketMs); buckets[i]++; timeline[i].count++; }
    let sum = buckets[0], sumSquares = buckets[0] ** 2;
    for (let i = 1; i < count; i++) {
      const mean = sum / i;
      const variance = Math.max(0, sumSquares / i - mean ** 2);
      const z = variance ? (buckets[i] - mean) / Math.sqrt(variance) : null;
      const ratio = mean ? buckets[i] / mean : null;
      if (buckets[i] >= (options.minSpikeCount ?? 2) && ((z !== null && z >= (options.zThreshold ?? 2)) || (mean === 0 && buckets[i] > 0) || (ratio !== null && ratio >= (options.rateThreshold ?? 3)))) {
        spikes.push({ templateId: cluster.templateId, template: cluster.template, level: cluster.level, timestampMs: timeline[i].timestampMs, count: buckets[i], baselineMean: mean, zScore: z, rateRatio: ratio });
        break;
      }
      sum += buckets[i];
      sumSquares += buckets[i] ** 2;
    }
  }
  spikes.sort((a, b) => a.timestampMs - b.timestampMs || String(a.templateId).localeCompare(String(b.templateId)));
  const trigger = spikes.find(s => /error|fatal/i.test(s.level || ''));
  return { triggerCandidates: trigger ? [trigger] : [], blastRadius: trigger ? spikes.filter(s => s !== trigger && s.timestampMs >= trigger.timestampMs) : [], timeline, clusters, bucketMs };
}

export function diffIncidents(baselineClusters, incidentClusters, options = {}) {
  const baseline = new Map(baselineClusters.map(c => [c.template, c]));
  const baselineMs = options.baselineDurationMs ?? 1, incidentMs = options.incidentDurationMs ?? 1;
  if (!(baselineMs > 0 && incidentMs > 0)) throw new RangeError('durations must be positive');
  const newTemplates = [], spikingTemplates = [];
  for (const c of incidentClusters) {
    const old = baseline.get(c.template);
    if (!old || !old.count) { newTemplates.push({ template: c.template, count: c.count, rateRatio: null }); continue; }
    const rateRatio = (c.count / incidentMs) / (old.count / baselineMs);
    if (rateRatio >= (options.rateThreshold ?? 2)) spikingTemplates.push({ template: c.template, baselineCount: old.count, incidentCount: c.count, rateRatio });
  }
  return { newTemplates, spikingTemplates };
}
