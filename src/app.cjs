'use strict';
// One app in one window. The project workspace is the app, and the Claude Code
// sessions that run on this PC have their own place in it.
const { seat } = require('./main.cjs');
seat(require('./desk/main.cjs'));
