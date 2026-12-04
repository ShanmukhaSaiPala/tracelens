const SEVERITY_RANK = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 };

function isFailureCluster(cluster) {
  return /^(?:ERROR|FATAL)$/i.test(cluster?.level || '') || (cluster?.httpStatus != null && cluster.httpStatus >= 500);
}

function getHttpStatusClass(httpStatus) {
  if (httpStatus == null) return 'none';
  if (httpStatus >= 500) return String(httpStatus);
  if (httpStatus >= 400) return String(httpStatus);
  if (httpStatus >= 300) return '3xx';
  if (httpStatus >= 200) return '2xx';
  return '1xx';
}

function getClusterTimestamps(cluster) {
  if (cluster.timestampBuckets instanceof Map) {
    return { isBucketed: true, buckets: cluster.timestampBuckets.entries() };
  }
  if (cluster.timestampBuckets && typeof cluster.timestampBuckets === 'object' && !Array.isArray(cluster.timestampBuckets)) {
    return {
      isBucketed: true,
      buckets: Object.entries(cluster.timestampBuckets).map(([k, v]) => [Number(k), v]),
    };
  }
  return { isBucketed: false, timestamps: cluster.eventTimestamps || [] };
}

function inferSpanFromClusters(clusters, minPositiveDeltaMsOption = null) {
  let minTs = Infinity;
  let maxTs = -Infinity;
  let minPositiveDeltaMs = minPositiveDeltaMsOption;
  let prevTs = null;

  for (const c of clusters) {
    if (Number.isFinite(c.firstSeenMs)) minTs = Math.min(minTs, c.firstSeenMs);
    if (Number.isFinite(c.lastSeenMs)) maxTs = Math.max(maxTs, c.lastSeenMs);

    const tsInfo = getClusterTimestamps(c);
    if (tsInfo.isBucketed) {
      for (const [sec] of tsInfo.buckets) {
        const ms = sec * 1000;
        minTs = Math.min(minTs, ms);
        maxTs = Math.max(maxTs, ms);
      }
    } else {
      for (const t of tsInfo.timestamps) {
        if (!Number.isFinite(t)) continue;
        minTs = Math.min(minTs, t);
        maxTs = Math.max(maxTs, t);
        if (prevTs !== null) {
          const d = Math.abs(t - prevTs);
          if (d > 0 && (minPositiveDeltaMs === null || d < minPositiveDeltaMs)) minPositiveDeltaMs = d;
        }
        prevTs = t;
      }
    }
  }

  if (minTs === Infinity || maxTs === -Infinity) {
    return { hasTimestamps: false, durationMs: null };
  }
  const resolutionMs = minPositiveDeltaMs === null || minPositiveDeltaMs >= 1000 ? 1000 : 1;
  return { hasTimestamps: true, durationMs: Math.max(1, maxTs - minTs + resolutionMs) };
}

