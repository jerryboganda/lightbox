import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// merge-batch.mjs folds one finished work dir into `_output`; export-content.mjs then has to read the result.
// Each test uses a small ledger with an existing source and an unprocessed one.
const FILE = 'merge_fixture.pdf';
const run = (script: string, args: string[], cwd: string) =>
  execFileSync(process.execPath, [path.resolve('scripts', script), ...args], { cwd, stdio: 'pipe' });

const tmps: string[] = [];
afterEach(() => {
  for (const t of tmps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});
const tmpDir = () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'lightbox-merge-'));
  tmps.push(t);
  return t;
};
const seededOutput = () => {
  const root = tmpDir(),
    output = path.join(root, '_output');
  const files = {
    'coverage.csv':
      'name,type,size_bytes,units,unit,duplicate_of,in_pilot,pages_done,pages_total\n' +
      `seed.pdf,pdf,100,1,pages,,yes,1,1\n${FILE},pdf,100,10,pages,,no,,\n`,
    'pages.csv': 'file,page,status,text_source,fact_count,note\nseed.pdf,1,facts,text-layer,1,\n',
    'facts.jsonl': jsonl([
      { id: 'F-M-007', file: 'seed.pdf', unit: 1, fact: 'Existing fact', status: 'verified', basis: 'agreed' },
    ]),
    'anki.csv': 'fact_id,front,back,tags,source_file,page,evidence\nF-M-007,Existing?,Fact,abdomen,seed.pdf,1,agreed\n',
    'images.csv': 'image_file,source_file,page_or_slide,caption_verbatim\n',
    'text/seed__u001.txt': 'Existing fact',
    'topics/abdomen/caecal-carcinoma.md':
      '# Caecal carcinoma\n\n## Key points\n\n- Existing fact [F-M-007 verified/agreed]\n',
    'mcq/questions.jsonl': '',
    'mcq/keys.jsonl': '',
    'mcq/answers.jsonl': '',
    'mcq/verdicts.csv': 'qid,my_answer,verdict,basis,evidence,note\n',
    'mcq/not_blind.csv': 'qid,reason\n',
    'disputed.md': '## 7. Unreadable source regions\n',
  };
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(output, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return { root, output };
};
// Runs the exporter on `output` inside a fresh site dir and returns a reader for what it wrote.
const exported = (root: string, output: string) => {
  const site = fs.mkdtempSync(path.join(root, 'site-'));
  run('export-content.mjs', [output], site);
  return {
    site,
    data: (name: string) => JSON.parse(fs.readFileSync(path.join(site, 'src/data', `${name}.json`), 'utf8')),
    atlas: (name: string) => fs.existsSync(path.join(site, 'src/assets/atlas', name)),
  };
};
// Every file under `dir` with a hash of its bytes.
const snapshot = (dir: string): Record<string, string> =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name))
      .map((f) => [path.relative(dir, f), crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex')]),
  );

// A 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const CAPTION = 'Fig 1, "verbatim"\nsecond line';

const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r) + '\n').join('');
// Two pages (one with text and facts, one blank), three facts, two cards, one verbatim image.
function workDir(root: string, edit: (files: Record<string, object[]>) => void = () => {}) {
  const files: Record<string, object[]> = {
    'pages.jsonl': [
      { page: 1, text_origin: 'radiologyos-vision', vision_status: 'ok', text: 'Page one text', figures: [] },
      { page: 2, text_origin: 'text-layer', vision_status: 'skipped', text: null, figures: [] },
    ],
    'units.jsonl': [
      { page: 1, status: 'facts', note: 'three lines' },
      { page: 2, status: 'nothing examinable', note: 'blank page' },
    ],
    // k1 and k2 go to an existing topic (its system is abdomen, whatever the fact says); k3 starts a new topic.
    'facts.jsonl': [
      {
        key: 'k1',
        page: 1,
        fact: 'First fact',
        kind: 'sign',
        system: 'chest',
        tag: 'abdomen',
        topic: 'caecal-carcinoma',
      },
      {
        key: 'k2',
        page: 1,
        fact: 'Second fact',
        kind: 'number',
        system: 'abdomen',
        tag: 'GI',
        topic: 'caecal-carcinoma',
      },
      {
        key: 'k3',
        page: 1,
        fact: 'Third fact',
        kind: 'sign',
        system: 'neuro',
        tag: 'neuro',
        topic: 'merge-test-topic',
      },
    ].map((f, i) => ({
      ...f,
      topicTitle: i === 2 ? 'Merge test topic' : null,
      section: i === 1 ? 'Merge test section' : 'Key points',
    })),
    'verify.jsonl': [
      {
        key: 'k1',
        status: 'verified',
        basis: 'cited',
        source: 'https://example.org/a',
        edition: '1st',
        access_date: '2026-01-02',
      },
      { key: 'k2', status: 'verified', basis: 'agreed', source: '', note: 'checked twice' },
      { key: 'k3', status: 'unchecked', basis: 'none', source: null, note: null, paper_differs: null },
    ],
    'cards.jsonl': [
      { key: 'k1', front: 'Front 1?', back: 'Back 1' },
      { key: 'k2', front: 'Front, "2"?', back: 'Back\n2' },
    ],
    'images.jsonl': [
      { page: 1, n: 1, file: 'merge_fixture__u001_01.png', caption: CAPTION, caption_verbatim: true },
      { page: 1, n: 2, file: 'not-verbatim.png', caption: 'a paraphrase', caption_verbatim: false },
    ],
  };
  edit(files);
  const dir = fs.mkdtempSync(path.join(root, 'work-'));
  fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify({ file: FILE, type: 'pdf', unitKind: 'pages' }));
  for (const [name, rows] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), jsonl(rows));
  fs.mkdirSync(path.join(dir, 'images'));
  fs.writeFileSync(path.join(dir, 'images', 'merge_fixture__u001_01.png'), PNG);
  return dir;
}

