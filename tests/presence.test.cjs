'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: settle } = require('node:timers/promises');
const { presence } = require('../src/core/presence.cjs');

function slot(seq = 0, read = 0) {
  return {
    ws: {
      journal: { data: { seq, read } },
      director: { store: { available: true }, revision: 100, stream: 95, history: ['private'] },
    },
  };
}
function fixture(project = slot(), onFocus) {
  const events = [];
  const visits = presence((owner, data) => events.push([owner, data]));
  const power = new EventEmitter();
  visits.monitor(power);
  function watch(current) {
    const window = Object.assign(new EventEmitter(), {
      project: current,
      focused: true,
      hidden: false,
      minimized: false,
      isDestroyed: () => false,
      isVisible: () => !window.hidden,
      isMinimized: () => window.minimized,
      isFocused: () => window.focused,
    });
    visits.watch(window, () => window.project, onFocus);
    return window;
  }
  const main = watch(project);
  const messages = (owner = project) => events.filter(([s]) => s === owner).map(([, data]) => data);
  return { project, main, watch, power, visits, messages };
}

test('a duplicate departure preserves the first cursor and sends a return even with no journal writes', () => {
  const { project, main, messages } = fixture(slot(8, 2));
  main.emit('blur');
  project.ws.director.revision++;
  main.emit('minimize');
  main.emit('hide');
  main.emit('focus');
  main.emit('focus');
  assert.deepEqual(messages(), [
    { presence: 'away', since: 8, through: 8, directorStream: 95, directorRevision: 100 },
    { presence: 'back', since: 8, through: 8, directorStream: 95, directorRevision: 101 },
  ]);
  assert.equal(project.unseen, undefined);
  project.ws.journal.data.seq = 10;
  main.emit('blur');
  assert.equal(project.away, 10);
});

test('unconfirmed intervals survive repeated visits, partial acknowledgements and fresh edits', () => {
  const { project, main, visits, messages } = fixture();
  const data = project.ws.journal.data;
  main.emit('blur');
  data.seq = 2;
  main.emit('focus');
  assert.equal(project.unseen, 0);
  data.seq = 4;
  main.emit('blur');
  assert.equal(project.away, 0);
  data.read = 1;
  visits.read(project);
  data.seq = 5;
  main.emit('focus');
  assert.deepEqual(messages().at(-1), {
    presence: 'back',
    since: 1,
    through: 5,
    directorStream: 95,
    directorRevision: 100,
  });
  assert.equal(project.unseen, 1);
  data.read = 5;
  visits.read(project);
  assert.equal(project.unseen, undefined);
  data.seq = 6;
  main.emit('blur');
  data.read = 6;
  visits.read(project);
  data.seq = 7;
  main.emit('focus');
  assert.equal(project.unseen, 6);
});

test('suspend and lock are independent and neither release can return an unfocused window', () => {
  const { main, power, project, messages } = fixture(slot(9, 6));
  project.unseen = 6;
  power.emit('lock-screen');
  project.ws.journal.data.seq = 12;
  power.emit('suspend');
  power.emit('lock-screen');
  power.emit('resume');
  main.emit('focus');
  assert.equal(project.away, 6);
  main.focused = false;
  power.emit('unlock-screen');
  main.emit('show');
  main.emit('restore');
  main.emit('focus');
  assert.equal(messages().length, 1);
  main.focused = true;
  main.emit('focus');
  assert.equal(messages().at(-1).since, 6);
  assert.equal(messages().at(-1).through, 12);
  power.emit('suspend');
  power.emit('lock-screen');
  power.emit('unlock-screen');
  power.emit('unlock-screen');
  assert.equal(messages().length, 3);
  power.emit('resume');
  assert.equal(messages().length, 4);
  assert.equal(messages().at(-1).presence, 'back');
});

test('a focus event may precede restore, but a delayed check cannot override a blur or change of owner', async () => {
  const { main, messages } = fixture();
  main.minimized = true;
  main.emit('minimize');
  main.emit('focus');
  assert.equal(messages().length, 1);
  main.minimized = false;
  await settle();
  assert.equal(messages().length, 2);
  main.hidden = true;
  main.emit('hide');
  main.emit('focus');
  main.emit('blur');
  main.hidden = false;
  await settle();
  assert.equal(messages().length, 3);
  main.focused = false;
  main.emit('focus');
  const peer = slot();
  peer.away = 0;
  main.project = peer;
  main.focused = true;
  await settle();
  assert.deepEqual(messages(peer), []);
  assert.equal(peer.away, 0);
});

