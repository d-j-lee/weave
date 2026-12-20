'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');

// Validate the actual files distributed to readers, before and after packaging.
function checkLinks(paths, pages, read) {
  const linked = new Set();
  let count = 0;
  for (const page of pages) {
    const body = read(page)
      .replace(/^ {0,3}(\x60{3,}|~{3,}).*?\r?\n[\s\S]*?^ {0,3}\1\s*$/gm, '')
      .replace(/<!--[\s\S]*?-->|(\x60+)[^\n]*?\1/g, '');
    const check = (target) => {
      if (/^(?:https?:\/\/|mailto:)/i.test(target)) return;
      const relative = decodeURIComponent(target.split(/[?#]/, 1)[0]);
      if (!relative) return; // This check is for file paths, not generated heading IDs.
      const error = page + ' has an invalid local link to ' + target;
      assert(!/^(?:\/|[a-z][\w+.-]*:)|[\\\x00-\x1f]/i.test(relative), error);
      const key = path.posix.join(path.posix.dirname(page), relative).replace(/\/$/, '');
      assert(paths.has(key), error);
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
module.exports = { checkLinks };
