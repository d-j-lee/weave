'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { Service } = require('./service.cjs');

const service = new Service((message) => parentPort.postMessage(message), undefined, undefined, workerData?.usage, workerData?.asks);
const calls = {
  watch: ({ sids, front }) => service.watch(sids, front),
  resend: () => {
    service.usageAt = 0;
    return service.resend();
  },
  list: () => service.list(),
  live: () => service.running(),
  older: ({ sid, end }) => service.older(sid, end),
  from: ({ sid, start }) => service.from(sid, start),
  changes: ({ sid, file }) => service.changes(sid, file),
  read: ({ sid, file, have }) => service.read(sid, file, have),
  agent: ({ sid, id, size }) => service.agent(sid, id, size),
  dossier: ({ sid, about }) => service.dossier(sid, about),
};
parentPort.on('message', ({ id, call, arg }) => {
  let reply;
  try {
    reply = { id, value: calls[call](arg) };
  } catch (error) {
    reply = { id, error: error.message };
  }
  if (id) parentPort.postMessage(reply);
});
const every = 350;
(function loop() {
  const began = performance.now();
  try {
    service.tick();
  } catch (error) {
    parentPort.postMessage({ type: 'fault', why: error.message });
  }
  // Never spend more than half the time reading.
  setTimeout(loop, Math.max(every, performance.now() - began));
})();
