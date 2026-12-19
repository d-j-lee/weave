'use strict';

// A per-WebContents transport. A synchronous burst from ConPTY or the Codex
// server can contain hundreds of very small writes. Concatenate only adjacent
// text events, for at most one event-loop turn. Control messages are barriers.
// Keep the raw stream out of shared state, timers on other slots and the journal.
const maxChars = 32 * 1024;
function channel(deliver) {
  let scheduled = null,
    chunks = [],
    size = 0,
    closed = false;
  function flush() {
    if (scheduled !== null) clearImmediate(scheduled);
    scheduled = null;
    if (!size) return;
    const text = chunks.length === 1 ? chunks[0] : chunks.join('');
    chunks = [];
    size = 0;
    if (!closed) deliver('data', text);
  }
  function send(name, value) {
    if (closed) return;
    if (name !== 'data' || typeof value !== 'string' || value.length >= maxChars) {
      flush();
      if (!closed) deliver(name, value);
      return;
    }
    if (!value) return;
    if (size + value.length > maxChars) flush();
    chunks.push(value);
    size += value.length;
    if (chunks.length >= 256 || size === maxChars) flush();
    else if (scheduled === null) scheduled = setImmediate(flush);
  }
  function close() {
    closed = true;
    if (scheduled !== null) clearImmediate(scheduled);
    scheduled = null;
    size = 0;
    chunks = [];
  }
  return { send, close };
}

module.exports = { channel };
