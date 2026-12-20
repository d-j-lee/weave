'use strict';

// The same transport and Korean dialogue as the desktop, with synthetic facts only.
const { createAssistantServer } = require('../../../src/core/assistant-server.cjs');
const dialog = require('../../../src/core/assistant-dialog.js').create();
const facts = {
  key: 'test',
  phase: '검증',
  tone: 'warn',
  headline: '검증이 필요해요',
  summary: '한 가지 확인이 남았어요',
  progress: { done: 1, total: 2 },
  evidence: ['테스트 한 건 실패'],
  advice: '검증을 확인하세요',
  choices: [
    { id: 'validation', title: '검증 기록', detail: '실패 확인' },
    { id: 'flow', title: '작업 흐름', detail: '전체 과정 확인' },
  ],
  deadline: null,
};
const server = createAssistantServer({
  port: 0,
  dispatch: (op, body, channel) => dialog.dispatch(op, body, facts, channel),
});
server.start().then(port => {
  console.log(port);
  const lines = require('node:readline').createInterface({ input: process.stdin });
  lines.on('line', command => {
    if (command === 'pair') console.log(server.pair().code);
    else if (command === 'change') facts.headline += '!';
    else if (command === 'count') console.log(server.count());
    else throw new Error('unknown fixture command');
  });
  lines.on('close', () => server.close());
});
