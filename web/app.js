import { formatStatus } from './status.js';

const $ = id => document.getElementById(id);
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const MAX_INPUT_CHARS = 10 * 1024 * 1024;

const packs = {
  db: '2026-01-01T00:00:00Z ERROR db timeout 1\n2026-01-01T00:00:02Z ERROR db timeout 2\n2026-01-01T00:00:02Z ERROR db timeout 3\n2026-01-01T00:00:03Z ERROR api unavailable\n2026-01-01T00:00:03Z ERROR api unavailable',
  nginx: '192.0.2.10 - - [01/Jan/2026:00:00:01 +0000] "GET /health HTTP/1.1" 200 12\n192.0.2.11 - - [01/Jan/2026:00:00:02 +0000] "GET /health HTTP/1.1" 503 12\n192.0.2.12 - - [01/Jan/2026:00:00:02 +0000] "GET /health HTTP/1.1" 503 12',
  auth: '{"timestamp":"2026-01-01T00:00:00Z","service":"auth","level":"error","message":"JWKS fetch failed"}\n{"timestamp":"2026-01-01T00:00:01Z","service":"gateway","level":"error","message":"JWT validation failed"}\n{"timestamp":"2026-01-01T00:00:01Z","service":"gateway","level":"error","message":"JWT validation failed"}'
};

function run(withBaseline = false) {
  const input = $('input').value;
  const baseline = withBaseline ? $('baseline').value : null;
  if (input.length > MAX_INPUT_CHARS || (baseline != null && baseline.length > MAX_INPUT_CHARS)) {
    $('status').dataset.state = 'warning';
    $('status').textContent = 'Input exceeds the 10 MiB character limit.';
    return;
  }
  $('status').dataset.state = 'pending';
  $('status').textContent = 'Analyzing locally…';
  worker.postMessage({ input, baseline, redact: $('redact').checked });
}

function renderSpikes(id, spikes, untimestamped = []) {
  const lines = spikes.map(s => {
    const status = s.httpStatus != null ? ` HTTP ${s.httpStatus}` : '';
    return `[${s.service || 'unknown'} | ${s.level}${status}] ${s.template} · ${new Date(s.timestampMs).toISOString()} · ${s.count} events`;
  });
  if (id === 'trigger' && !lines.length && untimestamped.length) {
    for (const u of untimestamped) {
      lines.push(`[${u.service || 'unknown'} | ${u.level}] ${u.template} · untimestamped (${u.untimestampedCount ?? u.count} events)`);
    }
  }
  $(id).textContent = lines.length ? lines.join('\n') : 'None detected';
}

worker.onmessage = ({ data }) => {
  if (data.error) {
    $('status').dataset.state = 'warning';
    $('status').textContent = data.error;
    return;
  }
  const statusInfo = formatStatus(data.report, data.baselineStats);
  $('status').dataset.state = statusInfo.state;
  $('status').textContent = statusInfo.text;
  $('report').textContent = data.markdown;
  $('diff-result').textContent = data.diff;
  renderSpikes('trigger', data.report.triggerCandidates, data.report.untimestampedAnomalies);
  renderSpikes('blast', data.report.blastRadius);

  const body = $('clusters');
  body.replaceChildren();
  for (const cluster of data.report.clusters) {
    const row = document.createElement('tr');
    const statusText = cluster.httpStatus != null ? String(cluster.httpStatus) : '-';
    for (const value of [cluster.service || 'unknown', cluster.level, statusText, cluster.template, cluster.count]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    const cell = document.createElement('td');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const pre = document.createElement('pre');
    summary.textContent = 'Show sample';
    const rawLines = (cluster.rawSamples || []).map(s => `${s.lineNumber != null ? `L${s.lineNumber}: ` : ''}${s.raw}`);
    pre.textContent = [...rawLines, ...(cluster.stackSample || [])].join('\n');
    details.append(summary, pre);
    cell.append(details);
    row.append(cell);
    body.append(row);
  }

  const chart = $('chart');
  chart.replaceChildren();
  const points = data.report.timeline;
  const max = Math.max(1, ...points.map(p => p.count));
  points.forEach((point, i) => {
    const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const width = 800 / points.length;
    bar.setAttribute('x', i * width);
    bar.setAttribute('y', 150 - (140 * point.count) / max);
    bar.setAttribute('width', Math.max(1, width - 1));
    bar.setAttribute('height', (140 * point.count) / max);
    bar.setAttribute('fill', '#38bdf8');
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${new Date(point.timestampMs).toISOString()}: ${point.count}`;
    bar.append(title);
    chart.append(bar);
  });
};

worker.onerror = () => {
  $('status').dataset.state = 'warning';
  $('status').textContent = 'Could not start the analysis worker. Check that the site includes src/core.';
};

$('analyze').onclick = () => run();
$('diff').onclick = () => run(true);
document.querySelectorAll('[data-pack]').forEach(button => {
  button.onclick = () => {
    $('input').value = packs[button.dataset.pack];
    run();
  };
});

async function loadFile(file) {
  if (!file) return;
  if (file.size > MAX_INPUT_CHARS) {
    $('status').dataset.state = 'warning';
    $('status').textContent = 'File exceeds the 10 MiB limit.';
    return;
  }
  try {
    $('input').value = await file.text();
    run();
  } catch {
    $('status').dataset.state = 'warning';
    $('status').textContent = 'Could not read the file.';
  }
}

$('file').onchange = event => loadFile(event.target.files[0]);
for (const type of ['dragover', 'drop']) {
  $('drop').addEventListener(type, event => {
    event.preventDefault();
    if (type === 'drop') loadFile(event.dataTransfer.files[0]);
  });
}

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('report').textContent);
    $('status').dataset.state = 'ok';
    $('status').textContent = 'Markdown copied.';
  } catch {
    $('status').dataset.state = 'warning';
    $('status').textContent = 'Clipboard unavailable; select and copy the report.';
  }
};

$('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([$('report').textContent], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'tracelens-report.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
