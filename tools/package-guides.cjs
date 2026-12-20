// Resolve the same offline paths during source validation and Windows packaging.
'use strict';
const history = '(https://github.com/d-j-lee/weave/blob/main/docs/STATUS.md)';
const media = ['media/recovery.png'];

function packagedGuides(read) {
  return {
    'START-HERE.md': read('docs/WINDOWS.md'),
    'INSTALL.ko.md': read('docs/INSTALL.ko.md'),
    'THIRD-PARTY.md': read('THIRD-PARTY.md'),
    'SECURITY.md': read('SECURITY.md')
      .replace('(docs/WINDOWS.md)', '(START-HERE.md)')
      .replace('(docs/STATUS.md)', history),
    'ACCEPTANCE.ko.md': read('docs/ACCEPTANCE.ko.md')
      .replace('(../SECURITY.md)', '(SECURITY.md)')
      .replace('(STATUS.md)', history),
  };
}
module.exports = { packagedGuides, media };
