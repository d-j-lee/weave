// Parse only. The worker never executes generated code or loads project plug-ins.
'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const supported = /\.(ts|tsx|js|jsx|cjs|mjs)$/i;
function run(files) {
  const ts = require('typescript');
  const errors = [];
  for (const { name, content } of files) {
    const source = ts.createSourceFile(name, content, ts.ScriptTarget.Latest, false);
    for (const d of source.parseDiagnostics.slice(0, 5)) {
      const loc = source.getLineAndCharacterOfPosition(d.start || 0);
      errors.push({
        file: name,
        line: loc.line + 1,
        column: loc.character + 1,
        message: ('TS' + d.code + ' ' + ts.flattenDiagnosticMessageText(d.messageText, ' ')).slice(
          0,
          240
        ),
      });
    }
  }
  return { checked: files.map((f) => f.name), errors };
}
async function examine(outputs) {
  const changed = outputs.filter((f) => f.changes.length > 0),
    files = changed
      .filter((f) => supported.test(f.name))
      .map(({ name, content }) => ({ name, content }));
  const skipped = changed.filter((f) => !supported.test(f.name)).map((f) => f.name);
  if (!files.length) return { checked: [], skipped, errors: [] };
  const result = await new Promise((resolve, reject) => {
    const w = new Worker(__filename, {
      workerData: files,
      resourceLimits: { maxOldGenerationSizeMb: 160 },
    });
    const stop = setTimeout(() => {
      w.terminate();
      reject(Error('구문 검사 시간 초과'));
    }, 15000);
    w.once('message', (r) => {
      clearTimeout(stop);
      resolve(r);
    });
    w.once('error', () => {
      clearTimeout(stop);
      reject(Error('구문 검사기를 시작할 수 없습니다.'));
    });
    w.once('exit', (code) => {
      clearTimeout(stop);
      if (code) reject(Error('구문 검사 중단'));
    });
  });
  return { ...result, skipped };
}
if (!isMainThread) parentPort.postMessage(run(workerData));
module.exports = { examine };
