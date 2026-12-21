'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLinks, anchors } = require('../tools/check-links.cjs');

function site(files) {
  const paths = new Set(['.', ...Object.keys(files)]);
  const pages = Object.keys(files).filter((f) => f.endsWith('.md'));
  return () => checkLinks(paths, pages, (f) => files[f]);
}

test('heading ids follow the rendered text, punctuation and repeats', () => {
  const ids = anchors(
    [
      '# Weave 1.0 · 검증',
      '## Review and merge',
      '### 자동 요청을 줄이고 이유 확인하기',
      '## `npm test` and **CI**',
      '## [Links](x.md) stay text',
      '## Review and merge',
      '<a id="profiles"></a>',
      '```md',
      '## Not a heading',
      '```',
    ].join('\n')
  );
  for (const id of [
    'weave-10--검증',
    'review-and-merge',
    '자동-요청을-줄이고-이유-확인하기',
    'npm-test-and-ci',
    'links-stay-text',
    'review-and-merge-1',
    'profiles',
  ])
    assert.ok(ids.has(id), id);
  assert.ok(!ids.has('not-a-heading'));
});

test('a section link must reach an existing heading or id, on the same or another page', () => {
  const files = {
    'README.md':
      '[Recovery](docs/GUIDE.md#recovery) · [Steps](docs/GUIDE.md#첫-실행) · [Top](#weave)\n# Weave',
    'docs/GUIDE.md': '<a id="recovery"></a>\n## 첫 실행\n[Code](../src/a.cjs#L3)',
    'src/a.cjs': '',
  };
  assert.doesNotThrow(site(files));
  for (const [page, broken] of [
    ['README.md', '[Gone](docs/GUIDE.md#missing)'],
    ['README.md', '[Gone](#missing)'],
    ['docs/GUIDE.md', '[Renamed](#첫-실행-안내)'],
  ])
    assert.throws(site({ ...files, [page]: files[page] + '\n' + broken }), (err) =>
      err.message.includes(page + ' has an invalid local link to')
    );
});
