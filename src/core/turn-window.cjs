'use strict';

// A turn has three clocks. Capture starts in the hook, the host reads a
// queued observation and only a reply starts a bounded delivery window.
const progress = new Set(['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop']);

function observation(event, queued, now, since) {
  const { observedAt, at } = event;
  if (event.nested || !progress.has(event.kind))
    return Number.isSafeInteger(observedAt) ? Math.min(observedAt, queued) : queued;
  const ready = at === undefined ? observedAt : at;
  const ordered =
    Number.isSafeInteger(observedAt) &&
    Number.isSafeInteger(ready) &&
    Number.isSafeInteger(queued) &&
    since < observedAt &&
    observedAt <= ready &&
    ready <= queued &&
    queued <= now;
  return ordered ? observedAt : null;
}

function deadline(grant, replyBy) {
  const bounds = [replyBy, grant.until, grant.initialDeadline, grant.owner?.monitor?.until];
  return Math.min(...bounds.filter((value) => value !== undefined));
}

module.exports = { observation, deadline };
