'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const api = {};
for (const method of [
  'init',
  'open',
  'start',
  'stop',
  'git',
  'diff',
  'review',
  'cancel',
  'arm',
  'goal',
  'note',
  'read',
  'forget',
  'browse',
  'hide',
  'previous',
  'refresh',
]) {
  api[method] = (arg) =>
    ipcRenderer.invoke('weave', method, arg).then((reply) => {
      if (!reply.ok) throw new Error(reply.error);
      return reply.value;
    });
}
for (const method of ['input', 'size', 'bounds'])
  api[method] = (arg) => ipcRenderer.send('direct', method, arg);
for (const type of ['state', 'data', 'location', 'fault'])
  api['on' + type] = (fn) => {
    ipcRenderer.on(type, (_, arg) => fn(arg));
  };
contextBridge.exposeInMainWorld('desk', api);
