# TraceLens

**Local-first Incident Log Clustering & Root-Cause Timeline Engine** — zero-dependency isomorphic core running in your **CLI**, **GitHub Actions**, and **browser**.

## Why TraceLens?
- **Multi-format + Multi-line:** Auto-detects NDJSON, Nginx/Combined, Syslog, and multi-line stack traces.
- **Trigger Candidate vs Blast Radius:** Ranks the earliest spiking error template separately from downstream cascading failures.
- **Baseline Diff (`tracelens diff`):** Compares normal baseline logs against incident logs to surface newly introduced error signatures.
- **Redaction-First:** Masks Bearer tokens, JWTs, API keys, and emails (`--redact`) before exporting Markdown postmortems.

## Quick Start (Once Stage 3 Build Completes)
```bash
npm test
node bin/tracelens.js analyze test/fixtures/db-cascade.log --redact --out md
node bin/tracelens.js serve
```

See [AGENTS.md](./AGENTS.md), [docs/REQUIREMENTS.md](./docs/REQUIREMENTS.md), [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md), and [docs/CODEX_EVIDENCE_PACK.md](./docs/CODEX_EVIDENCE_PACK.md).
