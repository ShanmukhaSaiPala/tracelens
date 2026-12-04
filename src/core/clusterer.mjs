const NGINX_TS_RE = /\[\d{2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2}\s+[+-]\d{4}\]/g;
const SEVERITY_RANK = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 };

function normalizeToken(token) {
  if (/^\d{4}-\d\d-\d\d[Tt]\S+$/.test(token)) return '<TS>';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return '<UUID>';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(token)) return '<IP>';
  if (/^(?:0x)?[0-9a-f]{8,}$/i.test(token) && /[a-f]/i.test(token)) return '<HEX>';
  if (/^-?\d+(?:\.\d+)?$/.test(token)) return '<NUM>';
  if (/^(?:\/|[A-Za-z]:\\)/.test(token)) return '<PATH>';
  return token;
}

export function tokenizeAndNormalize(message) {
  const cleaned = String(message ?? '').slice(0, 16384).replace(NGINX_TS_RE, '<TS>').trim();
  if (!cleaned) return { template: '', tokens: [''] };
  const rawTokens = cleaned.split(/\s+/);
  const tokens = new Array(rawTokens.length);
  for (let i = 0; i < rawTokens.length; i++) {
    tokens[i] = normalizeToken(rawTokens[i]);
  }
  return { template: tokens.join(' '), tokens };
}

export function normalizeMessage(message) {
  return tokenizeAndNormalize(message).template;
}

function getOrCreatePartition(partitions, key) {
  let part = partitions.get(key);
  if (!part) {
    part = new Map();
    partitions.set(key, part);
  }
  return part;
}

function getOrCreateLengthBucket(part, len) {
  let bucket = part.get(len);
  if (!bucket) {
    const posIndex = new Array(len);
    const wildcardAtPos = new Array(len);
    for (let p = 0; p < len; p++) {
      posIndex[p] = new Map();
      wildcardAtPos[p] = new Set();
    }
    bucket = { exactMap: new Map(), posIndex, wildcardAtPos };
    part.set(len, bucket);
  }
  return bucket;
}

function indexNewCluster(bucket, cluster, template) {
  bucket.exactMap.set(template, cluster);
  const { tokens, length } = { tokens: cluster.tokens, length: cluster.tokens.length };
  for (let p = 0; p < length; p++) {
    const tok = tokens[p];
    if (tok === '<*>') {
      bucket.wildcardAtPos[p].add(cluster);
    } else {
      let set = bucket.posIndex[p].get(tok);
      if (!set) {
        set = new Set();
        bucket.posIndex[p].set(tok, set);
      }
      set.add(cluster);
    }
  }
}

