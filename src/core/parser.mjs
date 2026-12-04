const EMPTY_STACK = Object.freeze([]);

const SEVERITY_MAP = {
  TRACE: 'TRACE',
  DEBUG: 'DEBUG',
  INFO: 'INFO',
  WARN: 'WARN',
  WARNING: 'WARN',
  ERROR: 'ERROR',
  ERR: 'ERROR',
  FATAL: 'FATAL',
  CRIT: 'FATAL',
  CRITICAL: 'FATAL',
  ALERT: 'FATAL',
  EMERG: 'FATAL',
  PANIC: 'FATAL',
};

const CI_FAILURE_RE = /^\s*(?:E\s+(?:AssertionError|Error)\b|not ok \d+|--- FAIL:|FAIL\b|FAILED\b|ERROR:|npm ERR!|AssertionError:|SyntaxError:|TypeError:|ReferenceError:|panic:)/;

export function normalizeLevel(rawLevel) {
  const key = String(rawLevel ?? '').trim().toUpperCase();
  return SEVERITY_MAP[key] ?? (key || 'INFO');
}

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
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
  const filter = typeof options.filter === 'function' ? options.filter : null;

  let pending = '', oversized = false, current = null, nextId = 1, lineNo = 0, emitted = 0, dropped = 0, truncations = 0;
  const events = [];

  function emit() {
    if (!current) return;
    if (filter && !filter(current)) {
      current = null;
      return;
    }
    if (current._truncations) truncations += current._truncations;
    delete current._truncations;
    if (emitted < maxEvents) {
      emitted++;
      if (onEvent) onEvent(current);
      else events.push(current);
    } else {
      dropped++;
    }
    current = null;
  }

  function processLine(raw, physicalLineNumber, wasTruncated = false) {
    if (!raw.trim()) return;
    let lineTruncs = wasTruncated ? 1 : 0;
    if (raw.length > maxLine) {
      raw = raw.slice(0, maxLine);
      lineTruncs++;
    }
    if (current && (/^\s/.test(raw) || /^(?:Caused by:|Traceback |[\w.$]+(?:Exception|Error):)/.test(raw))) {
      if (current.raw.length + raw.length + 1 <= maxEvent) {
        if (current.stackLines === EMPTY_STACK) current.stackLines = [raw];
        else current.stackLines.push(raw);
        current.raw += '\n' + raw;
        current._truncations += lineTruncs;
      } else {
        current._truncations++;
      }
      return;
    }

    emit();

    let format = detectFormat(raw);
    let message = raw;
    let timestamp = null;
    let level = 'INFO';
    let service = 'unknown';
    let httpStatus = null;
    let timestampStatus = 'missing';
    let skipGenericSeverity = false;

    if (format === 'ndjson') {
      try {
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not an object');
        message = String(obj.message ?? obj.msg ?? raw);
        const rawStatus = obj.httpStatus ?? obj.statusCode ?? obj.status ?? obj.http_status;
        if (rawStatus !== undefined && rawStatus !== null && rawStatus !== '') {
          const parsedStatus = Number(rawStatus);
          if (Number.isInteger(parsedStatus) && parsedStatus >= 100 && parsedStatus <= 599) {
            httpStatus = parsedStatus;
          }
        }
        const explicitLevel = obj.level ?? obj.severity;
        if (explicitLevel != null && String(explicitLevel).trim() !== '') {
          level = normalizeLevel(explicitLevel);
        } else if (httpStatus !== null) {
          if (httpStatus >= 500) level = 'ERROR';
          else if (httpStatus >= 400) level = 'WARN';
        }
        service = String(obj.service ?? obj.app ?? obj.component ?? obj.host ?? service);
        timestamp = obj.timestamp ?? obj.time ?? obj['@timestamp'] ?? null;
      } catch {
        format = 'generic';
      }
    } else if (format === 'nginx') {
      service = 'nginx';
      const tsMatch = raw.match(/\[(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{4})\]/);
      if (tsMatch) timestamp = `${tsMatch[2]} ${tsMatch[1]} ${tsMatch[3]} ${tsMatch[4]} GMT${tsMatch[5]}`;
      const statusMatch = raw.match(/"(?:[A-Z]+ [^"]* HTTP\/[\d.]+|-)" (\d{3}) (\d+|-)/);
      if (statusMatch) {
        httpStatus = Number(statusMatch[1]);
        if (httpStatus >= 500) level = 'ERROR';
        else if (httpStatus >= 400) level = 'WARN';
        skipGenericSeverity = true;
      }
    } else if (format === 'syslog') {
      timestampStatus = 'ambiguous';
      const procMatch = raw.match(/^(?:<\d{1,3}>)?[A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} (\S+) ([\w./-]+)(?:\[\d+\])?:\s*(.*)$/);
      if (procMatch) {
        service = procMatch[2];
        message = procMatch[3];
      } else {
        const hostMatch = raw.match(/^(?:<\d{1,3}>)?[A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} (\S+) (.*)$/);
        if (hostMatch) {
          service = hostMatch[1];
          message = hostMatch[2];
        }
      }
    } else {
      const tsMatch = raw.match(/^(\d{4}-\d{2}-\d{2}[T ][^ ]+)\s+(.*)$/);
      if (tsMatch) {
        timestamp = tsMatch[1];
        message = tsMatch[2];
      }
      const svcMatch = message.match(/^\[([a-zA-Z0-9._-]+)\]\s+(.*)$/);
      if (svcMatch && !SEVERITY_MAP[svcMatch[1].toUpperCase()]) {
        service = svcMatch[1];
        message = svcMatch[2];
      }
    }

    if (timestamp != null) {
      const parsed = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
      if (Number.isFinite(parsed)) {
        timestamp = parsed;
        timestampStatus = 'valid';
      } else {
        timestamp = null;
        timestampStatus = 'invalid';
      }
    }

    if (format !== 'ndjson' && !skipGenericSeverity) {
      const severity = message.match(/\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|ERR|FATAL|CRIT|CRITICAL|ALERT|EMERG|PANIC)\b/i);
      if (severity) {
        level = normalizeLevel(severity[1]);
      } else if (CI_FAILURE_RE.test(message)) {
        level = 'ERROR';
      }
    }

    current = {
      id: nextId++,
      lineNumber: physicalLineNumber,
      timestampMs: timestamp,
      timestampStatus,
      level,
      service,
      httpStatus,
      format,
      message,
      stackLines: EMPTY_STACK,
      raw,
      _truncations: lineTruncs,
    };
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
        lineNo++;
        processLine(pending.replace(/\r$/, ''), lineNo, oversized);
        pending = '';
        oversized = false;
        start = end + 1;
      }
    },
    finish() {
      if (pending) {
        lineNo++;
        processLine(pending.replace(/\r$/, ''), lineNo, oversized);
      }
      pending = '';
      oversized = false;
      emit();
      return { events, emitted, dropped, truncations };
    },
  };
}

export function parseLogs(text, options = {}) {
  const parser = createParser(options);
  parser.write(text ?? '');
  return parser.finish().events;
}
