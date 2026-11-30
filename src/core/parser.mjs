/**
 * Streaming/chunked multi-format log parser (NDJSON, Nginx, Syslog, Generic + stack traces).
 * Zero external dependencies; safe for Node.js and Browser Web Workers.
 */

export function detectFormat(sampleLine) {
  const trimmed = String(sampleLine ?? '').trim();
  if (!trimmed) return 'generic';
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return 'ndjson';
  return 'generic';
}

export function parseLogs(text, _options = {}) {
  // Stage 3 (Build): implement full multi-format + multi-line stack trace accumulation
  if (!text) return [];
  return String(text)
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((raw, idx) => ({
      id: idx + 1,
      timestampMs: null,
      level: 'INFO',
      service: 'unknown',
      format: detectFormat(raw),
      message: raw,
      stackLines: [],
      raw,
    }));
}
