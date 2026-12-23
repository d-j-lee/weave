'use strict';
// Conversation text can quote web pages and tool output, and this window can
// type into live sessions. So text becomes a small fixed set of nodes: no HTML
// is ever parsed, no image is loaded, and only web links are links.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.Md = api;
})(this, function () {
  const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/;
  // Blanks and the rest of the line by name: a pattern with `.` or `\s` walks back over a long line.
  const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+([^\n]*)$/;
  const RULE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
  const cells = (l) =>
    l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const isRow = (l) => /\|/.test(l);
  // Cell by cell: one pattern for the whole line walks back over its blanks again and again.
  const isBar = (l) => isRow(l) && /^[\s|:-]+$/.test(l) && cells(l).every((c) => /^:?-+:?$/.test(c));

  const DEEP = 12;
  const WIDE = 2000;
  const COLUMNS = 40;
  const ROWS = 2000;
  // Every cell of every table in one text. Past it a table stays text.
  const CELLS = 20000;
  // The words of a heading without the marks that may close it. Walked from the
  // end by hand: a pattern for this costs the square of a long run of spaces.
  function title(text) {
    const blank = (c) => c === ' ' || c === '\t';
    let end = text.length;
    while (end && blank(text[end - 1])) end--;
    let mark = end;
    while (mark && text[mark - 1] === '#') mark--;
    if (mark < end && (!mark || blank(text[mark - 1]))) {
      end = mark;
      while (end && blank(text[end - 1])) end--;
    }
    return text.slice(0, end);
  }
  // The lines of a text as they are drawn. The separators Unicode adds end one too.
  const linesOf = (text) => String(text).replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n');
  function blocks(text, depth = 0, room = { cells: CELLS }) {
    if (depth > DEEP) return [{ t: 'p', text: String(text) }];
    // The two separators Unicode adds end a line here as well: patterns below stop at them.
    const lines = linesOf(text);
    const out = [];
    let i = 0;
    let para = [];
    const flush = () => {
      if (para.length) out.push({ t: 'p', text: para.join('\n') });
      para = [];
    };
    while (i < lines.length) {
      const l = lines[i];
      const fence = l.match(FENCE);
      if (fence) {
        flush();
        const body = [];
        const close = new RegExp('^\\s*' + (fence[2][0] === '`' ? '`' : '~') + '{' + fence[2].length + ',}\\s*$');
        for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i].startsWith(fence[1]) ? lines[i].slice(fence[1].length) : lines[i]);
        i++;
        out.push({ t: 'code', lang: fence[3], text: body.join('\n') });
        continue;
      }
      if (!l.trim()) {
        flush();
        i++;
        continue;
      }
      const head = l.match(/^ {0,3}(#{1,6})[ \t]+(\S.*)$/);
      if (head) {
        flush();
        out.push({ t: 'h', level: head[1].length, text: title(head[2]) });
        i++;
        continue;
      }
      if (RULE.test(l)) {
        flush();
        out.push({ t: 'hr' });
        i++;
        continue;
      }
      // A table is drawn cell by cell: columns times rows. More than a person reads stays text.
      const top = isRow(l) && (lines[i + 1] || '').length <= WIDE && isBar(lines[i + 1] || '') ? cells(l) : null;
      const most = top ? Math.min(ROWS, Math.floor(room.cells / top.length) - 1) : 0;
      if (top && top.length <= COLUMNS && most >= 1) {
        flush();
        const table = { t: 'table', head: top, rows: [] };
        for (i += 2; i < lines.length && table.rows.length < most && isRow(lines[i]) && lines[i].trim(); i++) table.rows.push(cells(lines[i]));
        room.cells -= top.length * (table.rows.length + 1);
        out.push(table);
        continue;
      }
      if (/^\s*>/.test(l)) {
        flush();
        const inner = [];
        for (; i < lines.length && /^\s*>/.test(lines[i]); i++) inner.push(lines[i].replace(/^\s*> ?/, ''));
        out.push({ t: 'quote', blocks: blocks(inner.join('\n'), depth + 1, room) });
        continue;
      }
      if (ITEM.test(l)) {
        flush();
        const [list, next] = items(lines, i, depth + 1, room);
        out.push(list);
        i = next;
        continue;
      }
      para.push(l);
      i++;
    }
    flush();
    return out;
  }
  function items(lines, from, depth, room) {
    const base = lines[from].match(ITEM)[1].length;
    const ordered = /\d/.test(lines[from].match(ITEM)[2]);
    const list = { t: ordered ? 'ol' : 'ul', start: ordered ? parseInt(lines[from].trim(), 10) : undefined, items: [] };
    let i = from;
    while (i < lines.length) {
      const m = lines[i].match(ITEM);
      if (!m || m[1].length !== base || /\d/.test(m[2]) !== ordered) break;
      const inner = [m[3]];
      const indent = base + m[2].length + 1;
      for (i++; i < lines.length; i++) {
        const l = lines[i];
        const blank = !l.trim();
        const depth = l.match(/^\s*/)[0].length;
        if (blank) {
          const next = lines[i + 1] || '';
          if (!next.trim() || next.match(/^\s*/)[0].length <= base) break;
        } else if (depth <= base) break;
        inner.push(l.slice(Math.min(depth, indent)));
      }
      const task = inner[0].match(/^\[([ xX])\]\s+/);
      if (task) inner[0] = inner[0].slice(task[0].length);
      list.items.push({ ...(task ? { done: task[1] !== ' ' } : {}), blocks: blocks(inner.join('\n'), depth, room) });
      while (i < lines.length && !lines[i].trim() && ITEM.test(lines[i + 1] || '') && lines[i + 1].match(ITEM)[1].length === base) i++;
    }
    return [list, Math.max(i, from + 1)];
  }

  // [{ t: text | code | b | i | s | a | ref | br, ... }]
  // Untrusted text must never cost more than its length. Code spans are found
  // in one pass and stand aside as marks while the rest is matched, and every
  // other span has a limit.
  const INLINE = /\*\*([^\s*](?:[\s\S]{0,1500}?[^\s*])?)\*\*|~~([^~]{1,500})~~|(?<![\w*])\*([^\s*](?:[^*\n]{0,500}[^\s*])?)\*(?![\w*])|\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})(?:\s+"[^"]{0,300}")?\)|(https?:\/\/[^\s<>"'`)\]\ue000]{1,2000})|\ue000(\d+)\ue001|\n/g;
  function codes(text) {
    const runs = [...text.matchAll(/`+/g)];
    const next = new Map();
    const closes = new Array(runs.length);
    for (let i = runs.length - 1; i >= 0; i--) {
      const n = runs[i][0].length;
      closes[i] = next.get(n);
      next.set(n, i);
    }
    const spans = [];
    let out = '';
    let at = 0;
    for (let i = 0; i < runs.length; i++) {
      const end = closes[i];
      if (end === undefined) continue;
      const from = runs[i].index + runs[i][0].length;
      out += text.slice(at, runs[i].index) + '\ue000' + spans.length + '\ue001';
      spans.push(text.slice(from, runs[end].index).replace(/^ (.+) $/s, '$1'));
      at = runs[end].index + runs[end][0].length;
      i = end;
    }
    return [out + text.slice(at), spans];
  }
  function inline(text) {
    const source = String(text).replace(/[\ue000\ue001]/g, '');
    if (source.length > 40000) return [{ t: 'text', text: source }];
    const [marked, spans] = codes(source);
    return walk(marked, spans, 0);
  }
  function walk(text, spans, depth) {
    const out = [];
    let at = 0;
    const plain = (s) => s && out.push({ t: 'text', text: s.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, '$1') });
    // A mark inside a plain stretch still shows its code.
    const rest = (s) => {
      let from = 0;
      for (const m of s.matchAll(/\ue000(\d+)\ue001/g)) {
        plain(s.slice(from, m.index));
        out.push({ t: 'code', text: spans[m[1]] });
        from = m.index + m[0].length;
      }
      plain(s.slice(from));
    };
    if (depth > 6) return rest(text), out;
    const deeper = (s) => walk(s, spans, depth + 1);
    for (const m of text.matchAll(INLINE)) {
      rest(text.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[1] !== undefined) out.push({ t: 'b', in: deeper(m[1]) });
      else if (m[2] !== undefined) out.push({ t: 's', in: deeper(m[2]) });
      else if (m[3] !== undefined) out.push({ t: 'i', in: deeper(m[3]) });
      else if (m[4] !== undefined) {
        if (/^https?:\/\//i.test(m[5])) out.push({ t: 'a', href: m[5], in: deeper(m[4]) });
        else out.push({ t: 'ref', text: m[4].replace(/\ue000(\d+)\ue001/g, (_, n) => spans[n]), to: m[5] });
      } else if (m[6] !== undefined) {
        const url = m[6].replace(/[.,;:!?。]+$/, '');
        out.push({ t: 'a', href: url, in: [{ t: 'text', text: url }] });
        plain(m[6].slice(url.length));
      } else if (m[7] !== undefined) out.push({ t: 'code', text: spans[m[7]] });
      else out.push({ t: 'br' });
    }
    rest(text.slice(at));
    return out;
  }

  function el(doc, tag, cls, text) {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function spans(doc, parent, list) {
    for (const s of list) {
      if (s.t === 'text') parent.append(s.text);
      else if (s.t === 'code') parent.append(el(doc, 'code', '', s.text));
      else if (s.t === 'br') parent.append(doc.createElement('br'));
      else if (s.t === 'ref') {
        const node = el(doc, 'span', 'ref', s.text);
        node.title = s.to;
        parent.append(node);
      } else {
        const node = el(doc, s.t === 'a' ? 'a' : s.t);
        if (s.t === 'a') {
          node.href = s.href;
          node.title = s.href;
        }
        spans(doc, node, s.in);
        parent.append(node);
      }
    }
    return parent;
  }
  function render(doc, text) {
    const root = doc.createDocumentFragment();
    build(doc, root, blocks(text));
    return root;
  }
  function build(doc, parent, list) {
    for (const b of list) {
      if (b.t === 'p') parent.append(spans(doc, el(doc, 'p'), inline(b.text)));
      else if (b.t === 'h') parent.append(spans(doc, el(doc, 'h' + Math.min(6, b.level + 2), 'h' + b.level), inline(b.text)));
      else if (b.t === 'hr') parent.append(el(doc, 'hr'));
      else if (b.t === 'code') {
        const pre = el(doc, 'pre', 'code');
        pre.append(el(doc, 'code', '', b.text));
        parent.append(pre);
      } else if (b.t === 'quote') {
        const q = el(doc, 'blockquote');
        build(doc, q, b.blocks);
        parent.append(q);
      } else if (b.t === 'table') {
        const wrap = el(doc, 'div', 'table');
        const table = el(doc, 'table');
        const head = el(doc, 'tr');
        for (const c of b.head) head.append(spans(doc, el(doc, 'th'), inline(c)));
        const thead = el(doc, 'thead');
        thead.append(head);
        const body = el(doc, 'tbody');
        for (const r of b.rows) {
          const tr = el(doc, 'tr');
          for (let i = 0; i < b.head.length; i++) tr.append(spans(doc, el(doc, 'td'), inline(r[i] || '')));
          body.append(tr);
        }
        table.append(thead, body);
        wrap.append(table);
        parent.append(wrap);
      } else {
        const node = el(doc, b.t);
        if (b.start > 1) node.start = b.start;
        for (const item of b.items) {
          const li = el(doc, 'li', item.done === undefined ? '' : 'task');
          if (item.done !== undefined) li.append(el(doc, 'span', 'tick', item.done ? '☑ ' : '☐ '));
          // A one-line item needs no paragraph gap.
          if (item.blocks[0]?.t === 'p') {
            spans(doc, li, inline(item.blocks[0].text));
            build(doc, li, item.blocks.slice(1));
          } else build(doc, li, item.blocks);
          node.append(li);
        }
        parent.append(node);
      }
    }
  }
  // One line of text inside a node that is already there.
  const line = (doc, node, text) => spans(doc, node, inline(text));
  return { blocks, inline, render, line, lines: linesOf };
});
