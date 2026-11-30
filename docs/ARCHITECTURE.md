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

## Contracts and boundaries

The proposed interfaces are design targets, not implemented APIs. Adapters decode input chunks and pass text to the core; core modules use standard JavaScript only, with no Node built-ins or external dependencies. The parser retains partial lines and stack continuations across chunks, and emits normalized events with an explicit missing-timestamp state. Configurable caps bound lines, accumulated events, cluster counts, and retained samples; truncation must be visible to callers.

The clusterer masks variable tokens and uses deterministic Drain-style routing and template matching. Cluster identifiers and tie-breaking must be stable for identical input and options. The correlator buckets timestamped events over explicit windows, compares incident rates with a baseline, and returns ranked candidates with counts, scores and bucket timestamps. Missing baseline and zero variance need explicit handling. Temporal ordering is a heuristic, not a causal conclusion.

Redaction precedes clustering, sample retention and export when enabled; structured fields and stack lines are included. Masking is best effort and callers must not assume all secrets are detected. CLI `analyze` consumes a file or stdin; `diff` compares baseline and incident inputs; `serve` hosts the local workbench. JSON and Markdown outputs and errors must be deterministic, with diagnostics on stderr and machine output on stdout. Exact flags and exit codes remain to be specified during build.

The static web workbench passes local input and options to a Web Worker, which invokes the same core pipeline and returns progress, results, and errors. It must not upload logs implicitly. GitHub Action adapters likewise call the core and handle I/O outside it. Synthetic fixtures under `test/` exercise core parity and adapter contracts.
