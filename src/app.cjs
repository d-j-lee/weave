'use strict';
// The session desk is the app. `--classic` opens the earlier project
// workspace, which keeps its own window, records and tests until its useful
// parts have moved here.
const { app } = require('electron');
const path = require('node:path');

if (process.argv.includes('--classic')) require('./main.cjs');
else {
  // Its own profile, so either window can be open without locking out the other.
  app.setPath('userData', path.join(app.getPath('userData'), 'desk'));
  require('./desk/main.cjs');
}
