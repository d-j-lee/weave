'use strict';
// Looks like a secret. Better a gap in the material than a key in a prompt.
// Many are known by how they begin or by the name before them, so this has to run
// before a text is cut or shortened.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[abposr])[-_][A-Za-z0-9_-]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/g,
  /(?<=:\/\/[^\s:/@]{1,80}:)[^\s@/]{3,}(?=@)/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
];
const NAMED = /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|비밀번호|암호)["']?\s*[:=]\s*["']?)([^\s"',;&]{6,})/gi;
const veil = (text) => SECRETS.reduce((t, r) => t.replace(r, '[가린 값]'), String(text)).replace(NAMED, '$1[가린 값]');

module.exports = { veil };
