const $ = id => document.getElementById(id);
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const packs = {
  db: '2026-01-01T00:00:00Z ERROR db timeout 1\n2026-01-01T00:00:02Z ERROR db timeout 2\n2026-01-01T00:00:02Z ERROR db timeout 3\n2026-01-01T00:00:03Z ERROR api unavailable\n2026-01-01T00:00:03Z ERROR api unavailable',
  nginx: '192.0.2.10 - - [01/Jan/2026:00:00:01 +0000] "GET /health HTTP/1.1" 503 12\n192.0.2.11 - - [01/Jan/2026:00:00:02 +0000] "GET /health HTTP/1.1" 503 12',
  auth: '{"timestamp":"2026-01-01T00:00:00Z","service":"auth","level":"error","message":"JWKS fetch failed"}\n{"timestamp":"2026-01-01T00:00:01Z","service":"auth","level":"error","message":"JWT validation failed"}'
};
const MAX_INPUT_CHARS = 10 * 1024 * 1024;
function run(withBaseline = false) {
  const input = $('input').value;
  const baseline = withBaseline ? $('baseline').value : null;
  if (input.length > MAX_INPUT_CHARS || (baseline != null && baseline.length > MAX_INPUT_CHARS)) {
    $('status').textContent = 'Input exceeds the 10 MiB character limit.';
    return;
  }
  $('status').textContent = 'Analyzing locally…';
  worker.postMessage({ input, baseline, redact: $('redact').checked });
}
function renderSpikes(id, spikes) { $(id).textContent = spikes.length ? spikes.map(s => `${s.template} · ${new Date(s.timestampMs).toISOString()} · ${s.count} events`).join('\n') : 'None detected'; }
worker.onmessage = ({ data }) => {
  if (data.error) { $('status').textContent = data.error; return; }
  $('status').textContent = `Analysis complete. Dropped clusters: ${data.report.droppedClusters}`;
  $('report').textContent = data.markdown; $('diff-result').textContent = data.diff;
  renderSpikes('trigger', data.report.triggerCandidates); renderSpikes('blast', data.report.blastRadius);
  const body = $('clusters'); body.replaceChildren();
  for (const cluster of data.report.clusters) {
    const row = document.createElement('tr');
    for (const value of [cluster.template, cluster.count, cluster.level]) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
    const cell = document.createElement('td'), details = document.createElement('details'), summary = document.createElement('summary'), pre = document.createElement('pre');
    summary.textContent = 'Show sample'; pre.textContent = [cluster.sample, ...cluster.stackSample].join('\n'); details.append(summary, pre); cell.append(details); row.append(cell); body.append(row);
  }
  const chart = $('chart'); chart.replaceChildren();
  const points = data.report.timeline, max = Math.max(1, ...points.map(p => p.count));
  points.forEach((point, i) => { const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); const width = 800 / points.length; bar.setAttribute('x', i * width); bar.setAttribute('y', 150 - 140 * point.count / max); bar.setAttribute('width', Math.max(1, width - 1)); bar.setAttribute('height', 140 * point.count / max); bar.setAttribute('fill', '#38bdf8'); const title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); title.textContent = `${new Date(point.timestampMs).toISOString()}: ${point.count}`; bar.append(title); chart.append(bar); });
};
worker.onerror = () => { $('status').textContent = 'Could not start the analysis worker. Check that the site includes src/core.'; };
$('analyze').onclick = () => run(); $('diff').onclick = () => run(true);
document.querySelectorAll('[data-pack]').forEach(button => button.onclick = () => { $('input').value = packs[button.dataset.pack]; run(); });
async function loadFile(file) { if (!file) return; if (file.size > 10 * 1024 * 1024) { $('status').textContent = 'File exceeds the 10 MiB limit.'; return; } try { $('input').value = await file.text(); run(); } catch { $('status').textContent = 'Could not read the file.'; } }
$('file').onchange = event => loadFile(event.target.files[0]);
for (const type of ['dragover', 'drop']) $('drop').addEventListener(type, event => { event.preventDefault(); if (type === 'drop') loadFile(event.dataTransfer.files[0]); });
$('copy').onclick = async () => { try { await navigator.clipboard.writeText($('report').textContent); $('status').textContent = 'Markdown copied.'; } catch { $('status').textContent = 'Clipboard unavailable; select and copy the report.'; } };
$('download').onclick = () => { const url = URL.createObjectURL(new Blob([$('report').textContent], { type: 'text/markdown' })); const link = document.createElement('a'); link.href = url; link.download = 'tracelens-report.md'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
