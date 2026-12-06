// Merges one finished work dir (the model workers' judgements about ONE source file) into the pipeline's `_output`
// folder, in the format scripts/export-content.mjs reads; scripts/restore-output.mjs shows how each file is written.
// Usage: node scripts/merge-batch.mjs <output-dir> <work-dir>
// Everything is checked before anything is written. If a write still fails, the files written so far are put back.
import fs from 'node:fs';
import path from 'node:path';

const TYPES = ['pptx', 'pdf', 'docx', 'jpeg'];
const SYSTEMS = [
  ...['abdomen', 'breast', 'chest', 'ent', 'gu', 'gyn-obs', 'msk', 'neuro'],
  ...['nuclear-med', 'pediatrics', 'physics', 'procedures', 'vascular'],
];
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IMAGE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/; // a plain file name; the exporter joins it onto two folders
// The exporter's own bullet-tag pattern: a bullet only keeps its ids and label if this matches the end of the line.
const TAG = /\[([^\]]*F-(?:M|AUG|TFC)-[^\]]*)\]\s*$/;

// A refusal is a problem with the input; it prints as one clear line. Anything else is a bug and prints a stack.
const need = (ok, msg) => {
  if (!ok) throw Object.assign(new Error(msg), { refusal: true });
};
const isStr = (v) => typeof v === 'string';
const nonEmpty = (v, what) => {
  need(isStr(v) && v.trim() !== '', `${what} must be a non-empty string`);
  return v;
};
const optional = (v, what) => {
  need(v == null || isStr(v), `${what} must be a string or null`);
  return v ?? '';
};
const oneLine = (s, what) => {
  need(!/[\r\n]/.test(s), `${what} has a line break, which the markdown format cannot hold: ${JSON.stringify(s)}`);
  return s;
};
const eolOf = (s) => (s.includes('\r\n') ? '\r\n' : '\n');
const addLines = (old, lines) =>
  old + (old && !old.endsWith('\n') ? eolOf(old) : '') + lines.map((l) => l + eolOf(old)).join('');
// Quote whatever the exporter's csv() would split or unquote; "" escapes a quote.
const cell = (v) => (/[",\r\n]/.test(v) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
// Same file naming as the exporter's slug().
const slug = (name) =>
  name
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);

const parseJsonl = (s, what) =>
  s
    .replace(/^\uFEFF/, '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l, i) => {
      let r;
      try {
        r = JSON.parse(l);
      } catch (e) {
        need(false, `${what} row ${i + 1} is not JSON: ${e.message}`);
      }
      need(r && typeof r === 'object' && !Array.isArray(r), `${what} row ${i + 1} is not a JSON object`);
      return r;
    });

// The exporter's csv() tokenising, but each cell also keeps its [a, b) span in the text so one can be patched in place.
function parseCsv(s) {
  const rows = [];
  let row = [],
    cur = '',
    q = false,
    a = 0;
  const end = (b) => {
    row.push({ v: cur, a, b });
    cur = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      end(i);
      a = i + 1;
    } else if (c === '\n' || c === '\r') {
      end(i);
      if (c === '\r' && s[i + 1] === '\n') i++;
      rows.push(row);
      row = [];
      a = i + 1;
    } else cur += c;
  }
  if (cur || row.length) {
    end(s.length);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0].v);
}

