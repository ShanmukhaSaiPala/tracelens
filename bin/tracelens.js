#!/usr/bin/env node
/**
 * TraceLens CLI entrypoint (analyze | diff | serve).
 */
import { parseLogs } from '../src/core/parser.mjs';
import { clusterEvents } from '../src/core/clusterer.mjs';
import { correlateIncident } from '../src/core/correlator.mjs';
import { exportMarkdown } from '../src/core/exporter.mjs';

const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log('Usage: tracelens <analyze|diff|serve> [options]');
  process.exit(0);
}

if (cmd === 'analyze') {
  const events = parseLogs('');
  const clusters = clusterEvents(events);
  const report = correlateIncident(clusters);
  console.log(exportMarkdown(report));
} else {
  console.error(`Command "${cmd}" skeleton pending Stage 3 implementation.`);
  process.exit(1);
}