export function createClusterer(options = {}) {
  const maxClusters = options.maxClusters ?? 10000;
  const threshold = options.similarityThreshold ?? 0.5;
  const maxSampleLength = options.maxSampleLength ?? 4096;
  const maxSamplesPerCluster = options.maxSamplesPerCluster ?? 3;
  const partitionByMetadata = options.partitionByMetadata ?? true;

  const groups = [];
  const partitions = new Map();
  const timestampStats = { valid: 0, missing: 0, ambiguous: 0, invalid: 0 };

  let droppedClusters = 0;
  let totalEvents = 0;
  let nextSeq = 0;
  let lastValidTs = null;
  let minPositiveDeltaMs = null;

  function recordSample(cluster, event) {
    const entry = {
      lineNumber: event.lineNumber ?? null,
      raw: String(event.raw ?? event.message ?? '').slice(0, maxSampleLength),
      timestampMs: Number.isFinite(event.timestampMs) ? event.timestampMs : null,
      level: event.level ?? 'INFO',
      service: event.service ?? 'unknown',
      httpStatus: event.httpStatus ?? null,
    };
    const samples = cluster.rawSamples;
    if (samples.length < maxSamplesPerCluster) {
      samples.push(entry);
    } else {
      samples[samples.length - 1] = entry;
    }
  }

  function add(event) {
    totalEvents++;
    const tsStatus = event.timestampStatus ?? (Number.isFinite(event.timestampMs) ? 'valid' : 'missing');
    if (tsStatus in timestampStats) timestampStats[tsStatus]++;
    else timestampStats.missing++;

    if (Number.isFinite(event.timestampMs)) {
      if (lastValidTs !== null) {
        const delta = Math.abs(event.timestampMs - lastValidTs);
        if (delta > 0 && (minPositiveDeltaMs === null || delta < minPositiveDeltaMs)) {
          minPositiveDeltaMs = delta;
        }
      }
      lastValidTs = event.timestampMs;
    }

    const level = event.level ?? 'INFO';
    const service = event.service ?? 'unknown';
    const httpStatus = event.httpStatus ?? null;
    const statusKey = httpStatus !== null ? String(httpStatus) : 'none';
    const partKey = partitionByMetadata ? `${service}::${level}::${statusKey}` : 'all';

    const { template, tokens } = tokenizeAndNormalize(event.message);
    const len = tokens.length;
    const part = getOrCreatePartition(partitions, partKey);
    const bucket = getOrCreateLengthBucket(part, len);

    let cluster = bucket.exactMap.get(template) ?? null;

    if (!cluster) {
      const minMatches = Math.ceil(len * threshold);
      const maxDiff = len - minMatches;
      const inspectCount = Math.min(len, maxDiff + 1);

      let candidates = null;
      if (inspectCount > 0) {
        const order = new Array(len);
        const sizes = new Array(len);
        for (let p = 0; p < len; p++) {
          order[p] = p;
          const exactSet = bucket.posIndex[p].get(tokens[p]);
          sizes[p] = (exactSet ? exactSet.size : 0) + bucket.wildcardAtPos[p].size;
        }
        order.sort((a, b) => sizes[a] - sizes[b]);

        for (let k = 0; k < inspectCount; k++) {
          const p = order[k];
          const exactSet = bucket.posIndex[p].get(tokens[p]);
          const wcSet = bucket.wildcardAtPos[p];
          if (exactSet && exactSet.size > 0) {
            if (!candidates) candidates = new Set();
            for (const c of exactSet) candidates.add(c);
          }
          if (wcSet.size > 0) {
            if (!candidates) candidates = new Set();
            for (const c of wcSet) candidates.add(c);
          }
        }
      }

      if (candidates && candidates.size > 0) {
        let bestScore = -1;
        for (const c of candidates) {
          let matches = 0;
          const cTokens = c.tokens;
          for (let p = 0; p < len; p++) {
            if (cTokens[p] === '<*>' || cTokens[p] === tokens[p]) matches++;
          }
          const score = matches / len;
          if (score >= threshold && (score > bestScore || (score === bestScore && c.seq < cluster.seq))) {
            cluster = c;
            bestScore = score;
          }
        }
      }

      if (cluster) {
        let changed = false;
        const cTokens = cluster.tokens;
        for (let p = 0; p < len; p++) {
          if (cTokens[p] !== '<*>' && cTokens[p] !== tokens[p]) {
            const oldTok = cTokens[p];
            const oldSet = bucket.posIndex[p].get(oldTok);
            if (oldSet) {
              oldSet.delete(cluster);
              if (oldSet.size === 0) bucket.posIndex[p].delete(oldTok);
            }
            cTokens[p] = '<*>';
            bucket.wildcardAtPos[p].add(cluster);
            changed = true;
          }
        }
        if (changed) {
          cluster.template = cTokens.join(' ');
          bucket.exactMap.set(cluster.template, cluster);
        }
        bucket.exactMap.set(template, cluster);
      }
    }

    if (!cluster) {
      if (groups.length >= maxClusters) {
        droppedClusters++;
        return;
      }
      const stackLines = event.stackLines || [];
      const stackSample = stackLines.length > 0 ? stackLines.slice(0, 20).map(normalizeMessage) : [];
      cluster = {
        seq: ++nextSeq,
        templateId: `cluster-${groups.length + 1}`,
        template,
        tokens,
        level,
        service,
        httpStatus,
        count: 0,
        untimestampedCount: 0,
        firstSeenMs: null,
        lastSeenMs: null,
        sample: String(event.message ?? '').slice(0, maxSampleLength),
        stackSample,
        rawSamples: [],
        timestampBuckets: new Map(),
      };
      indexNewCluster(bucket, cluster, template);
      groups.push(cluster);
    }

    cluster.count++;
    if ((SEVERITY_RANK[level] ?? 2) > (SEVERITY_RANK[cluster.level] ?? 2)) {
      cluster.level = level;
    }
    recordSample(cluster, event);

    if (Number.isFinite(event.timestampMs)) {
      const sec = Math.floor(event.timestampMs / 1000);
      cluster.timestampBuckets.set(sec, (cluster.timestampBuckets.get(sec) ?? 0) + 1);
      cluster.firstSeenMs = cluster.firstSeenMs === null ? event.timestampMs : Math.min(cluster.firstSeenMs, event.timestampMs);
      cluster.lastSeenMs = cluster.lastSeenMs === null ? event.timestampMs : Math.max(cluster.lastSeenMs, event.timestampMs);
    } else {
      cluster.untimestampedCount++;
    }
  }

  function finish() {
    for (const group of groups) {
      delete group.tokens;
      delete group.seq;
      if (group.timestampBuckets instanceof Map) {
        const sorted = [...group.timestampBuckets.entries()].sort((a, b) => a[0] - b[0]);
        group.timestampBuckets = Object.fromEntries(sorted);
      }
    }
    return {
      clusters: groups,
      droppedClusters,
      totalEvents,
      timestampStats,
      minPositiveDeltaMs,
    };
  }

  return { add, finish };
}

export function clusterEvents(events, options = {}) {
  const clusterer = createClusterer(options);
  for (const event of events) clusterer.add(event);
  return clusterer.finish();
}