function merge() {
  const [outArg, workArg, ...extra] = process.argv.slice(2);
  need(outArg && workArg && !extra.length, 'usage: node scripts/merge-batch.mjs <output-dir> <work-dir>');
  const OUT = path.resolve(outArg),
    WORK = path.resolve(workArg);
  for (const d of [OUT, WORK]) need(fs.statSync(d, { throwIfNoEntry: false })?.isDirectory(), `${d} is not a folder`);

  // ---------- readers
  const readOut = (rel) => {
    const f = path.join(OUT, rel);
    need(fs.existsSync(f), `${OUT} has no ${rel}`);
    return fs.readFileSync(f, 'utf8');
  };
  const readWork = (rel, required) => {
    const f = path.join(WORK, rel);
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
    need(!required, `work dir has no ${rel}`);
    return null;
  };
  // Only source.json, pages.jsonl and units.jsonl are required; a missing facts/verify/cards/images file is empty.
  const work = (rel, required = false) => {
    const s = readWork(rel, required);
    return s === null ? [] : parseJsonl(s, rel);
  };
  // A ledger csv: header, rows as {column: value}, and the raw cells for patching. `cols` must all be in the header.
  const table = (rel, cols) => {
    const raw = readOut(rel),
      bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '',
      body = raw.slice(bom.length),
      [hr, ...cells] = parseCsv(body);
    need(hr, `${rel} has no header row`);
    const head = hr.map((c) => c.v);
    for (const c of cols) need(head.includes(c), `${rel} has no "${c}" column`);
    const recs = cells.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]?.v ?? ''])));
    return { bom, body, head, cells, recs, rows: [hr, ...cells] };
  };
  const appendRows = (t, objs) =>
    t.bom +
    addLines(
      t.body,
      objs.map((o) => t.head.map((h) => cell(o[h] ?? '')).join(',')),
    );

  // ---------- source, and the guards that need no other input
  let source;
  try {
    source = JSON.parse(readWork('source.json', true).replace(/^\uFEFF/, ''));
  } catch (e) {
    need(false, `source.json is not JSON: ${e.message}`);
  }
  need(source && isStr(source.file) && source.file, 'source.json: file must be the original file name');
  need(TYPES.includes(source.type), `source.json: type must be one of ${TYPES.join(', ')}`);
  nonEmpty(source.unitKind, 'source.json: unitKind');
  const file = source.file;

  const pagesCsv = table('pages.csv', ['file', 'page', 'status', 'text_source', 'fact_count', 'note']);
  const merged = pagesCsv.recs.filter((r) => r.file === file).length;
  need(!merged, `already merged: pages.csv has ${merged} rows for ${file}`);

  const covCsv = table('coverage.csv', ['name', 'type', 'units', 'pages_done', 'pages_total']);
  const covAt = covCsv.recs.flatMap((r, i) => (r.name === file ? [i] : []));
  need(covAt.length > 0, `${file} is not a name in coverage.csv`);
  need(covAt.length === 1, `coverage.csv has ${covAt.length} rows named ${file}`);
  const cov = covCsv.recs[covAt[0]];
  need(cov.type === source.type, `source.json says ${file} is ${source.type}, coverage.csv says ${cov.type}`);

  // ---------- pages and units
  const pages = work('pages.jsonl', true);
  need(pages.length, 'pages.jsonl is empty');
  const pageNos = new Set();
  for (const [i, p] of pages.entries()) {
    need(Number.isInteger(p.page) && p.page >= 1, `pages.jsonl row ${i + 1}: page must be a positive integer`);
    need(!pageNos.has(p.page), `pages.jsonl lists page ${p.page} twice`);
    pageNos.add(p.page);
    optional(p.text_origin, `pages.jsonl page ${p.page}: text_origin`);
    optional(p.text, `pages.jsonl page ${p.page}: text`);
  }
  const units = new Map();
  for (const u of work('units.jsonl', true)) {
    need(pageNos.has(u.page), `units.jsonl: page ${u.page} is not in pages.jsonl`);
    need(!units.has(u.page), `units.jsonl lists page ${u.page} twice`);
    need(
      u.status === 'facts' || u.status === 'nothing examinable',
      `units.jsonl page ${u.page}: status must be "facts" or "nothing examinable", not ${JSON.stringify(u.status)}`,
    );
    units.set(u.page, { status: u.status, note: optional(u.note, `units.jsonl page ${u.page}: note`) });
  }
  for (const n of pageNos) need(units.has(n), `units.jsonl has no row for page ${n}`);

  // pages_total is the coverage row's `units`; blank or 0 falls back to the pages count.
  const unitsCell = cov.units.trim();
  need(/^\d*$/.test(unitsCell), `coverage.csv: units for ${file} is not a number: ${JSON.stringify(cov.units)}`);
  const total = Number(unitsCell) || pages.length;
  if (Number(unitsCell))
    for (const n of pageNos) need(n <= total, `page ${n} is past the ${total} units coverage.csv gives ${file}`);

  // ---------- facts, verdicts, cards
  const facts = work('facts.jsonl').map((f, i) => {
    const at = `facts.jsonl row ${i + 1} (key ${JSON.stringify(f.key)})`;
    need(isStr(f.key) && f.key, `${at}: key must be a non-empty string`);
    need(units.has(f.page), `${at}: page ${f.page} is not in pages.jsonl`);
    need(SYSTEMS.includes(f.system), `${at}: system must be one of ${SYSTEMS.join(', ')}`);
    need(isStr(f.tag) && /^\S+$/.test(f.tag), `${at}: tag must be one word (it becomes an Anki tag)`);
    need(isStr(f.topic) && KEBAB.test(f.topic), `${at}: topic must be a kebab-case slug`);
    const title = optional(f.topicTitle, `${at}: topicTitle`).trim();
    return {
      key: f.key,
      at,
      page: f.page,
      fact: oneLine(nonEmpty(f.fact, `${at}: fact`).trim(), `${at}: fact`),
      kind: nonEmpty(f.kind, `${at}: kind`),
      system: f.system,
      tag: f.tag,
      topic: f.topic,
      topicTitle: oneLine(title, `${at}: topicTitle`),
      section: oneLine(nonEmpty(f.section, `${at}: section`).trim(), `${at}: section`),
    };
  });
  const byKey = new Map();
  for (const f of facts) {
    need(!byKey.has(f.key), `facts.jsonl: key ${JSON.stringify(f.key)} is used twice`);
    byKey.set(f.key, f);
  }
  const perPage = new Map();
  for (const f of facts) perPage.set(f.page, (perPage.get(f.page) || 0) + 1);
  for (const [n, u] of units) {
    const k = perPage.get(n) || 0;
    need(u.status === 'facts' ? k >= 1 : k === 0, `page ${n} is "${u.status}" but has ${k} facts`);
  }

  const verdicts = new Map();
  for (const v of work('verify.jsonl')) {
    const at = `verify.jsonl key ${JSON.stringify(v.key)}`;
    need(byKey.has(v.key), `${at} matches no fact`);
    need(!verdicts.has(v.key), `${at} has two rows`);
    need(
      ['verified', 'unchecked', 'disputed'].includes(v.status),
      `${at}: status must be verified, unchecked or disputed`,
    );
    need(['cited', 'agreed', 'none'].includes(v.basis), `${at}: basis must be cited, agreed or none`);
    const ok = v.status === 'verified' ? v.basis !== 'none' : v.status === 'unchecked' ? v.basis === 'none' : true;
    need(ok, `${at}: status ${v.status} cannot have basis ${v.basis}`);
    verdicts.set(v.key, {
      status: v.status,
      basis: v.basis,
      source: optional(v.source, `${at}: source`),
      edition: optional(v.edition, `${at}: edition`),
      access_date: optional(v.access_date, `${at}: access_date`),
      note: optional(v.note, `${at}: note`),
      paper_differs: optional(v.paper_differs, `${at}: paper_differs`),
    });
  }
  for (const f of facts) need(verdicts.has(f.key), `${f.at}: no row in verify.jsonl`);

  const cards = new Map();
  for (const c of work('cards.jsonl')) {
    const at = `cards.jsonl key ${JSON.stringify(c.key)}`;
    need(byKey.has(c.key), `${at} matches no fact`);
    need(!cards.has(c.key), `${at} has two rows`);
    cards.set(c.key, { front: nonEmpty(c.front, `${at}: front`), back: nonEmpty(c.back, `${at}: back`) });
  }

  // ---------- images: only rows marked caption_verbatim === true are merged
  const images = [];
  const imageNames = new Set();
  let imagesSkipped = 0;
  for (const [i, r] of work('images.jsonl').entries()) {
    const at = `images.jsonl row ${i + 1}`;
    need([true, false, undefined, null].includes(r.caption_verbatim), `${at}: caption_verbatim must be true or false`);
    if (r.caption_verbatim !== true) {
      imagesSkipped++;
      continue;
    }
    need(isStr(r.file) && IMAGE_NAME.test(r.file), `${at}: file must be a plain file name`);
    need(pageNos.has(r.page), `${at}: page ${r.page} is not in pages.jsonl`);
    need(isStr(r.caption), `${at}: caption must be a string`);
    need(!imageNames.has(r.file.toLowerCase()), `${at}: ${r.file} is listed twice`);
    imageNames.add(r.file.toLowerCase());
    const src = path.join(WORK, 'images', r.file);
    need(fs.statSync(src, { throwIfNoEntry: false })?.isFile(), `${at}: ${src} is missing`);
    const dest = path.join(OUT, 'images', r.file);
    need(!fs.existsSync(dest), `refusing to overwrite ${dest}`);
    images.push({ file: r.file, page: r.page, caption: r.caption, dest, bytes: fs.readFileSync(src) });
  }

  // ---------- everything to write: `creates` are new files (never overwritten), `replaces` are whole-file rewrites
  const creates = new Map(),
    replaces = new Map();

  // text/<slug>__uNNN.txt for pages with text
  for (const p of pages) {
    if (!p.text || !p.text.trim()) continue;
    const f = path.join(OUT, 'text', `${slug(file)}__u${String(p.page).padStart(3, '0')}.txt`);
    need(!fs.existsSync(f), `refusing to overwrite ${f}`);
    creates.set(f, p.text);
  }
  const textFiles = creates.size;

  // pages.csv
  const pageRows = pages.map((p) => ({
    file,
    page: p.page,
    status: units.get(p.page).status,
    text_source: /vision/i.test(p.text_origin ?? '') ? 'radiologyos-vision' : 'radiologyos-text',
    fact_count: perPage.get(p.page) || 0,
    note: units.get(p.page).note,
  }));
  replaces.set(path.join(OUT, 'pages.csv'), appendRows(pagesCsv, pageRows));

  // coverage.csv: patch the two cells in place so the rest of the file stays as it was
  const covRow = covCsv.cells[covAt[0]];
  const patches = [
    ['pages_done', String(pages.length)],
    ['pages_total', String(total)],
  ].map(([col, val]) => {
    const c = covRow[covCsv.head.indexOf(col)];
    need(c, `coverage.csv: the row for ${file} has no ${col} cell`);
    return { col, val, c };
  });
  let covText = covCsv.body;
  for (const { val, c } of patches.sort((x, y) => y.c.a - x.c.a))
    covText = covText.slice(0, c.a) + (covText.slice(c.a, c.b).includes('"') ? `"${val}"` : val) + covText.slice(c.b);
  const want = covCsv.rows.map((r) => r.map((c) => c.v));
  for (const { col, val } of patches) want[covAt[0] + 1][covCsv.head.indexOf(col)] = val;
  need(
    JSON.stringify(parseCsv(covText).map((r) => r.map((c) => c.v))) === JSON.stringify(want),
    'coverage.csv patch did not read back as intended',
  );
  replaces.set(path.join(OUT, 'coverage.csv'), covCsv.bom + covText);

  // facts.jsonl: ids continue after the highest F-M number (letter suffixes ignored)
  const factsOld = readOut('facts.jsonl');
  let max = 0;
  for (const f of parseJsonl(factsOld, 'facts.jsonl'))
    max = Math.max(max, Number(/^F-M-(\d+)/.exec(String(f.id))?.[1] ?? 0));
  const rows = facts.map((f) => ({ ...f, ...verdicts.get(f.key), id: `F-M-${String(++max).padStart(3, '0')}` }));
  if (rows.length) {
    const lines = rows.map((r) =>
      JSON.stringify({
        id: r.id,
        file,
        unit: r.page,
        fact: r.fact,
        kind: r.kind,
        status: r.status,
        basis: r.basis,
        source: r.source,
        edition: r.edition,
        access_date: r.access_date,
        note: r.note,
        paper_differs: r.paper_differs,
        topic: r.tag,
      }),
    );
    replaces.set(path.join(OUT, 'facts.jsonl'), addLines(factsOld, lines));
  }

  // anki.csv: verified facts that have a card
  const cardRows = rows.filter((r) => r.status === 'verified' && cards.has(r.key));
  if (cardRows.length) {
    const ankiCsv = table('anki.csv', ['fact_id', 'front', 'back', 'tags', 'source_file', 'page', 'evidence']);
    const objs = cardRows.map((r) => ({
      fact_id: r.id,
      front: cards.get(r.key).front,
      back: cards.get(r.key).back,
      tags: `${r.system} ${r.tag}`,
      source_file: file,
      page: r.page,
      // Same as the pilot rows: "cited: <url> <url>", which the flashcard back links to.
      evidence:
        r.basis === 'cited' ? `cited: ${(r.source.match(/https?:\/\/[^\s;,'"\]]+/g) || []).join(' ')}` : r.basis,
    }));
    replaces.set(path.join(OUT, 'anki.csv'), appendRows(ankiCsv, objs));
  }

  // topics: an existing slug under ANY system folder wins over the fact's own system
  const onDisk = new Map();
  const topicsDir = path.join(OUT, 'topics');
  for (const sys of fs.existsSync(topicsDir) ? fs.readdirSync(topicsDir) : []) {
    const dir = path.join(topicsDir, sys);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const fn of fs.readdirSync(dir))
      if (fn.endsWith('.md')) onDisk.set(fn.slice(0, -3), [...(onDisk.get(fn.slice(0, -3)) || []), path.join(dir, fn)]);
  }
  const LABEL = { cited: 'verified/cited', agreed: 'verified/agreed' };
  const topics = new Map(); // slug -> { file, isNew, title, bom, eol, lines }
  for (const r of rows) {
    let t = topics.get(r.topic);
    if (!t) {
      const found = onDisk.get(r.topic) || [];
      need(found.length <= 1, `${r.at}: topic ${r.topic} exists under several systems (${found.join(', ')})`);
      if (found.length) {
        const raw = fs.readFileSync(found[0], 'utf8'),
          bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
        t = { file: found[0], isNew: false, bom, eol: eolOf(raw), lines: raw.slice(bom.length).split(/\r?\n/) };
      } else {
        need(r.topicTitle, `${r.at}: topic ${r.topic} does not exist yet, so topicTitle is required`);
        const f = path.join(topicsDir, r.system, `${r.topic}.md`);
        t = { file: f, isNew: true, title: r.topicTitle, bom: '', eol: '\n', lines: [`# ${r.topicTitle}`] };
      }
      topics.set(r.topic, t);
    }
    need(
      !t.isNew || !r.topicTitle || r.topicTitle === t.title,
      `${r.at}: topicTitle ${JSON.stringify(r.topicTitle)} differs from ${JSON.stringify(t.title)} given for ${r.topic}`,
    );

    const label = r.status === 'verified' ? LABEL[r.basis] : r.status === 'disputed' ? 'DISPUTED' : 'UNCHECKED';
    const bullet = `- ${r.fact} [${r.id}, ${label}]`;
    // Read the line back the way the exporter will; an unbalanced "[" in the fact would swallow part of it.
    const read = bullet.replace(/^\s*[-*] /, '').trim(),
      m = read.match(TAG);
    need(
      m && m[1] === `${r.id}, ${label}` && read.replace(TAG, '').trim() === r.fact,
      `${r.at}: the exporter would not read this fact back intact from a topic bullet: ${r.fact}`,
    );

    const L = t.lines;
    const h = L.findIndex((l) => l.startsWith('## ') && l.slice(3).trim() === r.section);
    if (h < 0) {
      while (L.length && L.at(-1).trim() === '') L.pop();
      L.push('', `## ${r.section}`, '', bullet, '');
    } else {
      let p = L.findIndex((l, i) => i > h && l.startsWith('## '));
      if (p < 0) p = L.length;
      while (L[p - 1].trim() === '') p--; // after the section's last line, before the blank line that follows it
      L.splice(p, 0, bullet);
    }
  }
  for (const t of topics.values()) {
    const content = t.bom + (t.lines.at(-1) === '' ? t.lines : [...t.lines, '']).join(t.eol);
    (t.isNew ? creates : replaces).set(t.file, content);
  }
  for (const im of images) creates.set(im.dest, im.bytes);
  if (images.length) {
    const imagesCsv = table('images.csv', ['image_file', 'source_file', 'page_or_slide', 'caption_verbatim']);
    const objs = images.map((im) => ({
      image_file: im.file,
      source_file: file,
      page_or_slide: im.page,
      caption_verbatim: im.caption,
    }));
    replaces.set(path.join(OUT, 'images.csv'), appendRows(imagesCsv, objs));
  }

  // ---------- write; a failure undoes what was written so far
  const undo = [];
  try {
    for (const [f, data] of creates) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data, { flag: 'wx' });
      undo.push(() => fs.rmSync(f));
    }
    for (const [f, data] of replaces) {
      const old = fs.readFileSync(f);
      undo.push(() => fs.writeFileSync(f, old));
      fs.writeFileSync(f, data);
    }
  } catch (e) {
    const stuck = [];
    for (const u of undo.reverse())
      try {
        u();
      } catch (e2) {
        stuck.push(e2.message);
      }
    throw Object.assign(
      new Error(
        `write failed: ${e.message}; ${stuck.length ? `COULD NOT UNDO ${stuck.join('; ')}` : 'all changes undone'}`,
      ),
      {
        refusal: true,
      },
    );
  }

  // ---------- summary
  const count = (s) => rows.filter((r) => r.status === s).length;
  const fresh = [...topics.values()].filter((t) => t.isNew).length;
  console.log(
    [
      `merged ${file} into ${OUT}`,
      `  pages ${pages.length} (${[...units.values()].filter((u) => u.status === 'facts').length} with facts), text files ${textFiles}`,
      `  facts ${rows.length}${rows.length ? ` (${rows[0].id}..${rows.at(-1).id})` : ''}: ${count('verified')} verified, ${count('unchecked')} unchecked, ${count('disputed')} disputed`,
      `  anki rows ${cardRows.length}, cards not used (fact not verified) ${cards.size - cardRows.length}`,
      `  topics ${topics.size} (${fresh} new, ${topics.size - fresh} extended)`,
      `  images ${images.length}, skipped (caption not verbatim) ${imagesSkipped}`,
      `  coverage: pages_done ${pages.length}, pages_total ${total}`,
    ].join('\n'),
  );
}

try {
  merge();
} catch (e) {
  console.error(e.refusal ? `merge-batch: ${e.message}` : e);
  process.exitCode = 1;
}