test('the incoming window can lead blur and a closed companion cannot reclaim its docked view', () => {
  const { main, watch, visits, project, messages } = fixture();
  const peer = slot(7);
  visits.leave(peer);
  const side = watch(peer);
  main.focused = false;
  side.emit('focus');
  assert.equal(project.away, 0);
  assert.equal(peer.away, undefined);
  project.ws.journal.data.seq = 2;
  main.emit('blur');
  assert.equal(messages().length, 1);
  side.focused = false;
  main.focused = true;
  main.emit('focus');
  peer.ws.journal.data.seq = 8;
  assert.equal(peer.away, 7);
  assert.equal(project.unseen, 0);
  visits.leave(project);
  main.project = peer;
  side.project = null;
  assert.deepEqual(visits.select(main, peer, 'term'), {
    target: 'term',
    since: 7,
    through: 8,
    directorStream: 95,
    directorRevision: 100,
  });
  const before = messages(peer);
  side.focused = true;
  side.emit('focus');
  side.emit('blur');
  side.emit('closed');
  side.project = peer;
  side.emit('focus');
  side.emit('blur');
  assert.deepEqual(messages(peer), before);
});

test('a delayed focus cannot undo a newer focus even if both query results briefly overlap', async () => {
  const { main, watch, project, visits } = fixture();
  const peer = slot(9);
  const side = watch(peer);
  visits.leave(peer);
  main.focused = false;
  main.emit('focus');
  side.emit('focus');
  main.focused = true;
  await settle();
  assert.equal(peer.away, undefined);
  assert.equal(project.away, 0);
});

test('navigation while focus is pending retains the destination, then returns at actual focus', () => {
  const { main, project, visits, messages } = fixture(slot(2));
  main.focused = false;
  visits.leave(project);
  project.ws.journal.data.seq = 4;
  assert.deepEqual(visits.select(main, project, 'director'), {
    target: 'director',
    since: undefined,
    through: 4,
    directorStream: 95,
    directorRevision: 100,
  });
  assert.equal(project.away, 2);
  main.focused = true;
  main.emit('focus');
  assert.equal(messages().at(-1).since, 2);
  assert.equal(messages().at(-1).presence, 'back');
  assert.equal(project.away, undefined);
});

test('no director revision is disclosed outside the available store or for a noninteger revision', () => {
  const { main, project, messages } = fixture();
  const director = project.ws.director;
  director.store.available = false;
  main.emit('blur');
  director.store.available = true;
  director.revision = 'private';
  main.emit('focus');
  delete project.ws.director;
  main.emit('blur');
  assert.deepEqual(
    messages().map((x) => x.directorRevision),
    [null, null, null]
  );
  assert.deepEqual(
    messages().map((x) => x.directorStream),
    [null, 95, null]
  );
  assert.equal(JSON.stringify(messages()).includes('private'), false);
});

test('a replacement renderer gets the host interval after recovery without replaying previous identity', () => {
  const { main, project, visits, messages } = fixture(slot(5));
  project.recovering = true;
  visits.leave(project);
  project.ws.journal.data.seq = 7;
  project.ws.director.store.available = false;
  main.emit('focus');
  assert.equal(visits.select(main, project, 'term'), undefined);
  assert.deepEqual(messages(), []);
  project.recovering = false;
  main.focused = false;
  visits.sync(project);
  assert.deepEqual(messages(), [
    { presence: 'away', since: 5, through: 7, directorStream: null, directorRevision: null },
  ]);
  main.focused = true;
  main.emit('focus');
  assert.equal(project.unseen, 5);
  project.closed = true;
  main.emit('blur');
  main.emit('focus');
  assert.equal(messages().length, 2);
});

test('a focus before restore or unlock still checks the active project exactly once', async () => {
  const checked = [];
  const { main, power, project } = fixture(slot(), (s) => checked.push(s));
  main.minimized = true;
  main.emit('minimize');
  main.emit('focus');
  assert.equal(checked.length, 0);
  main.minimized = false;
  main.emit('restore');
  main.emit('show');
  await settle();
  assert.deepEqual(checked, [project]);
  power.emit('lock-screen');
  power.emit('suspend');
  main.emit('focus');
  power.emit('resume');
  assert.equal(checked.length, 1);
  power.emit('unlock-screen');
  await settle();
  assert.deepEqual(checked, [project, project]);
  power.emit('suspend');
  main.emit('focus');
  main.project = slot(2);
  power.emit('resume');
  await settle();
  assert.equal(checked.length, 2);
});
