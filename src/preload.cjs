'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const api = {};
for (const method of [
  'assistant',
  'routeProbe',
  'routeSave',
  'unitPreview',
  'provider',
  'refreshAccount',
  'codexSend',
  'learn',
  'director',
  'autopilot',
  'worklist',
  'attentionCue',
  'switchWork',
  'forkWork',
  'compareWork',
  'floatWork',
  'reviewPermission',
  'closeWork',
  'pauseAll',
  'task',
  'criterion',
  'criterionSource',
  'reveal',
  'listScope',
  'limits',
  'reference',
  'validate',
  'stopValidation',
  'ackValidation',
  'delegate',
  'continueTeam',
  'recheck',
  'halt',
  'merge',
  'recover',
  'dropRecovery',
  'saveRun',
  'recall',
  'probe',
  'configureCoach',
  'briefCoach',
  'reserveCoach',
  'cancelCoach',
  'pilot',
  'draft',
  'init',
  'viewReady',
  'open',
  'recents',
  'openRecent',
  'openFolder',
  'openSet',
  'removeRecent',
  'clearRecents',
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
  'seat',
  'tablet',
  'tower',
]) {
  api[method] = (arg) =>
    ipcRenderer.invoke('weave', method, arg).then((reply) => {
      if (!reply.ok) throw new Error(reply.error);
      return reply.value;
    });
}
for (const method of ['input', 'size', 'bounds'])
  api[method] = (arg) => ipcRenderer.send('direct', method, arg);
for (const type of ['seat', 'assistantNotice', 'roster', 'arrival', 'flow', 'state', 'data', 'location', 'fault', 'reference'])
  api['on' + type] = (fn) => {
    ipcRenderer.removeAllListeners(type);
    ipcRenderer.on(type, (_, arg) => fn(arg));
  };
contextBridge.exposeInMainWorld('desk', api);
