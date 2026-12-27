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
  'touchDeck',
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

// The main process declines an external jump while any relevant dialog is
// open. Send only its presence, never the draft or the pairing field.
window.addEventListener('DOMContentLoaded', () => {
  const report = () => {
    const kind = document.querySelector('dialog[open] #touchDeckPanel') ? 'deck'
      : document.querySelector('dialog[open]') ? 'modal' : 'none';
    ipcRenderer.send('direct', 'dialog', kind);
  };
  const observer = new MutationObserver(report);
  for (const dialog of document.querySelectorAll('dialog'))
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  observer.observe(document.getElementById('body'), { childList: true });
  report();
});
