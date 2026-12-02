import { db, now } from '../db';
import { questionTopics } from '../analytics';
import { facts, images } from '../../lib/data';
import { isContested, revealOf } from '../../lib/quiz';
import { GRACE, mcqByQid, poolByQid, type ExamRow, type Mode } from './pool';
import { answersOf, itemsOf } from './session';
import { toacsGroup } from './create';

// ---- views ---------------------------------------------------------------
export function playerItems(e: ExamRow) {
  const ans = e.mode === 'quiz' ? answersOf(e.id) : null;
  return itemsOf(e).map(({ q, o }) => {
    const m = mcqByQid.get(q)!;
    const order = o ? o.split('') : Object.keys(m.options);
    const base = {
      qid: m.qid,
      paper: m.paper,
      stem: m.stem,
      options: order.map((l) => [l, m.options[l]] as [string, string]),
    };
    // Practice mode explains each question once it is checked; exam mode keeps keys server-side until the end.
    if (!ans) return base;
    return {
      ...base,
      keyed: !!m.key,
      notBlind: m.notBlind,
      notBlindReason: m.notBlindReason,
      ...(ans.get(q)?.choice && { reveal: revealOf(m), topics: questionTopics(m.qid) }),
    };
  });
}

export function results(e: ExamRow) {
  const ans = answersOf(e.id);
  const rows = itemsOf(e).map(({ q }, n) => {
    const m = mcqByQid.get(q)!,
      a = ans.get(q),
      p = poolByQid.get(q)!;
    const scored = !!m.key && !isContested(m.verdict); // a disputed key is shown, not scored
    const correct = a?.choice && scored ? (a.choice === m.key ? 1 : 0) : null;
    return {
      n: n + 1,
      m,
      system: p.system,
      choice: a?.choice ?? null,
      correct,
      flagged: !!a?.flagged,
      ms: a?.ms ?? 0,
      keyed: scored,
      disputed: isContested(m.verdict),
      topics: questionTopics(q),
    };
  });
  const answered = rows.filter((r) => r.choice).length;
  const totalMs = rows.reduce((s, r) => s + r.ms, 0);
  const group = (key: (r: (typeof rows)[number]) => string) => {
    const g = new Map<string, { n: number; keyed: number; right: number }>();
    for (const r of rows) {
      const x = g.get(key(r)) ?? { n: 0, keyed: 0, right: 0 };
      x.n++;
      if (r.keyed) x.keyed++;
      if (r.correct === 1) x.right++;
      g.set(key(r), x);
    }
    return [...g].map(([k, v]) => ({ key: k, ...v })).sort((a, b) => b.n - a.n);
  };
  return {
    rows,
    answered,
    right: rows.filter((r) => r.correct === 1).length,
    wrong: rows.filter((r) => r.correct === 0).length,
    unanswered: rows.length - answered,
    unscored: rows.filter((r) => !r.keyed).length,
    flagged: rows.filter((r) => r.flagged).length,
    disputed: rows.filter((r) => r.disputed).length,
    keyed: rows.filter((r) => r.keyed).length,
    timeUsed: (e.finished_at ?? now()) - e.started_at,
    avgMs: answered ? totalMs / answered : 0,
    byPaper: group((r) => r.m.paper),
    bySystem: group((r) => r.system),
  };
}

export function toacsStations(e: ExamRow) {
  const byFile = new Map(images.map((i) => [i.file, i]));
  return itemsOf(e).map(({ q }) => {
    const im = byFile.get(q)!;
    const fs = facts
      .filter((f) => f.file === im.sourceFile && f.unit === im.page)
      .sort((a, b) => Number(a.status !== 'verified') - Number(b.status !== 'verified'))
      .map((f) => ({ id: f.id, fact: f.fact, label: f.label }));
    return {
      file: im.file,
      caption: im.caption,
      sourceFile: im.sourceFile,
      page: im.page,
      group: toacsGroup(im.sourceFile),
      facts: fs,
    };
  });
}

export function recent(userId: number, limit = 5, offset = 0) {
  return (
    db
      .prepare(
        `SELECT e.id, e.mode, e.title, e.started_at, e.finished_at, e.score, e.total, e.time_limit, json_array_length(e.items) n,
                        (SELECT COUNT(*) FROM exam_answers a WHERE a.exam_id = e.id AND a.choice IS NOT NULL) answered
                      FROM exams e WHERE e.user_id = ? ORDER BY e.started_at DESC, e.id DESC LIMIT ? OFFSET ?`,
      )
      .all(userId, limit, offset) as (Pick<
      ExamRow,
      'id' | 'mode' | 'title' | 'started_at' | 'finished_at' | 'score' | 'total' | 'time_limit'
    > & { n: number; answered: number })[]
  ).map((r) => ({
    ...r,
    expired: !r.finished_at && !!r.time_limit && now() > r.started_at + r.time_limit * 1000 + GRACE,
  }));
}

export const examHref = (r: { id: number; mode: Mode }) =>
  r.mode === 'toacs' ? `/practice/toacs/${r.id}` : `/practice/exam/${r.id}`;