type Fact = { id: string; file: string; unit: number; label: string; topics: string[]; system: string; tag: string };
type Topic = { slug: string; system: string; title: string; sections: { heading: string; bullets: Bullet[] }[] };
type Bullet = { text: string; ids: string[]; label: string };

describe('merge-batch', () => {
  it('merges a work dir so that export-content picks up every part of it', () => {
    const { root, output } = seededOutput();
    const before = exported(root, output);
    const was = before.data('stats');
    const top = Math.max(...before.data('facts').map((f: Fact) => Number(/^F-M-(\d+)/.exec(f.id)?.[1] ?? 0)));
    const id = (n: number) => `F-M-${String(top + n).padStart(3, '0')}`;

    const work = workDir(root);
    const out = run('merge-batch.mjs', [output, work], root).toString();
    expect(out).toContain(`${id(1)}..${id(3)}`);

    expect(fs.readFileSync(path.join(output, 'text/merge_fixture__u001.txt'), 'utf8')).toBe('Page one text');
    expect(fs.existsSync(path.join(output, 'text/merge_fixture__u002.txt'))).toBe(false); // no text, no file
    expect(fs.readFileSync(path.join(output, 'images', 'merge_fixture__u001_01.png')).equals(PNG)).toBe(true);
    expect(fs.existsSync(path.join(output, 'images', 'not-verbatim.png'))).toBe(false);
    expect(fs.existsSync(path.join(output, 'topics/chest/caecal-carcinoma.md'))).toBe(false); // placed by its slug, not the fact's system

    const after = exported(root, output);
    const now = after.data('stats');
    const grew = (key: string, by: number) => expect(now[key] - was[key], key).toBe(by);
    grew('facts', 3);
    grew('verified', 2);
    grew('cited', 1);
    grew('agreed', 1);
    grew('unchecked', 1);
    grew('disputed', 0);
    grew('anki', 2);
    grew('topics', 1);
    grew('images', 1);
    grew('units', 2);
    grew('unitsWithFacts', 1);
    grew('pilotFiles', 1);
    grew('files', 0);

    const facts: Fact[] = after.data('facts');
    const added = facts.filter((f) => f.file === FILE);
    expect(added.map((f) => [f.id, f.unit, f.label, f.system, f.tag, f.topics])).toEqual([
      [id(1), 1, 'cited', 'abdomen', 'abdomen', ['caecal-carcinoma']],
      [id(2), 1, 'agreed', 'abdomen', 'GI', ['caecal-carcinoma']],
      [id(3), 1, 'unchecked', 'neuro', 'neuro', ['merge-test-topic']],
    ]);

    const topics: Topic[] = after.data('topics');
    const bullets = (slug: string, heading: string) =>
      topics.find((t) => t.slug === slug)?.sections.find((s) => s.heading === heading)?.bullets ?? [];
    expect(bullets('caecal-carcinoma', 'Key points').at(-1)).toEqual({
      text: 'First fact',
      ids: [id(1)],
      label: 'cited',
    });
    expect(bullets('caecal-carcinoma', 'Merge test section')).toEqual([
      { text: 'Second fact', ids: [id(2)], label: 'agreed' },
    ]);
    expect(bullets('merge-test-topic', 'Key points')).toEqual([
      { text: 'Third fact', ids: [id(3)], label: 'unchecked' },
    ]);
    expect(topics.find((t) => t.slug === 'merge-test-topic')).toMatchObject({
      system: 'neuro',
      title: 'Merge test topic',
    });
    expect(topics.find((t) => t.slug === 'caecal-carcinoma')?.system).toBe('abdomen');

    const anki = after.data('anki').slice(-2);
    expect(anki).toEqual([
      {
        factId: id(1),
        front: 'Front 1?',
        back: 'Back 1',
        tags: 'chest abdomen',
        sourceFile: FILE,
        page: 1,
        evidence: 'cited: https://example.org/a',
      },
      {
        factId: id(2),
        front: 'Front, "2"?',
        back: 'Back\n2',
        tags: 'abdomen GI',
        sourceFile: FILE,
        page: 1,
        evidence: 'agreed',
      },
    ]);

    expect(after.data('images').at(-1)).toEqual({
      file: 'merge_fixture__u001_01.png',
      sourceFile: FILE,
      page: 1,
      caption: CAPTION,
    });
    expect(after.atlas('merge_fixture__u001_01.png')).toBe(true);

    expect(after.data('pages').filter((p: { file: string }) => p.file === FILE)).toEqual([
      { file: FILE, page: 1, status: 'facts', textSource: 'radiologyos-vision', factCount: 3, note: 'three lines' },
      {
        file: FILE,
        page: 2,
        status: 'nothing examinable',
        textSource: 'radiologyos-text',
        factCount: 0,
        note: 'blank page',
      },
    ]);
    expect(after.data('coverage').find((c: { name: string }) => c.name === FILE)).toMatchObject({ done: 2, total: 10 });
    expect(after.data('pagetext')[`${FILE}|1`]).toBe('Page one text');

    // a second merge of the same work dir is refused and leaves the folder as it is
    const merged = snapshot(output);
    expect(() => run('merge-batch.mjs', [output, work], root)).toThrow(/already merged/);
    expect(snapshot(output)).toEqual(merged);
  }, 60_000);

  it('keeps distinct page text for a PDF and PowerPoint with the same basename', () => {
    const { root, output } = seededOutput();
    const slides = 'merge_fixture.pptx';
    fs.appendFileSync(path.join(output, 'coverage.csv'), `${slides},pptx,100,2,slides,,no,,\n`);
    const pdf = workDir(root);
    const pptx = workDir(root, (files) => {
      files['pages.jsonl'][0] = { ...files['pages.jsonl'][0], text: 'PowerPoint page one text' };
      files['images.jsonl'] = [];
    });
    fs.writeFileSync(
      path.join(pptx, 'source.json'),
      JSON.stringify({ file: slides, type: 'pptx', unitKind: 'slides' }),
    );

    run('merge-batch.mjs', [output, pdf], root);
    run('merge-batch.mjs', [output, pptx], root);

    const { site, data } = exported(root, output);
    const text = data('pagetext');
    expect(text[`${FILE}|1`]).toBe('Page one text');
    expect(text[`${slides}|1`]).toBe('PowerPoint page one text');

    const scripts = path.join(site, 'scripts');
    fs.mkdirSync(scripts);
    for (const script of ['restore-output.mjs', 'page-text-name.mjs']) {
      fs.copyFileSync(path.resolve('scripts', script), path.join(scripts, script));
    }
    const rebuilt = path.join(root, 'rebuilt');
    execFileSync(process.execPath, [path.join(scripts, 'restore-output.mjs'), rebuilt], { stdio: 'pipe' });
    expect(exported(root, rebuilt).data('pagetext')).toEqual(text);
  }, 60_000);

  it('writes nothing when a fact has no verify row', () => {
    const { root, output } = seededOutput();
    const before = snapshot(output);
    const work = workDir(root, (files) => {
      files['verify.jsonl'] = files['verify.jsonl'].filter((v) => (v as { key: string }).key !== 'k2');
    });
    expect(() => run('merge-batch.mjs', [output, work], root)).toThrow(/no row in verify\.jsonl/);
    expect(snapshot(output)).toEqual(before);
  }, 60_000);

  it('keeps a BOM, CRLF and fully quoted coverage.csv as it was apart from the two cells', () => {
    const { root, output } = seededOutput();
    const was = exported(root, output).data('stats');
    const BOM = String.fromCharCode(0xfeff);
    const read = (name: string) => fs.readFileSync(path.join(output, name), 'utf8');
    const write = (name: string, text: string) => fs.writeFileSync(path.join(output, name), text);
    for (const name of ['coverage.csv', 'pages.csv', 'anki.csv', 'images.csv']) {
      write(name, BOM + read(name).replaceAll('\n', '\r\n'));
    }
    const quote = (row: string) =>
      row
        .split(',')
        .map((c) => `"${c}"`)
        .join(',');
    const row = read('coverage.csv')
      .split('\r\n')
      .find((l) => l.includes(FILE))!;
    write('coverage.csv', read('coverage.csv').replace(row, quote(row)));
    write('facts.jsonl', read('facts.jsonl').trimEnd()); // no final newline

    const before = read('coverage.csv');
    run('merge-batch.mjs', [output, workDir(root)], root);

    // name, type, size, units, unit, duplicate_of, in_pilot stay as they were; pages_done and pages_total are filled
    const cells = quote(row).split(',').slice(0, 7).concat('"2"', '"10"');
    expect(read('coverage.csv')).toBe(before.replace(quote(row), cells.join(',')));
    expect(read('pages.csv').startsWith(BOM)).toBe(true);
    expect(read('pages.csv')).not.toMatch(/[^\r]\n/); // appended rows follow the file's own line ending
    const now = exported(root, output).data('stats');
    expect([now.facts - was.facts, now.anki - was.anki, now.pilotFiles - was.pilotFiles]).toEqual([3, 2, 1]);
  }, 60_000);
});
