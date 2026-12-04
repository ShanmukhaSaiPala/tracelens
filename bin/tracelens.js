#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createParser, normalizeLevel } from '../src/core/parser.mjs';
import { redactText } from '../src/core/redactor.mjs';
import { createClusterer } from '../src/core/clusterer.mjs';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';
import { exportMarkdown, exportText, exportJson, exportDiff, exportDiffText } from '../src/core/exporter.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SEVERITY_RANK = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 };

function redactEvent(event) {
  event.message = redactText(event.message);
  event.raw = redactText(event.raw);
  event.service = redactText(event.service);
  if (event.stackLines && event.stackLines.length > 0) {
    event.stackLines = event.stackLines.map(line => redactText(line));
  }
}

async function readInput(path, redact, windowBounds = null) {
  const stream = path && path !== '-' ? createReadStream(path, { encoding: 'utf8' }) : process.stdin.setEncoding('utf8');
  const clusterer = createClusterer();
  const parser = createParser({
    filter: windowBounds
      ? event => !Number.isFinite(event.timestampMs) || (event.timestampMs >= windowBounds.startMs && event.timestampMs <= windowBounds.endMs)
      : null,
    onEvent(event) {
      if (redact) redactEvent(event);
      clusterer.add(event);
    },
  });
  for await (const chunk of stream) parser.write(chunk);
  const parsed = parser.finish();
  const clustered = clusterer.finish();
  return {
    clusters: clustered.clusters,
    droppedClusters: clustered.droppedClusters,
    totalParsedEvents: parsed.emitted,
    droppedEvents: parsed.dropped,
    truncations: parsed.truncations,
    timestampStats: clustered.timestampStats,
    minPositiveDeltaMs: clustered.minPositiveDeltaMs,
  };
}

function parseWindowFlag(spec) {
  const parts = String(spec ?? '').split('..');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Window must be <startISO..endISO>');
  }
  const startMs = Date.parse(parts[0]);
  const endMs = Date.parse(parts[1]);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error('Invalid window bounds: end must be after start');
  }
  return { startMs, endMs, durationMs: endMs - startMs };
}

function isStatsIncomplete(stats) {
  if (!stats) return false;
  return Boolean((stats.droppedEvents ?? 0) > 0 || (stats.droppedClusters ?? 0) > 0 || (stats.truncations ?? 0) > 0);
}

function meetsFailLevel(item, minRank) {
  const level = normalizeLevel(item?.incidentLevel ?? item?.level ?? 'INFO');
  const status = item?.incidentHttpStatus ?? item?.httpStatus ?? null;
  if (status != null && status >= 500 && minRank <= SEVERITY_RANK.ERROR) return true;
  if (status != null && status >= 400 && minRank <= SEVERITY_RANK.WARN) return true;
  return (SEVERITY_RANK[level] ?? 2) >= minRank;
}

