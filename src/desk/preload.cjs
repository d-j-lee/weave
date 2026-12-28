'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const calls = ['boot', 'list', 'open', 'select', 'close', 'move', 'rename', 'connect', 'work', 'project', 'meet', 'next', 'detach', 'stop', 'create', 'pick', 'say', 'keep', 'mirror', 'reply', 'eye', 'changes', 'read', 'agent', 'reveal', 'older', 'from', 'link', 'copy'];
const api = {
  // One-way and frequent.
  type: (key, data) => ipcRenderer.send('desk:type', key, data),
  size: (key, cols, rows) => ipcRenderer.send('desk:size', key, cols, rows),
  screen: (id, lines) => ipcRenderer.send('desk:screen', id, lines),
  listen: (fn) => {
    ipcRenderer.removeAllListeners('desk');
    ipcRenderer.on('desk', (_, message) => fn(message));
  },
};
for (const name of calls)
  api[name] = (...args) =>
    ipcRenderer.invoke('desk', name, args).then((reply) => {
      if (reply.error) throw new Error(reply.error);
      return reply.value;
    });
contextBridge.exposeInMainWorld('desk', api);