export function correlateIncident(clusters, options = {}) {
  let min = Infinity;
  let max = -Infinity;
  let validTsEvents = 0;
  let missingTsEvents = 0;

  for (const c of clusters) {
    const tsInfo = getClusterTimestamps(c);
    if (tsInfo.isBucketed) {
      for (const [sec, cnt] of tsInfo.buckets) {
        const ms = sec * 1000;
        min = Math.min(min, ms);
        max = Math.max(max, ms);
        validTsEvents += cnt;
      }
    } else {
      for (const t of tsInfo.timestamps) {
        if (Number.isFinite(t)) {
          min = Math.min(min, t);
          max = Math.max(max, t);
          validTsEvents++;
        }
      }
    }
    if (Number.isFinite(c.untimestampedCount)) {
      missingTsEvents += c.untimestampedCount;
    } else if (!tsInfo.isBucketed && (!c.eventTimestamps || c.eventTimestamps.length === 0) && (c.count ?? 0) > 0) {
      missingTsEvents += c.count;
    }
  }

  const timestampStats = options.timestampStats ?? {
    valid: validTsEvents,
    missing: missingTsEvents,
    ambiguous: 0,
    invalid: 0,
  };

  const untimestampedAnomalies = clusters
    .filter(c => {
      if (!isFailureCluster(c)) return false;
      const untimestamped = Number.isFinite(c.untimestampedCount)
        ? c.untimestampedCount
        : (min === Infinity ? (c.count ?? 1) : 0);
      return untimestamped > 0;
    })
    .map(c => ({
      templateId: c.templateId,
      template: c.template,
      level: c.level ?? 'ERROR',
      service: c.service ?? 'unknown',
      httpStatus: c.httpStatus ?? null,
      count: c.count ?? 1,
      untimestampedCount: Number.isFinite(c.untimestampedCount) ? c.untimestampedCount : (c.count ?? 1),
      samples: c.rawSamples || (c.sample ? [{ lineNumber: null, raw: c.sample }] : []),
    }))
    .sort((a, b) =>
      (SEVERITY_RANK[b.level] ?? 4) - (SEVERITY_RANK[a.level] ?? 4) ||
      b.count - a.count ||
      String(a.templateId).localeCompare(String(b.templateId))
    );

  if (min === Infinity) {
    return {
      triggerCandidates: [],
      blastRadius: [],
      untimestampedAnomalies,
      timeline: [],
      timelineStatus: 'unavailable_no_timestamps',
      timestampStats,
      clusters,
      bucketMs: options.bucketMs ?? 60000,
    };
  }

  const timelineStatus = (timestampStats.missing + timestampStats.invalid) > 0 ? 'partial' : 'complete';
  const bucketMs = options.bucketMs ?? Math.max(1000, Math.ceil((max - min + 1) / 60 / 1000) * 1000);
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) throw new RangeError('bucketMs must be positive');

  const origin = Math.floor(min / bucketMs) * bucketMs;
  const count = Math.floor((max - origin) / bucketMs) + 1;
  if (count > (options.maxBuckets ?? 10000)) throw new RangeError('too many buckets');

  const timeline = Array.from({ length: count }, (_, i) => ({ timestampMs: origin + i * bucketMs, count: 0 }));
  const spikes = [];
  const clusterBucketsMap = new Map();

  for (const cluster of clusters) {
    const buckets = new Array(count).fill(0);
    const tsInfo = getClusterTimestamps(cluster);
    if (tsInfo.isBucketed) {
      for (const [sec, cnt] of tsInfo.buckets) {
        const idx = Math.floor((sec * 1000 - origin) / bucketMs);
        if (idx >= 0 && idx < count) {
          buckets[idx] += cnt;
          timeline[idx].count += cnt;
        }
      }
    } else {
      for (const time of tsInfo.timestamps) {
        if (!Number.isFinite(time)) continue;
        const idx = Math.floor((time - origin) / bucketMs);
        if (idx >= 0 && idx < count) {
          buckets[idx]++;
          timeline[idx].count++;
        }
      }
    }
    clusterBucketsMap.set(cluster.templateId, buckets);

    let sum = buckets[0];
    let sumSquares = buckets[0] ** 2;
    let foundBurst = false;
    for (let i = 1; i < count; i++) {
      const mean = sum / i;
      const variance = Math.max(0, sumSquares / i - mean ** 2);
      const z = variance ? (buckets[i] - mean) / Math.sqrt(variance) : null;
      const ratio = mean ? buckets[i] / mean : null;
      if (
        buckets[i] >= (options.minSpikeCount ?? 2) &&
        ((z !== null && z >= (options.zThreshold ?? 2)) ||
          (mean === 0 && buckets[i] > 0) ||
          (ratio !== null && ratio >= (options.rateThreshold ?? 3)))
      ) {
        spikes.push({
          templateId: cluster.templateId,
          template: cluster.template,
          level: cluster.level ?? 'INFO',
          service: cluster.service ?? 'unknown',
          httpStatus: cluster.httpStatus ?? null,
          timestampMs: timeline[i].timestampMs,
          count: buckets[i],
          totalCount: cluster.count ?? buckets[i],
          baselineMean: mean,
          zScore: z,
          rateRatio: ratio,
          role: 'burst_spike',
          samples: cluster.rawSamples || (cluster.sample ? [{ lineNumber: null, raw: cluster.sample }] : []),
        });
        foundBurst = true;
        break;
      }
      sum += buckets[i];
      sumSquares += buckets[i] ** 2;
    }

    if (!foundBurst && isFailureCluster(cluster) && buckets[0] >= (options.minSpikeCount ?? 2)) {
      const laterMean = count > 1 ? buckets.slice(1).reduce((a, b) => a + b, 0) / (count - 1) : 0;
      if (buckets[0] > laterMean) {
        spikes.push({
          templateId: cluster.templateId,
          template: cluster.template,
          level: cluster.level ?? 'ERROR',
          service: cluster.service ?? 'unknown',
          httpStatus: cluster.httpStatus ?? null,
          timestampMs: timeline[0].timestampMs,
          count: buckets[0],
          totalCount: cluster.count ?? buckets[0],
          baselineMean: laterMean,
          zScore: null,
          rateRatio: laterMean ? buckets[0] / laterMean : null,
          role: 'opening_burst',
          samples: cluster.rawSamples || (cluster.sample ? [{ lineNumber: null, raw: cluster.sample }] : []),
        });
      }
    }
  }

  const failureSpikes = spikes.filter(s => isFailureCluster(s));
  const causalWindowMs = options.causalWindowMs ?? 5 * 60 * 1000;
  const rareMaxCount = options.rareMaxCount ?? 3;
  const rareCandidates = [];

  if (failureSpikes.length > 0) {
    const spikeIds = new Set(spikes.map(s => s.templateId));
    for (const cluster of clusters) {
      if (!isFailureCluster(cluster) || spikeIds.has(cluster.templateId)) continue;
      const buckets = clusterBucketsMap.get(cluster.templateId);
      const total = cluster.count ?? buckets.reduce((a, b) => a + b, 0);
      if (total < 1) continue;
      const activeBuckets = buckets.filter(b => b > 0).length;
      if (!(activeBuckets / count <= 0.5 || total <= rareMaxCount)) continue;
      const firstBucketIdx = buckets.findIndex(b => b > 0);
      if (firstBucketIdx === -1) continue;
      const candidateTs = Number.isFinite(cluster.firstSeenMs) ? cluster.firstSeenMs : timeline[firstBucketIdx].timestampMs;
      const downstreamCount = failureSpikes.filter(
        s => s.templateId !== cluster.templateId && s.timestampMs >= candidateTs && s.timestampMs - candidateTs <= causalWindowMs
      ).length;
      const strictlyPrecedes = failureSpikes.some(s => s.timestampMs > candidateTs);
      if (downstreamCount > 0 && (strictlyPrecedes || buckets[0] > 0)) {
        rareCandidates.push({
          templateId: cluster.templateId,
          template: cluster.template,
          level: cluster.level ?? 'ERROR',
          service: cluster.service ?? 'unknown',
          httpStatus: cluster.httpStatus ?? null,
          timestampMs: timeline[firstBucketIdx].timestampMs,
          firstSeenMs: candidateTs,
          count: buckets[firstBucketIdx],
          totalCount: total,
          baselineMean: 0,
          zScore: null,
          rateRatio: null,
          role: 'initiating_failure',
          downstreamCount,
          samples: cluster.rawSamples || (cluster.sample ? [{ lineNumber: null, raw: cluster.sample }] : []),
        });
      }
    }
  }

  const allFailureCandidates = [
    ...rareCandidates,
    ...failureSpikes.map(s => ({
      ...s,
      firstSeenMs: s.timestampMs,
      downstreamCount: failureSpikes.filter(
        d => d.templateId !== s.templateId && d.timestampMs >= s.timestampMs && d.timestampMs - s.timestampMs <= causalWindowMs
      ).length,
    })),
  ];

  allFailureCandidates.sort((a, b) =>
    (a.firstSeenMs ?? a.timestampMs) - (b.firstSeenMs ?? b.timestampMs) ||
    (SEVERITY_RANK[b.level] ?? 4) - (SEVERITY_RANK[a.level] ?? 4) ||
    (b.downstreamCount ?? 0) - (a.downstreamCount ?? 0) ||
    String(a.templateId).localeCompare(String(b.templateId))
  );

  const maxTriggerCandidates = options.maxTriggerCandidates ?? 5;
  const triggerCandidates = allFailureCandidates.slice(0, maxTriggerCandidates);
  const primaryTrigger = triggerCandidates[0] ?? null;

  spikes.sort((a, b) => a.timestampMs - b.timestampMs || String(a.templateId).localeCompare(String(b.templateId)));
  const blastRadius = primaryTrigger
    ? spikes.filter(s => s.templateId !== primaryTrigger.templateId && s.timestampMs >= primaryTrigger.timestampMs)
    : [];

  return {
    triggerCandidates,
    blastRadius,
    untimestampedAnomalies,
    timeline,
    timelineStatus,
    timestampStats,
    clusters,
    bucketMs,
  };
}

