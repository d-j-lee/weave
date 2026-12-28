'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const map = {
  'assistant.css': 'src/ui/assistant.css',
  'assistant-ui.js': 'src/ui/assistant-ui.js',
  'assistant-dialog.js': 'src/core/assistant-dialog.js',
  'assistant-facts.js': 'src/core/assistant-facts.js',
  'share.js': 'src/core/share.js',
  'handbook.js': 'src/core/handbook.js',
  'handbook-ui.js': 'src/ui/handbook-ui.js',
  'handbook.css': 'src/ui/handbook.css',
  'desk.js': 'src/core/desk.js',
  'desk-ui.js': 'src/ui/desk-ui.js',
  'studio.css': 'src/ui/studio.css',
  'team.js': 'src/ui/team.js',
  'team.css': 'src/ui/team.css',
  'clearance.js': 'src/core/clearance.cjs',
  'decision-trace.js': 'src/core/decision-trace.js',
  'decision-path.js': 'src/core/decision-path.js',
  'routing.js': 'src/ui/routing.js',
  'subscriptions.js': 'src/ui/subscriptions.js',
  'subscriptions.css': 'src/ui/subscriptions.css',
  'routing.css': 'src/ui/routing.css',
  'adapt.js': 'src/core/adapt.js',
  'learning.js': 'src/ui/learning.js',
  'learning.css': 'src/ui/learning.css',
  'runway.js': 'src/core/runway.js',
  'continuity.js': 'src/ui/continuity.js',
  'director.js': 'src/core/director.js',
  'mission.js': 'src/core/mission.js',
  'intervention.js': 'src/core/intervention.js',
  'director-engine.js': 'src/core/director-engine.js',
  'meter.js': 'src/core/meter.cjs',
  'preview-meter.js': 'src/ui/preview-meter.js',
  'preview-turns.js': 'src/ui/preview-turns.js',
  'director-demo.js': 'src/ui/director-demo.js',
  'mission-ui.js': 'src/ui/mission-ui.js',
  'intervention-ui.js': 'src/ui/intervention-ui.js',
  'director-ui.js': 'src/ui/director-ui.js',
  'director.css': 'src/ui/director.css',
  'evidence.js': 'src/core/evidence.js',
  'trace-ui.js': 'src/ui/trace-ui.js',
  'evidence-ui.js': 'src/ui/evidence-ui.js',
  'evidence.css': 'src/ui/evidence.css',
  'autopilot.js': 'src/ui/autopilot.js',
  'autopilot.css': 'src/ui/autopilot.css',
  'focus.js': 'src/core/focus.js',
  'workspace.js': 'src/ui/workspace.js',
  'workspace.css': 'src/ui/workspace.css',
  'oversight.js': 'src/core/oversight.js',
  'verify.js': 'src/ui/verify.js',
  'verify.css': 'src/ui/verify.css',
  'criteria.js': 'src/core/criteria.js',
  'criteria-ui.js': 'src/ui/criteria-ui.js',
  'handoff.js': 'src/core/handoff.js',
  'story.js': 'src/core/story.js',
  'desk.css': 'src/ui/desk.css',
  'work.css': 'src/ui/work.css',
  'sessions.css': 'src/ui/sessions.css',
  'sessions.js': 'src/ui/sessions.js',
  'seat.js': 'src/ui/seat.js',
  'tablet.js': 'src/ui/tablet.js',
  'tablet.css': 'src/ui/tablet.css',
  'terminal-look.js': 'src/ui/terminal-look.js',
  'rail.js': 'src/ui/rail.js',
  'press.js': 'src/ui/press.js',
  'work.js': 'src/ui/work.js',
  'worklist.js': 'src/core/worklist.js',
  'return-window.js': 'src/core/return-window.js',
  'terminal.js': 'node_modules/@xterm/xterm/lib/xterm.js',
  'terminal.css': 'node_modules/@xterm/xterm/css/xterm.css',
  'fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
  'lens.js': 'src/core/lens.js',
  'monitor.js': 'src/ui/monitor.js',
  'monitor.css': 'src/ui/monitor.css',
  'flow.js': 'src/core/flow.js',
  'board.js': 'src/ui/board.js',
  'board.css': 'src/ui/board.css',
  'scenario.js': 'src/ui/scenario.js',
  'app.js': 'src/ui/app.js',
  'demo.js': 'src/ui/demo.js',
  'app.css': 'src/ui/app.css',
};
let html = read('src/ui/index.html').replace("script-src 'self'", "script-src 'unsafe-inline'");
for (const [file, p] of Object.entries(map)) {
  const js = file.endsWith('.js');
  const old = js
    ? '<script src="' + file + '"></script>'
    : '<link rel="stylesheet" href="' + file + '" />';
  if (!html.includes(old)) throw Error('Missing asset: ' + file);
  const code = read(p).replace(/\/\/# sourceMappingURL=.*$/gm, '');
  html = html.replace(old, () =>
    js
      ? '<script>' + code.replace(/<\/script/gi, '<\\/script') + '\n</script>'
      : '<style>' + code + '</style>'
  );
}
html = html.replace(
  '</body>',
  () =>
    ['xterm', 'addon-fit']
      .map(
        (pkg) =>
          '<!-- ' + read('node_modules/@xterm/' + pkg + '/LICENSE').replaceAll('--', '- -') + ' -->'
      )
      .join('\n') + '</body>'
);
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const tablet = process.argv.includes('--tablet');
if (tablet) html = html.replace('<body>', '<body data-tablet-preview>');
const name = tablet ? 'Weave-Tablet.html' : 'Weave-Preview.html';
fs.writeFileSync(path.join(root, 'dist', name), html);
