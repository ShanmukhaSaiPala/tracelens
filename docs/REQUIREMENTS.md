# TraceLens — Requirements & Problem Analysis (Stage 1: Understand)

## 1. Problem Statement
During production outages or CI failures, engineers inspect heterogeneous log dumps (NDJSON microservices, Nginx/Envoy access & error logs, syslog, and multi-line stack traces). Manual `grep` workflows fail because:
- 10,000+ repetitive symptom lines drown out the 1–2 root-cause errors.
- Multi-line stack traces (Node, Python, Java) break line-by-line grepping.
- Sharing raw incident snippets in Slack or GitHub issues risks leaking Bearer tokens, API keys, or user emails.

## 2. Competitive Gaps Addressed
- Unlike **`lnav`**, TraceLens provides a zero-install browser UI, Drain-style error template clustering, baseline-vs-incident diffing, and secret redaction.
- Unlike **`Drain3`** / **`LogMine`**, TraceLens ships an isomorphic browser+CLI engine with multi-line stack grouping, time-bucket **Trigger Candidate vs Blast Radius** ranking, and Markdown postmortem export.

## 3. Functional Requirements
1. **Multi-format Log Parsing (`parser.mjs`):** Auto-detect NDJSON, Nginx/Combined access+error, Syslog, and generic timestamped logs; accumulate indented/stack-trace continuation lines into parent events.
2. **Template Clustering (`clusterer.mjs`):** Normalize dynamic tokens (`<IP>`, `<UUID>`, `<HEX>`, `<NUM>`, `<PATH>`, `<TS>`) and group matching events with count, first-seen, last-seen, severity, and sample payload.
3. **Causal Correlation & Diff (`correlator.mjs`):** Bin events into adaptive time buckets, detect z-score/rate spikes, rank earliest spiking **Trigger Candidate(s)** vs downstream **Blast Radius**, and compare `baseline.log` vs `incident.log`.
4. **Secret & PII Redaction (`redactor.mjs`):** Mask Bearer tokens, JWTs, API keys, emails, and optional private IPs cleanly.
5. **CLI (`bin/tracelens.js`) & Browser Workbench (`web/`):** Support `analyze`, `diff`, and `serve` commands plus a client-side Web Worker UI with 3 built-in synthetic incident packs.

## 4. Non-Functional Requirements
- Zero runtime npm dependencies in `src/core/`.
- Process 100,000 log lines in < 1.5s with bounded memory.
- Linear-time regexes only (ReDoS-safe) and strict per-line length caps.

## Acceptance boundaries
- Parse malformed or unrecognized lines as generic events without silently losing them; explicitly report missing or ambiguous timestamps. Group stack continuations with their parent, including across input chunks.
- Keep ingestion incremental and cap line, event, cluster, and sample sizes; report truncation. The 100,000-line target is a benchmark goal, not a measured result.
- Compare event rates over explicit, comparable baseline and incident windows. A new template has no finite baseline multiplier; represent that case explicitly. Ties must resolve deterministically.
- Trigger and blast-radius labels describe temporal correlation, not proof of causation. Preserve timestamps, bucket settings, and scoring evidence in reports.
- Apply redaction before retaining or exporting samples when enabled, including stack traces and metadata; never promise complete secret detection. Browser processing stays local unless the user explicitly exports results.
- CLI and browser must use the same core and produce equivalent normalized analysis for the same input and options. Tests use synthetic fixtures only.
