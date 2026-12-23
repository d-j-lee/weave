'use strict';
// Publish a staged file by renaming it over its target. On Windows a
// security scanner or indexer can briefly hold a file that was just written,
// and the rename then fails with a sharing error. Retry only those codes,
// for a fraction of a second; any other error is a real failure and surfaces
// at once. The atomic swap itself is unchanged.
const fs = require('node:fs');

const delays = [10, 20, 40, 80, 160];
const transient = (err) => ['EPERM', 'EBUSY', 'EACCES'].includes(err?.code);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function replaceSync(from, to, rename = fs.renameSync) {
  for (let i = 0; ; i++) {
    try {
      return rename(from, to);
    } catch (err) {
      if (!transient(err) || i >= delays.length) throw err;
      pause(delays[i]);
    }
  }
}

async function replace(from, to, rename = fs.promises.rename) {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (!transient(err) || i >= delays.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, delays[i]));
    }
  }
}

module.exports = { replaceSync, replace, transient, delays };
