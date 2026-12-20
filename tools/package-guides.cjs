// Resolve the same offline paths during source validation and Windows packaging.
'use strict';
const history = '(https://github.com/d-j-lee/weave/blob/main/docs/STATUS.md)';
const media = ['media/recovery.png'];

// Ship only the installable integrations. Developer test fixtures and local caches stay out.
const integrations = [
  'integrations/codex/weave.cjs',
  ...[
    '__init__.py',
    'client.py',
    'conversation.py',
    'config_flow.py',
    'manifest.json',
    'mobile.py',
    'translations/en.json',
    'translations/ko.json',
  ].map((name) => 'integrations/home-assistant/custom_components/weave_assist/' + name),
];

function packagedGuides(read) {
  return {
    'START-HERE.md': read('docs/WINDOWS.md'),
    'ASSISTANT.ko.md': read('docs/ASSISTANT.ko.md').replaceAll('(../integrations/', '(integrations/'),
    'integrations/home-assistant/README.md': read('integrations/home-assistant/README.md'),
    'integrations/codex/README.ko.md': read('integrations/codex/README.ko.md').replaceAll(
      '(../../docs/ASSISTANT.ko.md)',
      '(../../ASSISTANT.ko.md)'
    ),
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
module.exports = { packagedGuides, media, integrations };
