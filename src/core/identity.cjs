'use strict';

// Main process only. Keep the CLI's raw account response out of IPC, logs and
// project history. Only an object returned by a successful probe can be matched.
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { check } = require('./policy.cjs');

const salt = randomBytes(32);
const identities = new WeakMap();
// An otherwise valid login may be outside this project's configured domain.
// It can invalidate another estimate but is never a grant or a record key.
const observations = new WeakMap();
// Keep account material inside the host. A challenge answer can be persisted
// only inside the matching encrypted record. Live approval still uses same().
const recordKeys = new WeakMap();
const personal = new Set(['gmail.com', 'googlemail.com']);
const plans = new Set(['pro', 'max', 'ultra', 'team', 'enterprise']);
// An organization plan is managed and billed by its organization, whatever the
// sign-in address. A Gmail login on such a plan is not a personal account.
const organizationPlans = new Set(['team', 'enterprise']);
const unknown = (reason) => Object.freeze({ kind: 'unknown', reason });
const maxBuffer = 32 * 1024;

function validDomain(value) {
  return (
    value.length <= 253 &&
    /^[a-z0-9.-]+$/i.test(value) &&
    value.includes('.') &&
    /[a-z]/i.test(value.split('.').at(-1)) &&
    value.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
  );
}
function normalizeDomain(raw) {
  const error = '회사 이메일의 도메인만 입력하세요. Gmail과 Googlemail은 개인 계정입니다.';
  check(typeof raw === 'string', error);
  const value = raw.trim();
  if (!value) return '';
  check(validDomain(value) && !personal.has(value.toLowerCase()), error);
  return value.toLowerCase();
}

const local = (value) =>
  typeof value === 'string' &&
  !/[\x00-\x1f\x7f]/.test(value) &&
  !/^[\\/]{2}/.test(value) &&
  (process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(value) : path.isAbsolute(value));

// Do not let a second credential source determine the account after the user
// has selected a directory. Key matching is case-insensitive on Windows.
const override =
  /^(?:ANTHROPIC_(?:.*(?:KEY|TOKEN|PROFILE|CONFIG_DIR|BASE_URL|CREDENTIAL|HEADERS|AUTH).*|.*PROVIDER.*)|CLAUDE_GATEWAY_.*|CLAUDE_CODE_(?:USE_(?:BEDROCK|VERTEX|FOUNDRY|MANTLE|ANTHROPIC_.*)|OAUTH_.*|(?:[A-Z0-9]+_)*(?:TOKEN|API_KEY)(?:_.*)?|CLIENT_KEY.*))$/i;
const exclude =
  /^(?:ANTHROPIC_.*|OPENAI_.*|CODEX_.*|AWS_BEARER_TOKEN_BEDROCK|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_PATH)$/i;
function workerEnv(base = process.env, profile = '') {
  const env = {};
  const configError = 'Claude 설정 폴더의 로컬 절대 경로를 확인하세요.';
  let inherited;
  for (const key of Object.keys(base)) {
    if (override.test(key) || exclude.test(key)) continue;
    if (key.toUpperCase() === 'CLAUDE_CONFIG_DIR') {
      if (profile === '') {
        check(inherited === undefined, configError);
        inherited = base[key];
      }
    } else env[key] = base[key];
  }
  const dir = profile === '' ? (inherited ?? '') : profile;
  if (dir !== '') {
    check(local(dir), configError);
    env.CLAUDE_CONFIG_DIR = dir;
  }
  return env;
}

