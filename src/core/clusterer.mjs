/**
 * Deterministic Drain-style log template miner & stack-frame normalizer.
 */

export function normalizeMessage(message) {
  // Stage 3 (Build): implement full token masking (<IP>, <UUID>, <HEX>, <NUM>, <PATH>, <TS>)
  return String(message ?? '').trim();
}

export function clusterEvents(events, _options = {}) {
  // Stage 3 (Build): group events by template signature
  return [];
}