export function diffIncidents(baselineClusters, incidentClusters, options = {}) {
  let baselineDurationMs = options.baselineDurationMs ?? null;
  let incidentDurationMs = options.incidentDurationMs ?? null;
  let durationSource = 'explicit';

  if (baselineDurationMs === null || incidentDurationMs === null) {
    const bSpan = inferSpanFromClusters(baselineClusters, options.baselineMinPositiveDeltaMs ?? null);
    const iSpan = inferSpanFromClusters(incidentClusters, options.incidentMinPositiveDeltaMs ?? null);
    if (baselineDurationMs === null) baselineDurationMs = bSpan.durationMs;
    if (incidentDurationMs === null) incidentDurationMs = iSpan.durationMs;
    if (baselineDurationMs !== null && incidentDurationMs !== null) {
      durationSource = 'inferred_span';
    } else {
      durationSource = 'missing_timestamps';
    }
  }

  if (baselineDurationMs !== null && !(baselineDurationMs > 0)) {
    throw new RangeError('baselineDurationMs must be positive');
  }
  if (incidentDurationMs !== null && !(incidentDurationMs > 0)) {
    throw new RangeError('incidentDurationMs must be positive');
  }

  const rateComparable = baselineDurationMs !== null && incidentDurationMs !== null;

  function aggregateByComposite(clusters) {
    const map = new Map();
    const byServiceTemplate = new Map();
    for (const c of clusters) {
      const service = c.service ?? 'unknown';
      const level = c.level ?? 'INFO';
      const httpStatus = c.httpStatus ?? null;
      const statusClass = getHttpStatusClass(httpStatus);
      const key = `${service}::${level}::${statusClass}::${c.template}`;
      const tsInfo = getClusterTimestamps(c);
      let hasFiniteTs = false;
      for (const _ of tsInfo.isBucketed ? tsInfo.buckets : tsInfo.timestamps) { hasFiniteTs = true; break; }
      const untimestamped = Number.isFinite(c.untimestampedCount)
        ? c.untimestampedCount
        : (!hasFiniteTs ? (c.count ?? 0) : 0);
      const existing = map.get(key);
      if (existing) {
        existing.count += c.count ?? 0;
        existing.untimestampedCount += untimestamped;
      } else {
        map.set(key, {
          template: c.template,
          service,
          level,
          httpStatus,
          statusClass,
          count: c.count ?? 0,
          untimestampedCount: untimestamped,
          samples: c.rawSamples || (c.sample ? [{ lineNumber: null, raw: c.sample }] : []),
        });
      }
      const stKey = `${service}::${c.template}`;
      const stList = byServiceTemplate.get(stKey) || [];
      stList.push(map.get(key));
      byServiceTemplate.set(stKey, stList);
    }
    return { map, byServiceTemplate };
  }

  const baseAgg = aggregateByComposite(baselineClusters);
  const incAgg = aggregateByComposite(incidentClusters);
  const rateThreshold = options.rateThreshold ?? 2;

  const newTemplates = [];
  const spikingTemplates = [];
  const escalations = [];
  const untimestampedRegressions = [];

  for (const [key, inc] of incAgg.map) {
    const old = baseAgg.map.get(key);
    if (!old || !old.count) {
      const sameTemplateBase = baseAgg.byServiceTemplate.get(`${inc.service}::${inc.template}`);
      if (sameTemplateBase && sameTemplateBase.length > 0) {
        const prev = sameTemplateBase[0];
        const prevRank = SEVERITY_RANK[prev.level] ?? 2;
        const incRank = SEVERITY_RANK[inc.level] ?? 2;
        if (incRank > prevRank || (inc.httpStatus != null && prev.httpStatus != null && inc.httpStatus >= 400 && prev.httpStatus < 400)) {
          escalations.push({
            template: inc.template,
            service: inc.service,
            baselineLevel: prev.level,
            incidentLevel: inc.level,
            baselineHttpStatus: prev.httpStatus,
            incidentHttpStatus: inc.httpStatus,
            baselineCount: prev.count,
            incidentCount: inc.count,
            samples: inc.samples,
          });
          continue;
        }
      }
      newTemplates.push({
        template: inc.template,
        service: inc.service,
        level: inc.level,
        httpStatus: inc.httpStatus,
        count: inc.count,
        rateRatio: null,
        samples: inc.samples,
      });
      continue;
    }

    if (rateComparable) {
      const baselineRatePerSec = (old.count / baselineDurationMs) * 1000;
      const incidentRatePerSec = (inc.count / incidentDurationMs) * 1000;
      const rateRatio = incidentRatePerSec / baselineRatePerSec;
      if (rateRatio >= rateThreshold) {
        spikingTemplates.push({
          template: inc.template,
          service: inc.service,
          level: inc.level,
          httpStatus: inc.httpStatus,
          baselineCount: old.count,
          incidentCount: inc.count,
          baselineRatePerSec,
          incidentRatePerSec,
          rateRatio,
          samples: inc.samples,
        });
      }
    } else if (isFailureCluster(inc) && inc.untimestampedCount > old.untimestampedCount) {
      untimestampedRegressions.push({
        template: inc.template,
        service: inc.service,
        level: inc.level,
        httpStatus: inc.httpStatus,
        baselineCount: old.untimestampedCount,
        count: inc.untimestampedCount,
        samples: inc.samples,
      });
    }
  }

  return {
    newTemplates,
    spikingTemplates,
    escalations,
    untimestampedRegressions,
    baselineDurationMs,
    incidentDurationMs,
    durationSource,
    rateComparable,
    baselineStats: options.baselineStats ?? null,
    incidentStats: options.incidentStats ?? null,
  };
}
