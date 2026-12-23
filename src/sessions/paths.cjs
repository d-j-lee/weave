'use strict';
const os = require('node:os');
const path = require('node:path');

const SID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isSid = (value) => typeof value === 'string' && SID.test(value);

function places(configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  return {
    config: configDir,
    projects: path.join(configDir, 'projects'),
    // One <pid>.json per running session. The folder also holds .key files,
    // which nothing here may open.
    running: path.join(configDir, 'sessions'),
  };
}

// Any tool can point the desk at a session: `Weave --open=<session id>`. It only
// brings that conversation up. Nothing is sent or answered this way.
function asked(argv) {
  const sid = argv.map((a) => /^--open=(.+)$/.exec(a)?.[1]).find(Boolean) || '';
  return isSid(sid) ? sid : '';
}

module.exports = { isSid, places, asked };
