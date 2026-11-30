// Tokenize once; no pattern scans an unbounded candidate with backtracking.
export function redactText(input, options = {}) {
  const text = String(input ?? '');
  const pieces = text.match(/[A-Za-z0-9_@.+/=%~-]+|[^A-Za-z0-9_@.+/=%~-]+/g) || [];
  let awaiting = false;
  const keys = new Set(['apikey', 'api_key', 'api-key', 'access_token', 'access-token', 'secret', 'password', 'authorization']);
  return pieces.map(piece => {
    if (!/^[A-Za-z0-9_@.+/=%~-]/.test(piece)) return piece;
    const lower = piece.toLowerCase();
    if (awaiting) {
      if (lower === 'bearer') return piece;
      awaiting = false;
      return '[REDACTED]';
    }
    if (lower === 'bearer' || keys.has(lower)) { awaiting = true; return piece; }
    const equal = piece.indexOf('=');
    if (equal > 0 && keys.has(lower.slice(0, equal))) return piece.slice(0, equal + 1) + '[REDACTED]';
    if (piece.startsWith('eyJ') && piece.includes('.')) return '[REDACTED_JWT]';
    const at = piece.indexOf('@');
    if (at > 0 && piece.indexOf('.', at) > at + 1) return '[REDACTED_EMAIL]';
    if (options.privateIps) {
      const parts = piece.split('.');
      if (parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
        const [a,b] = parts.map(Number);
        if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return '[REDACTED_IP]';
      }
    }
    return piece;
  }).join('');
}
