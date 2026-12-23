'use strict';
// Reads the prompt Claude Code has open from the visible terminal lines, and
// tells whether it is the one a card shows. The conversation above a prompt can
// hold the same command, so nothing outside the prompt's own box counts:
//
//   ────────────────  a full rule
//    Bash command     title, then what it is about
//   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
//    the whole text   exactly what would run or change
//   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
//    Do you want to proceed?
//    ❯ 1. Yes
//      2. No
//
// Any other shape reads as null, and then only the terminal can answer.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.Prompt = api;
})(this, function () {
  // Letters only, for text that was already checked piece by piece.
  const bare = (raw) => String(raw).replace(/[\s\x00-\x1f│\u200b-\u200d\ufe00-\ufe0f]/g, '');
  const rule = (line) => /^\s*[─▔]{20,}\s*$/.test(line);
  const dashes = (line) => /^\s*╌{20,}\s*$/.test(line);
  const option = (line) => {
    const m = line.match(/^ {0,4}(❯?) {0,4}(\d{1,2})\. ?(?:\[([ ✔✓xX])\] ?)?(.*)$/);
    return m && { on: !!m[1], n: Number(m[2]), set: m[3] === undefined ? undefined : m[3].trim() !== '', text: m[4].trim(), at: line.search(/\d/) };
  };
  const tidy = (text) => String(text).replace(/\r\n?/g, '\n').replace(/[\u200b-\u200d\ufe00-\ufe0f]/g, '');
  const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\ufffd]|[\ud83c-\ud83e]/;
  const cells = (text) => [...text].reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);

  // The screen lines say exactly this text. Every character counts, spaces too,
  // except where the terminal had to break a line. A break is a new line in the
  // text unless the next word really had no room.
  function drawn(lines, text, width) {
    const t = tidy(text).trim();
    if (!t || /[\x00-\x08\x0b-\x1f\x7f]/.test(t)) return false;
    let at = 0;
    let above = null;
    let blank = 0;
    for (const raw of lines) {
      let row = tidy(raw).trimEnd();
      if (!row.trim()) {
        if (above !== null) blank++;
        continue;
      }
      const lead = row.match(/^\s*/)[0];
      row = row.slice(lead.length);
      if (above !== null) {
        const space = t.slice(at).match(/^\s*/)[0];
        const rows = space.split('\n').length - 1;
        const word = row.match(/^\S+/)[0];
        const room = cells(above) + 1 + cells(word) < width - 8;
        if (rows !== (rows || blank || room ? blank + 1 : 0)) return false;
        // What stands before the next word is kept: an indent, or the one space
        // that the break fell on.
        const kept = rows ? space.slice(space.lastIndexOf('\n') + 1) : space;
        if (kept.includes('\t') ? !lead : kept !== lead && !(kept === ' ' && !lead && !rows)) return false;
        // Without any space only a word longer than the line is broken.
        if (!space && cells(t.slice(0, at).match(/\S*$/)[0] + t.slice(at).match(/^\S*/)[0]) < width - 8) return false;
        at += space.length;
      }
      for (let k = 0; k < row.length; k++) {
        if (t[at] === '\t' && row[k] === ' ') {
          while (row[k + 1] === ' ') k++;
          while (/[\t ]/.test(t[at + 1] || '')) at++;
        } else if (row[k] !== t[at]) return false;
        at++;
      }
      above = lead + row;
      blank = 0;
    }
    return at === t.length;
  }

  // One question with several picks has no page to look them over. A line below
  // its options gives the answer, and the cursor can stand there.
  const submit = (line) => /^\s*❯\s+Submit\s*$/.test(line);
  // { title, about, body, above, asks, options, width } or null. `foot`: only
  // while the cursor stands on that line below the options.
  function read(lines, foot = false) {
    if (!Array.isArray(lines)) return null;
    const at = (l) => (foot ? submit(l) : option(l)?.on);
    let top = -1;
    // The session's own name rule can stand below the prompt, so the box is the
    // last rule with options under it.
    for (let i = lines.length - 1; i >= 0 && top < 0; i--) if (rule(lines[i]) && lines.slice(i + 1).some(at)) top = i;
    if (top < 0) return null;
    const inside = lines.slice(top + 1);
    const cuts = inside.flatMap((l, i) => (dashes(l) ? [i] : []));
    const from = cuts.length ? cuts.at(-1) + 1 : 0;
    const rest = inside.slice(from);
    const options = [];
    let first = -1;
    rest.forEach((l, i) => {
      const o = option(l);
      // Numbers stand in one column. A description can start with one too.
      if (!o || o.n !== options.length + 1 || (options.length && o.at !== options[0].at)) return;
      if (!options.length) first = i;
      options.push({ ...o, row: i });
    });
    // All of an option's own words, where they go on below its first line.
    options.forEach((o, i) => {
      const more = rest.slice(o.row + 1, options[i + 1]?.row ?? rest.length);
      const end = more.findIndex((l) => !l.trim());
      const own = more.slice(0, end < 0 ? more.length : end);
      o.full = [o.text, ...own].join('');
      o.more = own.map((l) => l.trim()).join(' ');
      // Words behind an empty line would go unseen. Below the last option stand hints.
      if (options[i + 1] && end >= 0 && more.slice(end).some((l) => l.trim())) o.lost = true;
    });
    if (first < 0 || options.filter((o) => o.on).length !== (foot ? 0 : 1)) return null;
    // A list with numbers in the question itself would be taken for the choices.
    const taken = new Set(options.map((o) => o.row));
    const stray = rest.some((l, i) => !taken.has(i) && option(l)?.at === options[0].at);
    const height = inside.findLastIndex((l) => l.trim()) + 2;
    const head = cuts.length > 1 ? inside.slice(0, cuts[0]).filter((l) => l.trim()) : [];
    const above = rest.slice(0, first);
    return {
      title: (head[0] || '').trim(),
      about: head.slice(1).map((l) => l.trim()).join(' '),
      body: cuts.length > 1 ? inside.slice(cuts[0] + 1, cuts.at(-1)) : null,
      above,
      asks: above.filter((l) => l.trim()).join('\n'),
      options,
      width: lines[top].trim().length,
      // How much of the window it takes, to know how far it can grow.
      rows: lines.length,
      height,
      stray,
      foot,
    };
  }

  // Numbered lines of a file, by the width of the number column. The console
  // drops spaces at the end, so an empty line is its number alone.
  function numbered(body, signs) {
    const rows = [];
    const column = body.find((l) => l.trim())?.match(/^ *\d+/)?.[0].length;
    if (!column) return null;
    for (const l of body) {
      const n = l.slice(0, column);
      if (/^ *\d+$/.test(n)) rows.push({ n: Number(n), sign: signs ? l[column + 1] || ' ' : ' ', parts: [l.slice(column + (signs ? 2 : 1)).trimEnd()] });
      else if (!n.trim() && l.trim() && rows.length) rows.at(-1).parts.push(l.slice(column + (signs ? 2 : 1)).trimEnd());
      else if (l.trim()) return null;
    }
    return rows;
  }
  const ends = (text) => tidy(text).replace(/[ \t]+$/gm, '');

  // Exactly the text the person sees on the card, all of it.
  function permission(ask, box) {
    // Refusing with a reason turns the last line into `No, <the reason>`.
    if (!box?.body || !box.options.some((o) => o.text === 'Yes') || !/^No(?:, .*)?$/.test(box.options.at(-1).text)) return false;
    const asks = box.asks.split('\n').at(-1).trim();
    if (ask.tool === 'Bash' || ask.tool === 'PowerShell')
      return new RegExp('^' + ask.tool + ' command').test(box.title) && asks === 'Do you want to proceed?' && drawn(box.body.map((l) => l.replace(/^ (?:│ ?)?/, '')), ask.body, box.width);
    if (!ask.file || !(ask.edit || ask.tool === 'Write')) return false;
    // A word of warning, such as places the diff leaves out, is for the
    // terminal, where all of it can be seen.
    if (notes(box)) return false;
    // The path is shown from the session's folder, up and out of it too.
    const path = (p) => String(p).trim().replace(/\//g, '\\').toLowerCase();
    const full = path(ask.file);
    const shown = path(box.about);
    if (!shown || (shown !== full && from(path(ask.cwd || ''), shown) !== full)) return false;
    const name = ask.file.split(/[\\/]/).at(-1);
    if (!ask.edit) return /^Create file/.test(box.title) && asks === 'Do you want to create ' + name + '?' && content(box, ask.body);
    return /^Edit file/.test(box.title) && asks === 'Do you want to make this edit to ' + name + '?' && change(box.body, ask.edit, (ask.rest || []).some(([k, v]) => k === 'replace_all' && v === 'true'));
  }
  function from(folder, relative) {
    const parts = folder.replace(/\\+$/, '').split('\\');
    for (const part of relative.split('\\')) part === '..' ? parts.pop() : part !== '.' && parts.push(part);
    return parts.join('\\');
  }
  // A new file: line by line, every one of them.
  function content(box, text) {
    const rows = numbered(box.body, false);
    const want = ends(text).replace(/\n+$/, '').split('\n');
    while (rows?.length > 1 && !rows.at(-1).parts.join('')) rows.pop();
    if (!rows || !want.join('') || rows.length !== want.length) return false;
    const room = box.width - box.body.find((l) => l.trim()).match(/^ *\d+/)[0].length - 2;
    return rows.every((r, i) => r.n === i + 1 && packed(r.parts, want[i], room));
  }
  // A file's line is cut at the edge, in the middle of a word too. Only a space
  // that fell on the edge is not drawn.
  function packed(parts, text, room) {
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return false;
    let at = 0;
    for (const [i, part] of parts.entries()) {
      for (let k = 0; k < part.length; k++) {
        if (text[at] === '\t' && part[k] === ' ') {
          while (part[k + 1] === ' ') k++;
          while (/[\t ]/.test(text[at + 1] || '')) at++;
        } else if (part[k] !== text[at]) return false;
        at++;
      }
      if (i === parts.length - 1) break;
      const left = room - cells(part);
      const spaces = text.slice(at).match(/^ */)[0].length;
      // One cell also stays free before a letter that needs two.
      const lost = Math.min(spaces, left);
      if (left < 0 || left - lost > 1 || (left - lost === 1 && !WIDE.test(text[at + lost]))) return false;
      at += lost;
    }
    return at === text.length;
  }
  // The shown text before the change, changed by this edit, is exactly the shown
  // text after it.
  function change(body, edit, every) {
    const rows = numbered(body, true);
    if (!rows || rows.some((r) => r.parts.length > 1 || !' +-'.includes(r.sign))) return false;
    let [was, will] = ['+', '-'].map((not) => rows.filter((r) => r.sign !== not).map((r) => r.parts[0]).join('\n'));
    let [from, to] = [edit.before, edit.after].map(tidy);
    // Tabs are drawn as spaces, nobody knows how many.
    if (/\t/.test(from + to)) [was, will, from, to] = [was, will, from, to].map((t) => t.replace(/[ \t]+/g, ' '));
    from = from.replace(/[ \t]+\n/g, '\n');
    if (!from || from === to) return false;
    if (every) return was.includes(from) && ends(was.split(from).join(to)) === will;
    for (let i = was.indexOf(from); i >= 0; i = was.indexOf(from, i + 1)) if (ends(was.slice(0, i) + to + was.slice(i + from.length)) === will) return true;
    return false;
  }
  // What the prompt says besides its question, such as a warning.
  const notes = (box) => (box?.body ? box.asks.split('\n').slice(0, -1).map((l) => l.trim()).join(' ') : '');
  // What stands on the session's input line: '' when it is empty, null when the
  // line is not on screen.
  function draft(lines, mark = '❯') {
    if (!Array.isArray(lines)) return null;
    const edge = (l) => /^\s*─{20,}(?: .* ─+)?\s*$/.test(l);
    const marks = lines.flatMap((l, i) => (edge(l) ? [i] : []));
    if (marks.length < 2) return null;
    const box = lines.slice(marks.at(-2) + 1, marks.at(-1));
    if (!(box[0] || '').trimStart().startsWith(mark)) return null;
    return box.join('\n').trimStart().slice(mark.length).trim();
  }
  // The input line shows this text and nothing else.
  // The input line of a terminal read from outside: its rows without the indent,
  // the row it begins on, and how many rows scrolled away above. Its edges start
  // in the first column, while whatever a person writes is indented.
  function entry(lines) {
    if (!Array.isArray(lines)) return null;
    const edge = (l) => /^─{20,}(?: .* ─+)?\s*$/.test(l);
    const folded = (l) => /^─{2,} ↑ (\d+) more ─{10,}\s*$/.exec(l);
    const end = lines.findLastIndex(edge);
    if (end < 0) return null;
    const top = lines.slice(0, end).findLastIndex((l) => edge(l) || folded(l));
    const box = lines.slice(top + 1, end);
    if (top < 0 || !box.length) return null;
    const more = Number(folded(lines[top])?.[1] || 0);
    const mark = /^[❯!]/.exec(box[0])?.[0] || '';
    if (!more && !mark) return null;
    return { mark: more ? '' : mark, more, y: top + 1, width: cells(lines[end]), rows: box.map((l) => l.slice(2).trimEnd()) };
  }
  // Whether it shows exactly these words. Inside a row every letter and space
  // counts. Where a row ends, the break may stand for any space or for none.
  // Of a long text only the end shows.
  const upTo = (row, width) => {
    let out = '';
    for (const c of row) {
      if (cells(out + c) > width) break;
      out += c;
    }
    return out;
  };
  // The console has one unnamed mark for each emoji, however many signs make it.
  const signs = new Intl.Segmenter('ko', { granularity: 'grapheme' });
  const emoji = (text) => (/[\ud800-\udbff]/.test(text) ? Array.from(signs.segment(text), ({ segment: s }) => (/^[\ud800-\udbff]/.test(s) ? '\ufffd' : /[\ud800-\udbff]/.test(s) ? s[0] : s)).join('') : text);
  const plain = (text) => tidy(emoji(String(text))).replace(/\u00a0/g, ' ');
  function shows(box, text, cursor) {
    if (!box) return false;
    // A shell line goes on, faintly, as an earlier command that began the same.
    // Enter runs what was typed, and the cursor stands right behind that.
    if (box.mark === '!' && cursor) box = { ...box, rows: box.rows.slice(0, cursor.y - box.y + 1).map((l, i) => (i === cursor.y - box.y ? upTo(l, cursor.x - 2) : l)) };
    let want = plain(text).trimEnd();
    // A leading ! is not text there. It becomes the mark of the line.
    const shell = /^\s*!/.test(want);
    if (shell) want = want.trimStart().slice(1);
    if (!box.more && box.mark !== (shell ? '!' : '❯')) return false;
    let at = want.length;
    const back = () => {
      while (at > 0 && /\s/.test(want[at - 1])) at--;
    };
    const list = box.rows.map((r) => plain(r).trim());
    for (let n = list.length - 1, below = false; n >= 0; n--) {
      const row = list[n];
      if (!row) continue;
      // Without a space between them, only a full row goes on in the next one.
      if (below && !/\s/.test(want[at - 1] || ' ') && cells(row) < box.width - 5) return false;
      back();
      below = true;
      for (let k = row.length - 1; k >= 0; k--) {
        // Tabs come out as some spaces, together with the ones next to them.
        const gap = row[k] === ' ' && /[ \t]*$/.exec(want.slice(0, at))[0];
        if (gap && gap.includes('\t')) {
          while (k > 0 && row[k - 1] === ' ') k--;
          at -= gap.length;
        } else if (at < 1 || row[k] !== want[--at]) return false;
      }
    }
    back();
    return box.more ? at > 0 : at === 0;
  }
  // Some of these words stand on it, whatever was written around them.
  function part(box, text) {
    const flat = (t) => plain(t).replace(/\s/g, '').replace(/^!/, '');
    const all = flat(box.rows.join(''));
    const want = flat(text);
    return !!want && (all.includes(want.slice(0, 12)) || all.includes(want.slice(-12)));
  }
  const holds = (lines, text) => !!bare(text) && bare(draft(lines) || '') === bare(text);
  // No prompt is open: the input line is there, or nothing looks like one. Words
  // on the input line can start with a number too.
  const free = (lines) => draft(lines) !== null || read(lines) === null;
  // Keys may go in: the session's own input line is in sight. A screen that did
  // not answer, or a prompt too tall to be recognised, is not one to type into.
  const ready = (lines) => draft(lines) !== null || entry(lines) !== null;
  // A label is whole, or cut only because the line was full.
  const same = (seen, label, width) => seen === label || (cells(seen) > width - 30 && label.startsWith(seen));
  // Which of the questions is on screen: all its words and every option in order.
  // They stand below a line of headings and an empty line.
  function question(q, box) {
    if (!box || box.body || !q.question.trim()) return false;
    const rows = box.above;
    const head = rows.findIndex((l) => l.trim());
    const gap = rows.findIndex((l, i) => i > head && !l.trim());
    if (head < 0 || gap < 0 || (q.header && !bare(rows[head]).includes(bare(q.header)))) return false;
    if (!drawn(rows.slice(gap).map((l) => l.replace(/^ {1,2}/, '')), q.question, box.width - 2)) return false;
    return box.options.length === q.options.length + 1 && q.options.every((o, i) => same(box.options[i].text, tidy(o.label).trim(), box.width));
  }
  function fits(ask, box) {
    if (!box) return false;
    return ask.kind === 'question' ? ask.questions.some((q) => question(q, box)) : ask.kind === 'permission' && permission(ask, box);
  }
  // A copy is written after its prompt has opened. One from before belongs to
  // an earlier prompt, however alike they look.
  const current = (ask, since) => !since || ask.at >= since - 500;
  // A prompt exactly as it stands, cursor and marks included, as plain data that
  // can be compared in another process.
  const exact = (box) => (box ? JSON.stringify([box.foot, box.title, box.about, box.body, box.above, box.options.map((o) => [o.n, o.on, o.set, o.full])]) : '');
  // One page of a question taken apart. null for any other prompt.
  function leaf(box) {
    if (!box || box.body) return null;
    const rows = box.above.map((l) => l.replace(/^ {1,3}(?:│ ?)?/, '').trimEnd());
    const head = rows.findIndex((l) => l.trim());
    const line = /^Ask(?: · |\s{2,})(.*)$/.exec(rows[head] || '');
    if (!line) return null;
    // Several questions stand side by side, and a page to look them over ends them.
    const several = / {2,}Submit\s*$/.test(line[1]);
    // A mark belongs to the name before it, also behind a name that ends in a space.
    const names = several ? line[1].trim().replace(/ +✔/g, ' ✔').split(/ {2,}/).slice(0, -1) : [line[1].trim()];
    const text = rows.slice(head + 1).filter((l) => l.trim()).map((l) => l.trim().replace(/ {2,}/g, ' '));
    const sets = box.options.map((o) => o.set);
    return {
      several,
      names: names.map((n) => n.replace(/\s*✔/, '')),
      flags: names.map((n) => /✔/.test(n)),
      text,
      review: box.options[0].text === 'Submit answers' && box.options[1]?.text === 'Cancel',
      many: sets.every((v) => v !== undefined),
      // A heading of an unknown kind or in two rows, marks on some lines only,
      // or anything cut off: not all of it is seen, or it is seen wrongly.
      odd: box.stray || (!several && !/^Ask · /.test(rows[head])) || !!rows[head + 1]?.trim() || !text.length || (sets.some((v) => v !== undefined) && sets.includes(undefined)) || box.options.some((o) => o.lost) || [...text, ...box.options.flatMap((o) => [o.text, o.more])].some((t) => /…\s*$/.test(t)),
    };
  }
  const last = (box) => box.options.at(-1);
  // Which question it is, whatever has been chosen on it and however wide the
  // window is. '' for any other prompt.
  function sheet(box) {
    const l = leaf(box);
    return l ? JSON.stringify([l.names, bare(l.text.join('')), box.options.slice(0, l.review ? undefined : -1).map((o) => bare(o.full))]) : '';
  }
  // The same with everything that is chosen. Two questions can read alike when
  // an emoji is all they differ in. What is answered already tells them apart.
  function page(box) {
    const l = leaf(box);
    return l ? sheet(box) + JSON.stringify([l.flags, box.options.map((o) => o.set ?? null), l.review ? '' : bare(last(box).text)]) : '';
  }
  page.steps = (box) => {
    const l = leaf(box);
    return l && { of: l.names.length, done: l.flags.filter(Boolean).length };
  };
  // The line for the person's own words holds exactly these. '' while it only
  // says what it is for. One emoji can stand there as two marks.
  const words = (text) => bare(plain(text)).replace(/\ufffd+/g, '\ufffd');
  const wrote = (box, text) => (text ? words(last(box).full) === words(text) : /^Type something/.test(last(box).text));
  // What a prompt asks, read from the window alone. Only a question can be
  // answered from this, page by page, and only one with a `page`: all of it is
  // seen and nothing is written there yet.
  function tells(box) {
    if (!box) return null;
    const l = leaf(box);
    if (!l) {
      // A hint can stand at the far end of the title. What would run says more
      // than what it is for.
      const body = (box.body || []).map((r) => r.replace(/^ (?:│ ?)?/, '').trim()).find(Boolean) || '';
      const tool = box.title.replace(/ {3,}.*$/, '');
      const target = [box.about, body].filter(Boolean).join(' · ') || (tool ? '' : box.asks.split('\n').at(-1).trim());
      return tool || target ? { kind: 'permission', tool, target } : null;
    }
    if (!l.text.length) return null;
    const steps = page.steps(box);
    const sure = { page: page(box), sheet: sheet(box), flags: l.flags };
    if (l.review) return { kind: 'question', steps, ...(l.odd ? {} : sure), review: l.text, questions: [{ header: '', question: '고른 답을 보낼까요? ' + l.text.join(' · '), many: false, options: [] }] };
    // The last line is for words of the person's own.
    const options = box.options.slice(0, -1).map((o) => ({ label: o.text, about: o.more, ...(l.many ? { set: o.set } : {}) }));
    const labels = options.map((o) => bare(o.label).replace(/\ufffd/g, ''));
    // Two of several questions can differ in an emoji alone. Outside they are
    // one. An emoji in a choice does not make two questions alike.
    const twin = l.several && /\ufffd/.test(l.text.join(''));
    const whole = !l.odd && !twin && wrote(box, '') && !last(box).set && options.length > 0 && options.length < 9 && labels.every(Boolean) && new Set(options.map((o) => o.label)).size === options.length;
    return { kind: 'question', steps, ...(whole ? sure : {}), questions: [{ header: l.several ? '' : l.names[0], question: l.text.join(' '), many: l.many, options }] };
  }
  // The open ask that the terminal shows, or null when that is not certain.
  function pick(asks, lines, since) {
    const box = read(lines);
    const found = asks.filter((a) => current(a, since) && fits(a, box));
    if (found.length < 2) return found[0] || null;
    // The same request made again reads the same. Anything else is a doubt.
    const text = (a) => JSON.stringify({ ...a, id: 0, at: 0 });
    return found.every((a) => text(a) === text(found[0])) ? found.at(-1) : null;
  }
  return { read, tells, exact, sheet, page, leaf, wrote, permission, question, fits, pick, current, notes, draft, holds, entry, shows, part, free, ready, drawn, bare };
});