function classify(raw, company, profile) {
  let status;
  try {
    if (!Buffer.isBuffer(raw) || raw.length > maxBuffer) return unknown('invalid');
    status = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return unknown('invalid');
  }
  if (status?.loggedIn === false) return unknown('signedOut');
  if (status?.loggedIn !== true) return unknown('invalid');
  const {
    authMethod,
    apiProvider,
    apiKeySource,
    subscriptionType,
    email,
    orgId,
    accountId,
    loginExpiresAt,
  } = status;
  if (
    authMethod !== 'claude.ai' ||
    apiProvider !== 'firstParty' ||
    apiKeySource != null ||
    !plans.has(subscriptionType)
  )
    return unknown('credentials');
  if (loginExpiresAt != null) {
    const until = typeof loginExpiresAt === 'string' ? Date.parse(loginExpiresAt) : loginExpiresAt;
    if (!Number.isFinite(until) || until <= Date.now()) return unknown('credentials');
  }
  const config = status.configDirectory;
  if ((config != null && !local(config)) || (profile && (!config || path.relative(profile, config))))
    return unknown('profile');
  if (
    typeof email !== 'string' ||
    email.length > 254 ||
    !/^[a-z0-9!#$%&'*+/=?^_\x60{|}~.-]{1,64}@[^@]+$/i.test(email) ||
    [orgId, accountId].some((id) => id != null && (typeof id !== 'string' || !id || id.length > 256))
  )
    return unknown('invalid');
  const [user, site] = email.split('@');
  if (user.startsWith('.') || user.endsWith('.') || user.includes('..') || !validDomain(site))
    return unknown('invalid');
  const domain = site.toLowerCase();
  const result = personal.has(domain)
    ? organizationPlans.has(subscriptionType)
      ? unknown('organization')
      : Object.freeze({ kind: 'personal', reason: 'gmail' })
    : domain === company
      ? Object.freeze({ kind: 'company', reason: 'domain' })
      : unknown('unmatched');
  // Peers already share a resolved config path. Selecting that path explicitly
  // in just one project does not mean that its login changed.
  observations.set(
    result,
    createHmac('sha256', salt)
      .update(JSON.stringify(['profile', user, domain, orgId, accountId, subscriptionType]))
      .digest('hex')
  );
  if (result.kind === 'unknown') return result;
  recordKeys.set(
    result,
    createHash('sha256')
      .update(
        JSON.stringify(['weave:claude:owner:v1', user, domain, orgId, accountId, config, profile])
      )
      .digest()
  );
  identities.set(
    result,
    createHmac('sha256', salt)
      .update(JSON.stringify([user, domain, orgId, accountId, subscriptionType, config, profile]))
      .digest('hex')
  );
  return result;
}

function contradicts(actor, observation) {
  if (!observations.has(actor)) return undefined;
  return observations.get(actor) !== observations.get(observation);
}

function same(before, after) {
  return identities.has(before) && identities.get(before) === identities.get(after);
}

function recordProof(actor, challenge) {
  const key = recordKeys.get(actor);
  if (!key || !/^weave:record:v1:[a-f0-9]{64}:[a-f0-9]{32}$/.test(challenge)) return null;
  return createHmac('sha256', key).update(challenge).digest('hex');
}

function restrictedEnv(base) {
  // Only the account location and OS runtime settings are needed. Do not
  // forward project paths, developer secrets or logging destinations.
  const runtime =
    /^(?:CLAUDE_CONFIG_DIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|XDG_CONFIG_HOME|XDG_DATA_HOME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|WINDIR|SYSTEMROOT|PATH|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL|CLAUDE_CODE_GIT_BASH_PATH)$/i;
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => runtime.test(key)));
  env.CLAUDE_CODE_RESTRICTED = '1';
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return env;
}

async function probe(exe, domain = '', profile = '') {
  if (!local(exe) || (process.platform === 'win32' && !/\.exe$/i.test(exe)))
    return unknown('unavailable');
  let company, base;
  try {
    company = normalizeDomain(domain);
  } catch {
    return unknown('invalid');
  }
  try {
    // Without a pinned profile, other CLI entry points may honor a conflicting
    // environment credential. Never label that combination as a known account.
    if (profile === '' && Object.keys(process.env).some((key) => override.test(key)))
      return unknown('credentials');
    base = workerEnv(process.env, profile);
  } catch {
    return unknown('profile');
  }
  const env = restrictedEnv(base);
  let cwd;
  try {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'weave-status-'));
    return await new Promise((resolve) => {
      const child = cp.execFile(
        exe,
        ['auth', 'status'],
        {
          env,
          cwd,
          encoding: 'buffer',
          timeout: 8000,
          killSignal: 'SIGKILL',
          maxBuffer,
          windowsHide: true,
          shell: false,
        },
        (err, stdout) => {
          if (err) return resolve(unknown(err.code === 1 ? 'signedOut' : 'unavailable'));
          try {
            resolve(classify(stdout, company, env.CLAUDE_CONFIG_DIR));
          } catch {
            resolve(unknown('invalid'));
          }
        }
      );
      child.stdin?.end();
    });
  } catch {
    return unknown('unavailable');
  } finally {
    // Removal normally finishes at once. A Windows sharing delay retries in the
    // background instead of holding the account result.
    if (cwd)
      await fs.rm(cwd, { force: true, recursive: true }).catch(() => {
        fs.rm(cwd, { force: true, recursive: true, maxRetries: 3 }).catch(() => {});
      });
  }
}
module.exports = { probe, same, contradicts, recordProof, normalizeDomain, workerEnv, restrictedEnv };
