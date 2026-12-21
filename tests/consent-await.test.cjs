'use strict';
// Native questions are asynchronous. An answer that is not awaited is a Promise,
// which is truthy, so a missing await would approve without the user. Keep every
// question in the main process awaited, or returned from a callback to a module
// whose own tests prove that it awaits the answer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const file = path.join(__dirname, '../src/main.cjs');
const text = fs.readFileSync(file, 'utf8');
const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const line = (node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;

function calls(names) {
  const found = [];
  (function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      names.includes(node.expression.text)
    )
      found.push(node);
    ts.forEachChild(node, visit);
  })(source);
  return found;
}
function outer(node) {
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return parent;
}
// True when the call's value is what an arrow function returns: through
// parentheses, either branch of a conditional or the right side of &&.
function returned(call) {
  let node = call,
    parent = call.parent;
  while (!ts.isFunctionLike(parent)) {
    const passes =
      ts.isParenthesizedExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== node) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        parent.right === node);
    if (!passes) return false;
    node = parent;
    parent = parent.parent;
  }
  return ts.isArrowFunction(parent) && parent.body === node;
}

test('the main process opens no synchronous native dialog', () => {
  assert.doesNotMatch(text, /\bshow\w*Sync\s*\(/);
});

test('every question in the main process is awaited or returned to an awaiting module', () => {
  const sites = calls(['ask', 'confirm', 'question', 'pickFolder']);
  assert(sites.length >= 30, 'Expected the consent sites of main.cjs, found ' + sites.length);
  const loose = sites.filter((call) => {
    const parent = outer(call);
    if (ts.isAwaitExpression(parent) || returned(call)) return false;
    // Two questions answer through then(): closing the window with running
    // work, which closes again from the answer, and the repeated launcher crash.
    const then = ts.isPropertyAccessExpression(parent) && parent.name.text === 'then';
    const label = call.arguments.map((a) => a.getText()).join(' ');
    return !(
      then && /실행 중인 작업을 모두 종료할까요|작업실 화면을 다시 불러오지 못했습니다/.test(label)
    );
  });
  assert.deepEqual(loose.map(line), [], 'Await these questions in src/main.cjs');
});
