export function detectFormat(line) {
  const s = String(line ?? '').trim();
  if (s.startsWith('{') && s.endsWith('}')) return 'ndjson';
  if (/^\S+ \S+ \S+ \[\d{2}\/[A-Za-z]{3}\//.test(s)) return 'nginx';
  if (/^(?:<\d{1,3}>)?[A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} /.test(s)) return 'syslog';
  return 'generic';
}

export function createParser(options = {}) {
  const maxLine = options.maxLineLength ?? 16384;
  const maxEvent = options.maxEventLength ?? 65536;
  const maxEvents = options.maxEvents ?? 100000;
  let pending = '', oversized = false, current = null, nextId = 1, dropped = 0, truncations = 0;
  const events = [];
  function emit() {
    if (!current) return;
    if (events.length < maxEvents) events.push(current); else dropped++;
    current = null;
  }
  function line(raw) {
    if (!raw.trim()) return;
    if (raw.length > maxLine) { raw = raw.slice(0, maxLine); truncations++; }
    if (current && (/^\s/.test(raw) || /^(?:Caused by:|Traceback |[\w.$]+(?:Exception|Error):)/.test(raw))) {
      if (current.raw.length + raw.length + 1 <= maxEvent) {
        current.stackLines.push(raw); current.raw += '\n' + raw;
      } else truncations++;
      return;
    }
    emit();
    let format = detectFormat(raw), message = raw, timestamp = null, level = 'INFO', service = 'unknown', timestampStatus = 'missing';
    if (format === 'ndjson') {
      try {
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not an object');
        message = String(obj.message ?? obj.msg ?? raw);
        level = String(obj.level ?? obj.severity ?? level).toUpperCase();
        service = String(obj.service ?? obj.host ?? service);
        timestamp = obj.timestamp ?? obj.time ?? obj['@timestamp'] ?? null;
      } catch { format = 'generic'; }
    } else if (format === 'nginx') {
      const match = raw.match(/\[(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{4})\]/);
      if (match) timestamp = `${match[2]} ${match[1]} ${match[3]} ${match[4]} GMT${match[5]}`;
    } else if (format === 'syslog') {
      timestampStatus = 'ambiguous';
      const match = raw.match(/^(?:<\d{1,3}>)?[A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} (\S+) (.*)$/);
      if (match) { service = match[1]; message = match[2]; }
    } else {
      const match = raw.match(/^(\d{4}-\d{2}-\d{2}[T ][^ ]+)\s+(.*)$/);
      if (match) { timestamp = match[1]; message = match[2]; }
    }
    if (timestamp != null) {
      const parsed = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
      if (Number.isFinite(parsed)) { timestamp = parsed; timestampStatus = 'valid'; } else { timestamp = null; timestampStatus = 'invalid'; }
    }
    const severity = message.match(/\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b/i);
    if (severity && format !== 'ndjson') level = severity[1].toUpperCase();
    current = { id: nextId++, timestampMs: timestamp, timestampStatus, level, service, format, message, stackLines: [], raw };
  }
  return {
    write(chunk) {
      const input = String(chunk);
      let start = 0;
      while (start < input.length) {
        const end = input.indexOf('\n', start);
        const stop = end === -1 ? input.length : end;
        const available = maxLine - pending.length;
        if (stop - start > available) oversized = true;
        if (available > 0) pending += input.slice(start, Math.min(stop, start + available));
        if (end === -1) break;
        if (oversized) truncations++;
        line(pending.replace(/\r$/, '')); pending = ''; oversized = false;
        start = end + 1;
      }
    },
    finish() { if (oversized) truncations++; if (pending) line(pending.replace(/\r$/, '')); pending = ''; oversized = false; emit(); return { events, dropped, truncations }; }
  };
}

export function parseLogs(text, options = {}) {
  const parser = createParser(options);
  parser.write(text ?? '');
  return parser.finish().events;
}
