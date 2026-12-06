// Rebuilds the pipeline's `_output` folder from the committed export (src/data + src/assets/atlas), in the exact
// format scripts/export-content.mjs reads, so that script reproduces src/data byte for byte (stats.generatedAt aside).
// Usage: node scripts/restore-output.mjs <dest-dir>   (refuses a dest that already holds files)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const dest = process.argv[2];
if (!dest) throw new Error('usage: node scripts/restore-output.mjs <dest-dir>');
const OUT = path.resolve(dest);
if (fs.existsSync(OUT) && fs.readdirSync(OUT).length) throw new Error(`refusing to write into non-empty ${OUT}`);

const data = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data', `${n}.json`), 'utf8'));
// 'wx' refuses to overwrite, so two records that land on one file name (a text slug clash) fail instead of losing one.
const put = (rel, text) => {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, { flag: 'wx' });
};
const jsonl = (rel, rows) => put(rel, rows.map((r) => JSON.stringify(r) + '\n').join(''));
// Quote whatever the exporter's csv() would split or unquote; "" escapes a quote.
const cell = (v) => (/[",\r\n]/.test(v) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
const csv = (rel, head, rows) => put(rel, [head, ...rows].map((r) => r.map(cell).join(',') + '\n').join(''));
// The exporter reads these as Number(x) || 0, so 0 is its "blank or not a number"; blank is the only honest guess.
const orBlank = (n) => (n ? String(n) : '');
const oneLine = (s, what) => {
  if (/[\r\n]/.test(s)) throw new Error(`${what} has a line break, which the markdown format cannot hold: ${s}`);
  return s;
};

// ---------- facts (label, sources, topics and system are derived by the exporter)
jsonl(
  'facts.jsonl',
  data('facts').map((f) => ({
    id: f.id,
    file: f.file,
    unit: f.unit,
    fact: f.fact,
    kind: f.kind,
    status: f.status,
    basis: f.basis,
    source: f.sourceText,
    edition: f.edition,
    access_date: f.accessDate,
    note: f.note,
    paper_differs: f.paperDiffers,
    topic: f.tag,
  })),
);

// ---------- anki
csv(
  'anki.csv',
  ['fact_id', 'front', 'back', 'tags', 'source_file', 'page', 'evidence'],
  data('anki').map((a) => [a.factId, a.front, a.back, a.tags, a.sourceFile, orBlank(a.page), a.evidence]),
);

// ---------- MCQs (a ledger row is only written when it would hold something; the exporter treats absent as empty)
const mcqs = data('mcqs');
jsonl(
  'mcq/questions.jsonl',
  mcqs.map((m) => ({ qid: m.qid, file: m.file, unit: m.unit, question_text: m.stem, options: m.options })),
);
jsonl(
  'mcq/keys.jsonl',
  mcqs
    .filter((m) => m.key || m.keyEvidence)
    .map((m) => ({ qid: m.qid, key_letter: m.key, key_evidence: m.keyEvidence })),
);
// myAnswer is `verdict.my_answer || answer.my_answer` and the export does not say which one held it. It goes in
// answers.jsonl only, so verdicts.csv carries no override.
jsonl(
  'mcq/answers.jsonl',
  mcqs
    .filter((m) => m.myAnswer || m.confidence || m.reason)
    .map((m) => ({ qid: m.qid, my_answer: m.myAnswer, confidence: m.confidence, reason: m.reason })),
);
csv(
  'mcq/verdicts.csv',
  ['qid', 'my_answer', 'verdict', 'basis', 'evidence', 'note'],
  mcqs
    .filter((m) => m.verdict || m.basis || m.evidence || m.note)
    .map((m) => [m.qid, '', m.verdict, m.basis, m.evidence, m.note]),
);
csv(
  'mcq/not_blind.csv',
  ['qid', 'reason'],
  mcqs.filter((m) => m.notBlind).map((m) => [m.qid, m.notBlindReason]),
);

// ---------- images
const images = data('images');
csv(
  'images.csv',
  ['image_file', 'source_file', 'page_or_slide', 'caption_verbatim'],
  images.map((i) => [i.file, i.sourceFile, orBlank(i.page), i.caption]),
);
fs.mkdirSync(path.join(OUT, 'images'), { recursive: true });
for (const i of images) fs.copyFileSync(path.join(ROOT, 'src/assets/atlas', i.file), path.join(OUT, 'images', i.file));

// ---------- ledgers
// A blank in_pilot / pages_done / pages_total is indistinguishable from "no" / 0 once exported.
csv(
  'coverage.csv',
  ['name', 'type', 'size_bytes', 'units', 'unit', 'duplicate_of', 'in_pilot', 'pages_done', 'pages_total'],
  data('coverage').map((c) => [
    c.name,
    c.type,
    c.size,
    orBlank(c.units),
    c.unitKind,
    c.duplicateOf,
    c.inPilot ? 'yes' : 'no',
    orBlank(c.done),
    orBlank(c.total),
  ]),
);
const pages = data('pages');
csv(
  'pages.csv',
  ['file', 'page', 'status', 'text_source', 'fact_count', 'note'],
  pages.map((p) => [p.file, p.page, p.status, p.textSource, p.factCount, p.note]),
);
// Same file naming as the exporter's slug().
const slug = (name) =>
  name
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
const pagetext = data('pagetext');
for (const p of pages) {
  const text = pagetext[`${p.file}|${p.page}`];
  if (text !== undefined) put(`text/${slug(p.file)}__u${String(p.page).padStart(3, '0')}.txt`, text);
}
// Only "## 7." of disputed.md is read; its title and the other sections are not in the export.
put(
  'disputed.md',
  `## 7. Unreadable source regions\n\n${data('unreadable')
    .map((u) => `- ${oneLine(u, 'unreadable item')}\n`)
    .join('')}`,
);

// ---------- topics: topics/<system>/<slug>.md; the exporter sorts system and file names, so order needs no care here
const LABEL = { cited: 'verified/cited', agreed: 'verified/agreed', disputed: 'DISPUTED', unchecked: 'UNCHECKED' };
const tag = (b) => {
  if (!b.ids.length) {
    if (!b.label) return '';
    if (b.label === 'unchecked') return ' (no fact)';
    throw new Error(`a ${b.label} bullet without fact ids cannot be written: ${b.text}`);
  }
  return ` [${[...b.ids, ...(b.label ? [LABEL[b.label]] : [])].join(', ')}]`;
};
const topics = data('topics');
for (const t of topics) {
  const md = [
    `# ${oneLine(t.title, 'title')}`,
    '',
    ...(t.oneLiner ? [oneLine(t.oneLiner, 'one-liner'), ''] : []),
    ...t.sections.flatMap((s) => [
      `## ${oneLine(s.heading, 'heading')}`,
      '',
      ...s.bullets.map((b) => `- ${oneLine(b.text, 'bullet')}${tag(b)}`),
      '',
    ]),
  ];
  put(`topics/${t.system}/${t.slug}.md`, md.join('\n'));
}

console.log(
  `restored ${OUT}: ${data('facts').length} facts, ${mcqs.length} mcqs, ${topics.length} topics, ${images.length} images`,
);
