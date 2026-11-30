# TraceLens

TraceLens helps inspect incident logs locally: it parses common formats, groups similar messages, and highlights an early error spike alongside later spikes. These are temporal candidates, **not evidence of causation**.

The shared core uses browser-compatible JavaScript without external dependencies. The CLI and browser workbench use the same core; the browser processes input locally.

## Run locally

Use Node.js 24 or later:

```sh
npm test
node bin/tracelens.js analyze test/fixtures/db-cascade.log --redact --out md
node bin/tracelens.js analyze test/fixtures/db-cascade.log --out json --fail-on-spike
node bin/tracelens.js diff test/fixtures/baseline.log test/fixtures/db-cascade.log
node bin/tracelens.js serve --port 4173
```

Open http://127.0.0.1:4173/ for the workbench. `analyze` accepts a file, `-`, or stdin; output choices are `md`, `json`, and `text` (currently Markdown). Exit status is 0 for success, 1 when `--fail-on-spike` detects a reported spike, and 2 for input or argument errors.

`--redact` is **best effort**, not a guarantee that secrets or personal data are removed. Review reports before sharing. The CLI retains parsed input in memory before redaction; do not treat it as a security boundary. Syslog timestamps without a year or timezone are marked ambiguous. Baseline diff defaults to comparing counts over equal assumed durations.

## GitHub Action and Pages

After a `v1` tag is published, an Actions workflow can use:

```yaml
- uses: actions/checkout@v6
- uses: actions/setup-node@v6
  with:
    node-version: 24
- uses: ShanmukhaSaiPala/tracelens@v1
  with:
    log-file: path/to/ci.log
```

The action appends a best-effort redacted report to the job summary. A `v1` tag has not been verified or published by this work. The workflow in `.github/workflows/ci.yml` prepares a Pages artifact after tests pass on `main`; configure Pages to use GitHub Actions. The expected URL is https://shanmukhasaipala.github.io/tracelens/ once configured and deployed; it has not been verified live. [GitHub Pages workflow documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## Comparison and benchmark

TraceLens combines a local browser workbench, CLI, template grouping and spike summaries. Tools such as `lnav`, `Drain3`, `LogMine`, and `Log Voyager` have different scopes; this project does not claim feature parity or independently verified superiority.

`npm run bench` generates 100,000 synthetic generic and NDJSON lines, then parses, clusters and correlates them. The test asserts under 1.5 seconds and less than 512 MiB RSS increase. One local run took 212 ms with an RSS increase of 121,831,424 bytes; results vary by hardware and workload, and this fixture does not model high-cardinality production logs.

See [requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), and the [Codex evidence pack](docs/CODEX_EVIDENCE_PACK.md).
