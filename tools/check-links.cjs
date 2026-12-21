'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

// Heading IDs as GitHub renders them: the visible text in lower case, punctuation
// dropped, spaces as hyphens and a numeric suffix for repeats. Explicit ids count too.
function anchors(source) {
  const ids = new Set(),
    seen = new Map();
  const body = source
    .replace(/^ {0,3}(\x60{3,}|~{3,}).*?\r?\n[\s\S]*?^ {0,3}\1\s*$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  for (const [, heading] of body.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    const text = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]*>/g, '')
      .replace(/[*\x60~]/g, '');
    const base = text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .replace(/ /g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    ids.add(n ? base + '-' + n : base);
  }
  for (const m of body.matchAll(/<[a-z][^>]*\s(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi))
    ids.add(m[1] ?? m[2]);
  return ids;
}

// Validate the actual files distributed to readers, before and after packaging.
function checkLinks(paths, pages, read) {
  const linked = new Set();
  const targets = new Map();
  const idsOf = (page) => {
    if (!targets.has(page)) targets.set(page, anchors(read(page)));
    return targets.get(page);
  };
  let count = 0;
  for (const page of pages) {
    const body = read(page)
      .replace(/^ {0,3}(\x60{3,}|~{3,}).*?\r?\n[\s\S]*?^ {0,3}\1\s*$/gm, '')
      .replace(/<!--[\s\S]*?-->|(\x60+)[^\n]*?\1/g, '');
    const check = (target) => {
      if (/^(?:https?:\/\/|mailto:)/i.test(target)) return;
      const relative = decodeURIComponent(target.split(/[?#]/, 1)[0]);
      const hash = target.indexOf('#');
      const fragment = hash < 0 ? '' : decodeURIComponent(target.slice(hash + 1));
      const error = page + ' has an invalid local link to ' + target;
      if (!relative) {
        assert(!fragment || idsOf(page).has(fragment), error);
        return;
      }
      assert(!/^(?:\/|[a-z][\w+.-]*:)|[\\\x00-\x1f]/i.test(relative), error);
      const key = path.posix.join(path.posix.dirname(page), relative).replace(/\/$/, '');
      assert(paths.has(key), error);
      // A section link must still reach its heading after the heading is renamed.
      if (fragment && /\.md$/i.test(key)) assert(idsOf(key).has(fragment), error);
      if (page === 'README.md') linked.add(key);
      count++;
    };
    // Inline links (including linked badges), reference definitions and HTML images.
    const links = /(?:\]\(\s*|^ {0,3}\[[^\]\n]+\]:\s*)(?:<([^>\n]+)>|((?:[^\s()]|\([^()\s]*\))+))/gm;
    for (const m of body.matchAll(links)) check(m[1] || m[2]);
    for (const [tag] of body.matchAll(/<(?:a|img|source)\b[^>]*>/gi)) {
      for (const m of tag.matchAll(/\s(href|src|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
        const value = m[2] ?? m[3] ?? m[4];
        if (m[1].toLowerCase() === 'srcset') {
          for (const entry of value.split(',')) check(entry.trim().split(/\s+/)[0]);
        } else check(value);
      }
    }
  }
  return { linked, count };
}
module.exports = { checkLinks, anchors };
