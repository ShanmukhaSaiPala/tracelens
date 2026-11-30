# TraceLens — Agent & Contributor Contract (`AGENTS.md`)

## Overview
**TraceLens** is a zero-dependency-core, local-first **Incident Log Clustering & Root-Cause Timeline Engine** (CLI + GitHub Action + client-side Web Workbench).

## Architecture & Module Map
- `src/core/` — **Isomorphic Node.js 24 ESM core** (MUST run identically in Node.js CLI and browser Web Workers; **zero external npm dependencies** and **zero Node-only built-ins** like `fs`/`path` inside `src/core/`):
  - `parser.mjs` — Streaming/chunked line & multi-line stack-trace parser (NDJSON, Nginx/Combined, Syslog, generic timestamped logs).
  - `clusterer.mjs` — Deterministic Drain-style log template miner & stack-frame normalizer.
  - `correlator.mjs` — Adaptive time-bucket spike detector, **Trigger Candidate vs Blast Radius** ranker, and baseline-vs-incident diffing.
  - `redactor.mjs` — Deterministic secret/PII redactor (Bearer tokens, API keys, JWTs, emails, optional private IPs).
  - `exporter.mjs` — Markdown postmortem, JSON report, and diff summary formatters.
- `bin/tracelens.js` — Node.js CLI (`analyze`, `diff`, `serve`) handling file I/O, stdin, and local static server.
- `web/` — Client-side static workbench (`index.html`, `app.js`, `styles.css`, `worker.js`) deployable to GitHub Pages.
- `test/` — `node --test` unit & CLI integration tests + `benchmark.js`.
- `docs/` — `REQUIREMENTS.md`, `ARCHITECTURE.md`, and `CODEX_EVIDENCE_PACK.md`.

## Commands
- `npm test` — Runs `node --test test/*.test.js`.
- `npm run bench` — Runs the 100,000-line throughput & memory benchmark.
- `node bin/tracelens.js serve` — Starts the local Web Workbench.

## Engineering & Compliance Rules
1. **Zero-Dependency Core:** Do not add runtime npm dependencies to `package.json`. Keep `src/core/` pure browser+Node ESM.
2. **ReDoS & Memory Safety:** All regexes in `parser.mjs`, `clusterer.mjs`, and `redactor.mjs` must be linear-time (no catastrophic backtracking). Enforce per-line length caps.
3. **Test Isolation:** All tests must use synthetic fixtures in `test/fixtures/` or inline strings. Never commit real logs, secrets, tokens, or PII.
4. **Evidence Discipline:** Update `docs/CODEX_EVIDENCE_PACK.md` at each lifecycle stage (`Understand -> Plan -> Build -> Test -> Review -> Document -> Ship -> Automate`) with the Codex capability, model, and reasoning effort used.
