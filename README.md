# TraceLens

**Local-first Incident Log Clustering & Root-Cause Timeline Engine** — zero-dependency isomorphic core running in your **CLI**, **GitHub Actions**, and **browser** (`https://shanmukhasaipala.github.io/tracelens/`).

TraceLens parses heterogeneous logs (NDJSON, Nginx/Combined, Syslog, and multi-line stack traces), groups similar messages with a fixed-depth Drain prefix tree, and highlights an early error spike alongside later spikes. These are temporal candidates, **not evidence of causation**.

---

## Architecture

```mermaid
flowchart LR
    A["Raw Logs (NDJSON / Nginx / Syslog / Stack Traces)"] --> B["parser.mjs (Bounded Streaming + Multi-line)"]
    B --> C["redactor.mjs (Best-Effort Secret/PII Masking)"]
    C --> D["clusterer.mjs (Fixed-Depth Drain Prefix Tree)"]
    D --> E["correlator.mjs (Time-Bucket Spikes + Diff)"]
    E --> F["CLI: analyze / diff / serve (bin/tracelens.js)"]
    E --> G["Browser Web Worker (web/worker.js + web/app.js)"]
    E --> H["GitHub Action & Postmortem (exporter.mjs)"]
```

- **Isomorphic Core (`src/core/`):** Pure ES Modules (`parser.mjs`, `redactor.mjs`, `clusterer.mjs`, `correlator.mjs`, `exporter.mjs`) with **zero external npm dependencies** and **zero Node-only built-ins**, so the CLI and browser workbench execute identical logic.
- **Browser Workbench (`web/`):** Runs `src/core/` inside a Web Worker (`web/worker.js`); logs stay local to your browser and never leave your machine.
- **CLI & Action (`bin/tracelens.js`, `action.yml`):** Supports `analyze`, `diff`, and `serve` locally or as a composite GitHub Action writing redacted Markdown summaries to `$GITHUB_STEP_SUMMARY`.

---

## Run Locally

Use Node.js 24 or later:

```sh
npm test
node bin/tracelens.js analyze test/fixtures/db-cascade.log --redact --out md
node bin/tracelens.js analyze test/fixtures/db-cascade.log --out json --fail-on-spike
node bin/tracelens.js diff test/fixtures/baseline.log test/fixtures/db-cascade.log
node bin/tracelens.js serve --port 4173
```

Open `http://127.0.0.1:4173/` for the local workbench. `analyze` accepts a file, `-`, or stdin; output choices are `md`, `json`, and `text` (currently Markdown). Exit status is `0` for success, `1` when `--fail-on-spike` detects a reported spike, and `2` for input or argument errors.

`--redact` is **best effort**, not a guarantee that secrets or personal data are removed. Review reports before sharing. The CLI retains parsed input in memory before redaction; do not treat it as a security boundary. Syslog timestamps without a year or timezone are marked ambiguous. Baseline diff defaults to comparing counts over equal assumed durations.

---

## GitHub Action and Live Workbench

- **Live Browser Workbench:** https://shanmukhasaipala.github.io/tracelens/
- **GitHub Action Usage:**

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24
- uses: ShanmukhaSaiPala/tracelens@v1
  with:
    log-file: path/to/ci.log
```

The action appends a best-effort redacted report to the job summary. The workflow in `.github/workflows/ci.yml` runs `npm test` and `npm run bench` on every push/PR and deploys `web/` + `src/core/` to GitHub Pages on `main`.

---

## Comparison and Benchmark

TraceLens combines a local browser workbench, CLI, template grouping, and spike summaries. Tools such as `lnav`, `Drain3`, `LogMine`, and `Log Voyager` have different scopes; this project does not claim feature parity or independently verified superiority.

`npm run bench` generates 100,000 synthetic generic and NDJSON lines, then parses, clusters, and correlates them. The test asserts under 1.5 seconds and less than 512 MiB RSS increase. One local run took 219 ms with an RSS increase of 122,208,256 bytes; results vary by hardware and workload, and this fixture does not model high-cardinality production logs.

---

## Build with Codex Lifecycle Docs

- [AGENTS.md](AGENTS.md) — Module map, zero-dependency rules, and engineering constraints
- [LICENSE](LICENSE) — MIT License
- [Requirements (Stage 1: Understand)](docs/REQUIREMENTS.md)
- [Architecture (Stage 2: Plan)](docs/ARCHITECTURE.md)
- [Codex Evidence Pack (Stages 1–8)](docs/CODEX_EVIDENCE_PACK.md)
