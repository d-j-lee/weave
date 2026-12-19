'use strict';
const { app } = require('electron');
const { consoleProbe } = require('../src/core/diagnostic.cjs');
app
  .whenReady()
  .then(consoleProbe)
  .then((result) => {
    console.log(result);
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
