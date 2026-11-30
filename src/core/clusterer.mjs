export function normalizeMessage(message) {
  return String(message ?? '').slice(0, 16384).trim().split(/\s+/).map(token => {
    if (/^\d{4}-\d\d-\d\d[Tt]\S+$/.test(token)) return '<TS>';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return '<UUID>';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(token)) return '<IP>';
    if (/^(?:0x)?[0-9a-f]{8,}$/i.test(token) && /[a-f]/i.test(token)) return '<HEX>';
    if (/^-?\d+(?:\.\d+)?$/.test(token)) return '<NUM>';
    if (/^(?:\/|[A-Za-z]:\\)/.test(token)) return '<PATH>';
    return token;
  }).join(' ');
}

export function clusterEvents(events, options = {}) {
  const groups = [];
  const tree = new Map();
  const maxClusters = options.maxClusters ?? 10000;
  const threshold = options.similarityThreshold ?? 0.5;
  const depth = options.depth ?? 4;
  let droppedClusters = 0;
  for (const event of events) {
    const template = normalizeMessage(event.message);
    const tokens = template.split(' ');
    // Token-count and fixed-depth prefix form a compact Drain-style tree.
    // Dynamic positions route through a wildcard branch; candidates are scored
    // within the length leaf so previously generalized prefixes remain usable.
    let node = tree.get(tokens.length);
    if (!node) { node = new Map(); tree.set(tokens.length, node); }
    const prefixLength = Math.min(depth, tokens.length);
    const candidates = [];
    function collect(branch, index, mismatches) {
      if (index === prefixLength) { candidates.push(...(branch.get(null) || [])); return; }
      for (const [key, child] of branch) {
        if (key === null) continue;
        const next = mismatches + (key !== '<*>' && key !== tokens[index] ? 1 : 0);
        if (next <= tokens.length * (1 - threshold) + 1e-9) collect(child, index + 1, next);
      }
    }
    function indexCluster(c) {
      let branch = node;
      for (const token of c.tokens.slice(0, prefixLength)) {
        if (!branch.has(token)) branch.set(token, new Map());
        branch = branch.get(token);
      }
      if (!branch.has(null)) branch.set(null, new Set());
      branch.get(null).add(c);
      c.leaf = branch.get(null);
    }
    collect(node, 0, 0);
    let cluster = null, best = -1;
    for (const c of candidates) {
      const matches = c.tokens.reduce((n, t, i) => n + (t === '<*>' || t === tokens[i] ? 1 : 0), 0);
      const score = matches / tokens.length;
      if (score >= threshold && score > best) { cluster = c; best = score; }
    }
    if (!cluster) {
      if (groups.length >= maxClusters) { droppedClusters++; continue; }
      cluster = { templateId: `cluster-${groups.length + 1}`, template, tokens: [...tokens], level: event.level, count: 0, firstSeenMs: null, lastSeenMs: null, sample: String(event.message ?? '').slice(0, options.maxSampleLength ?? 4096), stackSample: (event.stackLines || []).map(normalizeMessage).slice(0, 20), eventTimestamps: [] };
      indexCluster(cluster); groups.push(cluster);
    } else {
      cluster.leaf.delete(cluster);
      cluster.tokens = cluster.tokens.map((t, i) => t === tokens[i] ? t : '<*>');
      cluster.template = cluster.tokens.join(' ');
      indexCluster(cluster);
    }
    cluster.count++;
    if (Number.isFinite(event.timestampMs)) {
      cluster.eventTimestamps.push(event.timestampMs);
      cluster.firstSeenMs = cluster.firstSeenMs === null ? event.timestampMs : Math.min(cluster.firstSeenMs, event.timestampMs);
      cluster.lastSeenMs = cluster.lastSeenMs === null ? event.timestampMs : Math.max(cluster.lastSeenMs, event.timestampMs);
    }
  }
  for (const group of groups) { delete group.tokens; delete group.leaf; }
  return { clusters: groups, droppedClusters };
}
