'use strict';
// Looks like a secret. Better a gap in the material than a key in a prompt.
// Many are known by how they begin or by the name before them, so this has to run
// before a text is cut or shortened. It runs over every text of a record: each
// pattern reads a text once, however it is made.
const HIDDEN = '[가린 값]';
// A key can come out of a diff or a quote, with a mark before each line, and its
// end can be missing.
const PEM =
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:(?:(?!-----BEGIN )[\s\S]){0,20000}?-----END [A-Z ]{0,40}PRIVATE KEY-----|(?:(?:\s|\\[nr]|[->|*#/])*(?:(?:Proc-Type|DEK-Info|Comment): \S+|[A-Za-z0-9+/=]{16,}))+(?:(?:\s|\\[nr]|[->|*#/]){0,9}[A-Za-z0-9+/=]{1,15}(?=\s{0,9}…?\s{0,9}$))?)/g;
const SECRETS = [
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[abposr])[-_][A-Za-z0-9_-]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(?<=:\/\/[^\s:/@]{1,80}:)[^\s@/]{3,}(?=@)/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
  /\beyJ[A-Za-z0-9_-]{10,400}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
];
// The name stays, so that the reader knows what was there.
const NAMED = [
  /(\bBearer\s+["'`*]{0,3})[A-Za-z0-9._~+/=-]{12,}/g,
  /((?:password|passwd|pwd|secret|token|(?:api|access|account|private)[_-]?key|비밀번호|암호)(?:[_-]?key)?["'`*]{0,3}\s*[:=]\s*["'`*]{0,3})[^\s"',;&]{6,}/gi,
  // Said in a sentence. Letters and digits together, so that an ordinary word stays.
  /((?:비밀번호|암호)[은는이가]\s+["'`*]{0,3})(?=[!-~]{0,80}\d)(?=[!-~]{0,80}[A-Za-z])[!-~]{8,}/g,
];
const veil = (text) =>
  NAMED.reduce(
    (t, r) => t.replace(r, '$1' + HIDDEN),
    SECRETS.reduce((t, r) => t.replace(r, HIDDEN), String(text).replace(PEM, HIDDEN))
  );

module.exports = { veil };
