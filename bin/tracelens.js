#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createParser } from '../src/core/parser.mjs';
import { redactText } from '../src/core/redactor.mjs';
import { clusterEvents } from '../src/core/clusterer.mjs';
import { correlateIncident, diffIncidents } from '../src/core/correlator.mjs';
import { exportMarkdown, exportJson, exportDiff } from '../src/core/exporter.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
async function readInput(path, redact) {
  const stream = path && path !== '-' ? createReadStream(path, { encoding: 'utf8' }) : process.stdin.setEncoding('utf8');
  const parser = createParser();
  for await (const chunk of stream) parser.write(chunk);
  const parsed = parser.finish();
  if (redact) for (const event of parsed.events) {
    event.message = redactText(event.message); event.raw = redactText(event.raw);
    event.service = redactText(event.service); event.stackLines = event.stackLines.map(line => redactText(line));
  }
  const result = clusterEvents(parsed.events);
  return { ...result, droppedEvents: parsed.dropped, truncations: parsed.truncations };
}
async function serve(port) {
  const allowed = [await realpath(resolve(root, 'web')), await realpath(resolve(root, 'src/core'))];
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
  createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const candidate = pathname.startsWith('/src/core/') ? resolve(root, '.' + pathname) : resolve(root, 'web', '.' + (pathname === '/' ? '/index.html' : pathname));
      const target = await realpath(candidate);
      if (!allowed.some(base => target.startsWith(base + sep))) { res.writeHead(403).end(); return; }
      const info = await stat(target);
      if (!info.isFile() || info.size > 2 * 1024 * 1024 || !mime[extname(target)]) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': mime[extname(target)], 'Content-Length': info.size, 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') res.end(); else createReadStream(target).pipe(res);
    } catch { res.writeHead(404).end(); }
  }).listen(port, '127.0.0.1', () => console.error(`TraceLens listening on http://127.0.0.1:${port}`));
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help') { console.log('Usage: tracelens analyze [file|-] [--redact] [--out md|json|text] [--fail-on-spike] | diff <baseline> <incident> | serve [--port 4173]'); return; }
  if (command === 'serve') {
    if (args.length && (args.length !== 2 || args[0] !== '--port')) throw new Error('Usage: serve [--port 4173]');
    const port = args.length ? Number(args[1]) : 4173;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
    await serve(port); return;
  }
  if (command === 'diff') {
    if (args.length !== 2 || args.includes('-')) throw new Error('Usage: diff <baseline.log> <incident.log>');
    const baseline = await readInput(args[0], true), incident = await readInput(args[1], true);
    console.log(exportDiff(diffIncidents(baseline.clusters, incident.clusters))); return;
  }
  if (command !== 'analyze') throw new Error(`Unknown command: ${command}`);
  let path, format = 'md', redact = false, fail = false;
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
  const report = { ...correlateIncident(data.clusters), droppedClusters: data.droppedClusters, droppedEvents: data.droppedEvents, truncations: data.truncations };
  console.log(format === 'json' ? exportJson(report) : exportMarkdown(report));
  if (fail && (report.triggerCandidates.length || report.blastRadius.length)) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 2; });
