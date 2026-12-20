// Cross-client fixture. Real pairing, grants and dialog. Only the project and the runner are synthetic.
'use strict';
const { createAssistantServer } = require('../src/core/assistant-server.cjs');
const { assistantHost } = require('../src/core/assistant-host.cjs');
const { createInterface } = require('node:readline');
const ws = {
  cwd: 'sample',
  routing: {},
  batch: {},
  state: {
    active: true,
    seen: true,
    phase: 'ready',
    provider: 'claude',
    goal: 'sample',
    routing: { epoch: 1, scope: 'personal', kind: 'personal', privateClaude: true },
    seq: 0,
    events: [],
    checks: [],
    tasks: [],
    criteria: [],
  },
  snapshot() {
    return this.state;
  },
};
let port,
  count = 0,
  slow,
  finish;
const host = assistantHost({
  port: 0,
  server(options) {
    const service = createAssistantServer(options);
    return {
      ...service,
      start: async () => {
        port = await service.start();
      },
    };
  },
  prepare: async () => ({
    valid: () => true,
    detail: '예시 테스트',
    async run(valid) {
      if (!valid()) throw Error();
      count++;
      if (slow)
        await new Promise((resolve) => {
          finish = resolve;
        });
      else await new Promise((resolve) => setTimeout(resolve, 150));
      return { ok: true, summary: '테스트 3개 중 3개 통과했어요.' };
    },
  }),
});
const call = (op, extra = {}) =>
  host.handle(
    ws,
    { op, ...extra },
    () => true,
    () => true
  );
async function main() {
  await call('pair');
  console.log(port);
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === 'pair') console.log((await call('pair')).pairing.code);
    else if (line === 'status') console.log(count);
    else {
      if (line === 'delegate') {
        const { devices } = await call('view');
        await call('delegate', {
          device: devices.at(-1).id,
          actions: ['verify'],
          limit: 3,
          minutes: 15,
        });
      } else if (line === 'revoke') await call('revoke');
      else if (line === 'change') {
        ws.state.goal += '*';
        host.sync(ws);
      } else if (line === 'slow') slow = true;
      else if (line === 'finish') {
        slow = false;
        finish?.();
      } else throw Error('Unknown input');
      console.log('ok');
    }
  }
}
main().finally(() => host.release(ws));
