# TraceLens — Architecture Specification (Stage 2: Plan)

## 1. Isomorphic Core (`src/core/`)
All modules under `src/core/` use pure ES Modules (no `node:fs`, `node:path`, or third-party packages) so the exact same pipeline runs in:
- **Node.js 24 CLI** (`bin/tracelens.js`)
- **GitHub Action** (`action.yml`)
- **Browser Web Worker** (`web/worker.js` via `web/index.html`)

## 2. Data Flow
1. `parseLogs(text, options)` → yields normalized `LogEvent` records `{ id, timestampMs, level, service, format, message, stackLines, raw }`.
2. `redactText(str, options)` → masks Bearer tokens, JWTs, API keys, emails, and optional private IPs.
3. `clusterEvents(events, options)` → computes canonical template strings + `Cluster` objects `{ templateId, template, level, count, firstSeenMs, lastSeenMs, sample, stackSample, eventTimestamps }`.
4. `correlateIncident(clusters, options)` → builds time-series buckets, computes baseline mean/stddev per bucket, flags spiking clusters, and ranks **Trigger Candidate** (earliest anomalous error spike) vs **Blast Radius** (downstream cascading clusters).
5. `diffIncidents(baselineClusters, incidentClusters)` → identifies newly introduced templates and rate multipliers (`incidentRate / baselineRate`).
6. `exportMarkdown(report)` / `exportJson(report)` → produces shareable postmortems or machine-readable CI gate output.
