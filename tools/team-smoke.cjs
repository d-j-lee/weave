// Isolated CLI contract check, no code, account credentials or model requests.
// This diagnostic opens empty threads only. Production requires authenticated preflight.
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const assert = require('node:assert/strict');
const { Meter } = require('../src/core/meter.cjs');
const { Team, verifyWorker } = require('../src/core/team.cjs');
const { binaries } = require('../src/core/policy.cjs');
async function probe() {
  const bin = binaries();
  assert(bin.codex, 'Codex CLI is required');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-cli-probe-'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|COMSPEC|PATHEXT)$/i.test(k)
    )
  );
  const ws = {
    bin,
    childFactory: (exe, args, options) =>
      spawn(exe, [...args, '-c', 'cli_auth_credentials_store="file"'], {
        ...options,
        env: { ...env, HOME: home, USERPROFILE: home, CODEX_HOME: home },
      }),
    meters: { codex: new Meter('codex') },
    flight: { clock: Date.now },
    update() {},
  };
  const controller = new AbortController();
  const team = new Team(ws, controller.signal);
  try {
    await assert.rejects(team.start(), /ChatGPT/);
    assert.equal(ws.account.state, 'login');
    const ids = new Set();
    const open = async () => {
      const r = await team.rpc.request(
        'thread/start',
        {
          cwd: team.cwd,
          ephemeral: true,
          modelProvider: 'openai',
          sandbox: 'read-only',
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
        },
        30000
      );
      ids.add(verifyWorker(r, team.cwd));
    };
    for (let i = 0; i < 4; i++) await Promise.all([open(), open()]);
    assert.equal(ids.size, 8);
    console.log(
      'PASS Codex config, signed-out gate and 4 pairs of unique, empty read-only threads. No turn started.'
    );
  } finally {
    team.close();
    fs.rmSync(home, { force: true, recursive: true, maxRetries: 8, retryDelay: 200 });
  }
}
probe().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
