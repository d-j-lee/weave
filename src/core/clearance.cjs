'use strict';

// Local tripwire for a separately approved public unit. A clean result cannot
// establish that business logic is public. Never return a match, path or excerpt.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(require('./policy.cjs').check, require('./identity.cjs').normalizeDomain);
  else
    root.WeaveClearance = build(
      (ok, message) => {
        if (!ok) throw Error(message);
      },
      (value) => value.trim().toLowerCase()
    );
})(globalThis, function (check, normalizeDomain) {
  const invalid = '공개 지시와 공유할 파일의 형식 또는 크기를 확인하세요.';
  const stop = (reason) =>
    '개인 Codex 전송 차단 · ' + reason + ' 신호를 확인했습니다. 공유 범위를 다시 선택하세요.';

  const hidden =
    /[\p{Bidi_Control}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u00ad\u200b-\u200d\u2060\ufeff]/u;
  const sensitivePath =
    /(?:^|[\/._ -])(?:prod(?:uction)?|internal|private|confidential|secrets?|credentials?|passwords?|tokens?|keyring|api[._ -]?key|payroll|customers?|personnel|pii|kyc|env|id_rsa|id_ed25519)(?=$|[\/._ -])|고객|사내|급여|인사정보|개인정보|비밀번호|운영서버|영업비밀/i;

  // Keep repeats disjoint, anchored to a marker, or explicitly bounded. Do not run project- or
  // user-supplied expressions against the selected source.
  const confidential = [
    /\b(?:confidential|proprietary|classified|nda|internal[ _-](?:use|only)|trade[ _-]secret|do not (?:distribute|share))\b/,
    /사외비|대외비|기밀|내부[ _-]?(?:전용|사용|자료|문서|정보|용)|사내[ _-]?(?:전용|자료|문서|정보|용)|(?:사외|외부)[ _-]?(?:반출|전송|공개|공유|유출|배포)[ _-]?금지/,
  ];

  const credentials = [
    /-----begin (?:[a-z0-9-]+ )?private key-----/,
    /(?:^|[^a-z0-9])(?:api[._-]?key|access[._-]?key(?:[._-]?id)?|(?:access|api|auth|jwt|refresh|id|session)[._-]?token|(?:api|client)[._-]?secret|secret(?:[._-]?(?:access[._-]?)?key)?|private[._-]?key|(?:db[._-]?)?password|passwd|pwd|token|비밀번호|암호)["']?\s*[:=]\s*[^\s=]/,
    /(?:^|[^a-z0-9])(?:authorization|(?:set-)?cookie|x-api-key)["']?\s*[:=]\s*[^\s=]|\bbearer\s+[a-z0-9._~-]{4}/,
    /\b(?:sk-(?:ant-|proj-)?[a-z0-9_-]{12}|gh[pousr]_[a-z0-9]{12}|github_pat_[a-z0-9_]{12}|xox[abeprs]-[a-z0-9-]{12}|xapp-\d-[a-z0-9]{10}|(?:akia|asia)[a-z0-9]{16}|aiza[a-z0-9_-]{32}|[rs]k_(?:live|test)_[a-z0-9]{12}|whsec_[a-z0-9+/]{24}|gl(?:pat|ptt|dt|rt|cbt)-[a-z0-9_-]{20}|npm_[a-z0-9]{36})/,
    // A webhook address is itself the credential that lets anyone post. JSON may escape its slashes.
    /\bhooks\.slack\.com\\?\/(?:services|workflows|triggers)\\?\/[a-z0-9]|\bdiscord(?:app)?\.com\\?\/api\\?\/(?:v\d{1,3}\\?\/)?webhooks\\?\/\d/,
    /\beyj[a-z0-9_-]{4,512}\.[a-z0-9_-]+\.[a-z0-9_-]+/,
    /\b(?:jdbc:|(?:postgres(?:ql)?|mysql|mariadb|mssql|sqlserver|oracle|mongodb(?:\+srv)?|rediss?|amqps?|sftp):\/\/)/,
    /\b[a-z][a-z0-9+.-]{0,16}:\/\/[^\s/@]+@|\b(?:server|data source)\s*=\s*[^;\r\n]{1,255};\s*(?:database|initial catalog|user id|uid)\s*=/,
  ];

  // Private Claude may work on company material. Reuse only the credential
  // tripwire there, without applying public Codex disclosure rules.
  function hasCredential(value) {
    const text = value.normalize('NFKC').toLowerCase();
    return credentials.some((r) => r.test(text));
  }

  // A user can edit and retry a rejected note. Never silently replace it
  // with the redaction used for generated events and older journal entries.
  function noteText(value) {
    check(
      typeof value === 'string' && value.length <= 800 && value.isWellFormed() && !value.includes('\0'),
      '판단 기록은 올바른 문자로 800자 이내로 입력하세요.'
    );
    const message = value.trim();
    check(message, '기록할 내용을 입력하세요.');
    check(!hasCredential(message), '인증 정보로 보이는 내용을 제외한 뒤 다시 저장하세요.');
    return message;
  }

  const personalData = [
    // A version after the at-sign (name@4.17.21, name@4.1.100.final) is a package spec, and a
    // domain needs a label that starts with a letter. Labels cannot contain a dot, so each
    // repeat ends at a fixed position.
    /[\p{L}\p{N}._%+'-]@(?!\d+\.\d)(?:[\p{L}\p{N}][\p{L}\p{N}-]{0,62}\.){1,8}\p{L}[\p{L}\p{N}-]/u,
    /주민[ _-]?등록[ _-]?번호|주민번호|개인[ _-]?정보|고객[ _-]?(?:명|정보|전화|번호|주소)|계좌[ _-]?번호|카드[ _-]?번호/,
    /(?<!\d)\d{6}[- ]\d{7}(?!\d)|(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}(?!\d)/,
    /(?<!\d)(?:0|\+82[ .-]?(?:\(0\))?)(?:1[016789]|2|[3-6][1-5]|70)[ .-]?\d{3,4}[ .-]?\d{4}(?!\d)/,
    /(?<!\d)\+[1-9]\d{0,2}(?:[ .-]?\d){8,12}(?!\d)|(?<!\d)(?:\(\d{3}\) ?|\d{3}[-.])\d{3}[-.]\d{4}(?!\d)/,
  ];

  const nonpublic = [
    /\blocalhost\b|\b(?:intranet|corpnet)\b|\.(?:internal|lan|local|corp|intranet|localdomain|home\.arpa)\b/,
    /\bhttps?:\/\/[a-z][a-z0-9-]{0,62}(?=[:/?#\s'"\x60]|$)/,
    /(?<![\d.])0\.0\.0\.0(?![\d.])/,
    /(?<![\d.])(?:(?:10|127)\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(?:\.\d{1,3}){2}(?![\d.])/,
    /(?<![\da-f:])(?:::1|(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):[\da-f:]{0,35}:[\da-f:]{0,35})(?![\da-f:])/,
  ];

  function includesDomain(text, domain) {
    if (!domain) return false;
    for (let i = text.indexOf(domain); i >= 0; i = text.indexOf(domain, i + 1)) {
      if (!/[a-z0-9-]/.test(text[i - 1] || '') && !/[a-z0-9-]/.test(text[i + domain.length] || ''))
        return true;
    }
    return false;
  }

  function inspect(value, domain, path = false) {
    check(value.isWellFormed() && !hidden.test(value), stop('숨김 문자 또는 방향 제어'));
    // Check the original markers too. Normalization can compose combining
    // accents with an ASCII letter at the end of a protected domain.
    const plain = value
      .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[。｡]/g, '.');
    inspectPlain(plain, domain, path);
    const normalized = plain.normalize('NFKC');
    if (normalized !== plain) inspectPlain(normalized, domain, path);
  }

  function inspectPlain(plain, domain, path) {
    if (path) {
      check(!/(?:^|\/)\.{1,2}(?:\/|$)|[\\:\r\n]|^\//.test(plain), invalid);
      check(!sensitivePath.test(plain.replace(/([a-z\d])([A-Z])/g, '$1-$2')), stop('민감한 파일명'));
    }
    const text = plain.toLowerCase();
    check(!includesDomain(text, domain), stop('회사 도메인'));
    check(!confidential.some((r) => r.test(text)), stop('비공개 표시'));
    check(!credentials.some((r) => r.test(text)), stop('인증 또는 연결 정보'));
    check(!personalData.some((r) => r.test(text)), stop('개인정보'));
    check(!nonpublic.some((r) => r.test(text)), stop('내부 네트워크'));
  }

  function checkUnit(unit) {
    check(unit && typeof unit === 'object', invalid);
    const { brief, files, domain = '' } = unit;
    check(typeof domain === 'string' && domain.length <= 253, invalid);
    const company = normalizeDomain(domain);
    check(typeof brief === 'string' && brief.length <= 600 && brief.trim(), invalid);
    check(Array.isArray(files) && files.length >= 1 && files.length <= 8, invalid);
    inspect(brief, company);
    let total = 0;
    for (const file of files) {
      check(
        file && typeof file.name === 'string' && file.name.length <= 200 && file.name.trim(),
        invalid
      );
      check(typeof file.content === 'string' && file.content.length <= 65536, invalid);
      const bytes = new TextEncoder().encode(file.content).length;
      total += bytes;
      check(bytes <= 65536 && total <= 98304, invalid);
      inspect(file.name, company, true);
      inspect(file.content, company);
    }
  }

  // Inspect strings before serialization, including rework, generated plans and
  // edits. Scan only the final projected fields, never the private coordinator context.
  function checkPayload(payload, domain = '') {
    const company = normalizeDomain(domain);
    const walk = (value) => {
      if (typeof value === 'string') inspect(value, company);
      else if (value && typeof value === 'object') for (const part of Object.values(value)) walk(part);
    };
    walk(payload);
  }
  return { checkUnit, checkPayload, hasCredential, noteText };
});
