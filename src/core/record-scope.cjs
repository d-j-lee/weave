'use strict';
const { createHash } = require('node:crypto');

// Stable file scope uses project settings only. No login identifier is
// serialized or hashed. The current process also checks the verified actor.
function binding(ws) {
  const route = ws.routing;
  const fields = [
    ws.journal.file,
    route?.folder,
    ws.provider,
    route?.meterKey?.(),
    route?.profileFolder,
    route?.settings?.scope,
    route?.settings?.domain,
  ];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

const owners = new Map();
function sameOwner(ws, key, remember = false) {
  const route = ws.routing;
  if (ws.provider !== 'claude' || !route || typeof route.same !== 'function') return true;
  if (route.settings.scope === 'unset') return true; // local, manual-only workspace
  const actor = route.actor;
  if (route.broken || !actor || actor.kind === 'unknown' || !route.same(actor, actor)) return false;
  const prior = owners.get(key);
  if (prior) return route.same(prior.actor, actor);
  if (remember) owners.set(key, { project: ws.journal.file, actor });
  return true;
}
function forgetOwners(ws) {
  for (const [key, owner] of owners) if (owner.project === ws.journal.file) owners.delete(key);
}
module.exports = { binding, sameOwner, forgetOwners };