async function serve(port) {
  const allowed = [await realpath(resolve(root, 'web')), await realpath(resolve(root, 'src/core'))];
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
  };
  createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const candidate = pathname.startsWith('/src/core/')
        ? resolve(root, '.' + pathname)
        : resolve(root, 'web', '.' + (pathname === '/' ? '/index.html' : pathname));
      const target = await realpath(candidate);
      if (!allowed.some(base => target.startsWith(base + sep))) { res.writeHead(403).end(); return; }
      const info = await stat(target);
      if (!info.isFile() || info.size > 2 * 1024 * 1024 || !mime[extname(target)]) { res.writeHead(404).end(); return; }
      res.writeHead(200, {
        'Content-Type': mime[extname(target)],
        'Content-Length': info.size,
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') res.end();
      else createReadStream(target).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  }).listen(port, '127.0.0.1', () => console.error(`TraceLens listening on http://127.0.0.1:${port}`));
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help') {
    console.log('Usage: tracelens analyze [file|-] [--redact] [--out md|json|text] [--fail-on-spike] | diff <baseline> <incident> [--out md|json|text] [--fail-on-spike] [--fail-on-level ERROR] [--redact|--no-redact] [--baseline-window start..end] [--incident-window start..end] | serve [--port 4173]');
    return;
  }

  if (command === 'serve') {
    if (args.length && (args.length !== 2 || args[0] !== '--port')) throw new Error('Usage: serve [--port 4173]');
    const port = args.length ? Number(args[1]) : 4173;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
    await serve(port);
    return;
  }

  if (command === 'diff') {
    const paths = [];
    let format = 'md';
    let redact = true;
    let fail = false;
    let failLevel = 'ERROR';
    let baselineWindow = null;
    let incidentWindow = null;
    let baselineDurationMs = null;
    let incidentDurationMs = null;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--redact') redact = true;
      else if (arg === '--no-redact') redact = false;
      else if (arg === '--fail-on-spike') fail = true;
      else if (arg === '--fail-on-level') failLevel = normalizeLevel(args[++i]);
      else if (arg === '--out') format = args[++i];
      else if (arg === '--baseline-window') { baselineWindow = parseWindowFlag(args[++i]); baselineDurationMs = baselineWindow.durationMs; }
      else if (arg === '--incident-window') { incidentWindow = parseWindowFlag(args[++i]); incidentDurationMs = incidentWindow.durationMs; }
      else if (arg === '--baseline-duration-ms') baselineDurationMs = Number(args[++i]);
      else if (arg === '--incident-duration-ms') incidentDurationMs = Number(args[++i]);
      else if (arg === '-' || !arg.startsWith('-')) paths.push(arg);
      else throw new Error(`Unknown argument: ${arg}`);
    }

    if (paths.length !== 2 || (paths[0] === '-' && paths[1] === '-')) {
      throw new Error('Usage: diff <baseline.log|-> <incident.log|-> [options]');
    }
    if (!['md', 'json', 'text'].includes(format)) throw new Error('Output must be md, json, or text');
    if (!(failLevel in SEVERITY_RANK)) throw new Error(`Invalid fail level: ${failLevel}`);

    const baseline = await readInput(paths[0], redact, baselineWindow);
    const incident = await readInput(paths[1], redact, incidentWindow);

    const baselineStats = {
      totalParsedEvents: baseline.totalParsedEvents,
      droppedEvents: baseline.droppedEvents,
      droppedClusters: baseline.droppedClusters,
      truncations: baseline.truncations,
      timestampStats: baseline.timestampStats,
    };
    const incidentStats = {
      totalParsedEvents: incident.totalParsedEvents,
      droppedEvents: incident.droppedEvents,
      droppedClusters: incident.droppedClusters,
      truncations: incident.truncations,
      timestampStats: incident.timestampStats,
    };

    const diffResult = diffIncidents(baseline.clusters, incident.clusters, {
      baselineDurationMs,
      incidentDurationMs,
      baselineMinPositiveDeltaMs: baseline.minPositiveDeltaMs,
      incidentMinPositiveDeltaMs: incident.minPositiveDeltaMs,
      baselineStats,
      incidentStats,
    });

    const incidentCorrelation = correlateIncident(incident.clusters, { timestampStats: incident.timestampStats });
    const baseUntimestampedCounts = new Map();
    for (const c of baseline.clusters) {
      const k = `${c.service ?? 'unknown'}::${c.level ?? 'INFO'}::${c.httpStatus ?? 'none'}::${c.template}`;
      baseUntimestampedCounts.set(k, (baseUntimestampedCounts.get(k) ?? 0) + (c.count ?? 0));
    }
    const regressedUntimestamped = incidentCorrelation.untimestampedAnomalies
      .map(u => {
        const prev = baseUntimestampedCounts.get(`${u.service ?? 'unknown'}::${u.level ?? 'INFO'}::${u.httpStatus ?? 'none'}::${u.template}`) ?? 0;
        return { ...u, baselineCount: prev };
      })
      .filter(u => u.count > u.baselineCount);
    const incomplete = isStatsIncomplete(baselineStats) || isStatsIncomplete(incidentStats);

    const fullDiff = {
      ...diffResult,
      incomplete,
      triggerCandidates: incidentCorrelation.triggerCandidates,
      blastRadius: incidentCorrelation.blastRadius,
      untimestampedAnomalies: incidentCorrelation.untimestampedAnomalies,
      untimestampedRegressions: !diffResult.rateComparable ? regressedUntimestamped : [],
    };

    if (format === 'json') console.log(exportJson(fullDiff));
    else if (format === 'text') console.log(exportDiffText(fullDiff));
    else console.log(exportDiff(fullDiff));

    if (fail) {
      const minRank = SEVERITY_RANK[failLevel];
      const hasRegression =
        fullDiff.newTemplates.some(t => meetsFailLevel(t, minRank)) ||
        fullDiff.spikingTemplates.some(t => meetsFailLevel(t, minRank)) ||
        fullDiff.escalations.some(t => meetsFailLevel(t, minRank)) ||
        (!fullDiff.rateComparable && regressedUntimestamped.some(t => meetsFailLevel(t, minRank)));
      if (hasRegression) process.exitCode = 1;
      else if (incomplete) process.exitCode = 3;
    }
    return;
  }

  if (command !== 'analyze') throw new Error(`Unknown command: ${command}`);

  let path;
  let format = 'md';
  let redact = false;
  let fail = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--redact') redact = true;
    else if (arg === '--fail-on-spike') fail = true;
    else if (arg === '--out') format = args[++i];
    else if (!path && (arg === '-' || !arg.startsWith('-'))) path = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!['md', 'json', 'text'].includes(format)) throw new Error('Output must be md, json, or text');

  const data = await readInput(path, redact);
  const incomplete = isStatsIncomplete(data);
  const report = {
    ...correlateIncident(data.clusters, { timestampStats: data.timestampStats }),
    totalParsedEvents: data.totalParsedEvents,
    droppedClusters: data.droppedClusters,
    droppedEvents: data.droppedEvents,
    truncations: data.truncations,
    incomplete,
  };

  if (format === 'json') console.log(exportJson(report));
  else if (format === 'text') console.log(exportText(report));
  else console.log(exportMarkdown(report));

  if (fail) {
    if (report.triggerCandidates.length || report.blastRadius.length || report.untimestampedAnomalies.length) {
      process.exitCode = 1;
    } else if (incomplete) {
      process.exitCode = 3;
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 2;
});
