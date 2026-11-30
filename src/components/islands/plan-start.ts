// Starting a step of today's plan, shared by the Home plan and the "Next in today's plan" box on end screens.
import { navigate } from 'astro:transitions/client';
import type { Step } from '../../server/planner';
import { dayKey } from '../../lib/time';

const KEY = 'lb-plan-done';

/** Steps the student ticked by hand today (the server ticks the rest from real work). */
export function readDone(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return new Set(v.day === dayKey() ? v.ids : []);
  } catch {
    return new Set();
  }
}
export const saveDone = (s: Set<string>) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ day: dayKey(), ids: [...s] }));
  } catch {}
};

/** Opens the step's session. Resolves with an error message when it could not start. */
export async function startStep(s: Step): Promise<string | null> {
  if (s.href) {
    await navigate(s.href);
    return null;
  }
  if (s.start?.type === 'exam') {
    const r = await fetch('/api/exams', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(s.start.body),
    })
      .then((x) => x.json())
      .catch(() => ({ error: 'Network error. Try again.' }));
    if (r.href) {
      await navigate(r.href);
      return null;
    }
    return r.error || 'Could not start.';
  }
  if (s.start?.type === 'toacs') {
    const f = document.createElement('form');
    f.method = 'post';
    f.action = '/api/toacs';
    for (const [k, v] of Object.entries(s.start.fields)) {
      const i = document.createElement('input');
      i.type = 'hidden';
      i.name = k;
      i.value = v;
      f.append(i);
    }
    document.body.append(f);
    f.submit();
  }
  return null;
}
