// Library: filter the open tab as you type, and select many rows to act on at once (one request, /api/library/bulk).
import { navigate } from 'astro:transitions/client';
import { toast } from './toast';

const rowsOf = (tab: Element) => [...tab.querySelectorAll<HTMLElement>('[data-list] [data-row], .colcard')];
const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

function filter(tab: HTMLElement, q: string) {
  const want = words(q);
  let shown = 0;
  for (const r of rowsOf(tab)) {
    const hit = want.every((w) => (r.textContent ?? '').toLowerCase().includes(w));
    r.hidden = !hit;
    if (hit) shown++;
  }
  // Highlight groups with nothing left in them go too.
  for (const s of tab.querySelectorAll<HTMLElement>('section:has(.hlrow)'))
    s.hidden = ![...s.querySelectorAll<HTMLElement>('[data-row]')].some((r) => !r.hidden);
  const none = tab.querySelector<HTMLElement>('[data-lib-none]');
  if (none) none.hidden = !want.length || shown > 0;
}

const picked = (tab: HTMLElement) =>
  rowsOf(tab).filter((r) => !r.hidden && r.querySelector<HTMLInputElement>('.bsel input')?.checked);

function count(tab: HTMLElement) {
  const n = picked(tab).length;
  const out = tab.querySelector('[data-bulk-n]');
  if (out) out.textContent = `${n} selected`;
  tab.querySelectorAll<HTMLButtonElement>('[data-bulk]').forEach((b) => (b.disabled = !n));
}

function selecting(tab: HTMLElement, on: boolean) {
  tab.toggleAttribute('data-selecting', on);
  tab.querySelectorAll('[data-bulk-toggle]').forEach((b) => b.setAttribute('aria-pressed', String(on)));
  tab.querySelector<HTMLElement>('[data-bulkbar]')!.hidden = !on;
  if (on)
    for (const r of rowsOf(tab)) {
      if (r.querySelector('.bsel')) continue;
      const title = r.querySelector('.title, .hlq, [data-front]')?.textContent?.trim().slice(0, 60) ?? 'item';
      const l = document.createElement('label');
      l.className = 'bsel';
      l.innerHTML = '<input type="checkbox" />';
      l.querySelector('input')!.setAttribute('aria-label', `Select ${title}`);
      r.prepend(l);
    }
  else tab.querySelectorAll<HTMLInputElement>('.bsel input').forEach((i) => (i.checked = false));
  count(tab);
}

async function run(tab: HTMLElement, b: HTMLButtonElement) {
  const action = b.dataset.bulk!,
    rows = picked(tab);
  if (!rows.length || b.dataset.busy) return;
  const destructive = action.startsWith('delete') || action === 'unmark';
  if (destructive && b.dataset.armed !== '1') {
    b.dataset.armed = '1';
    toast(`${rows.length} selected. Press again to ${action === 'unmark' ? 'remove them' : 'delete them'}.`, 'info');
    setTimeout(() => delete b.dataset.armed, 4000);
    return;
  }
  delete b.dataset.armed;
  const body: Record<string, unknown> = { action };
  if (action === 'delete-highlights' || action === 'learn-highlights') body.ids = rows.map((r) => Number(r.dataset.hl));
  else if (action === 'delete-cards') body.ids = rows.map((r) => Number(r.dataset.card));
  else body.items = rows.map((r) => ({ type: r.dataset.type, id: r.dataset.id }));
  if (action === 'unmark') body.kind = b.dataset.kind;
  const sel = tab.querySelector<HTMLSelectElement>('[data-bulk-col]');
  if (action === 'collect') body.collection = Number(sel?.value);
  b.dataset.busy = '1';
  try {
    const r = await fetch('/api/library/bulk', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error);
    const n = j.done as number,
      s = n === 1 ? '' : 's';
    if (action === 'collect') toast(`Added ${n} to ${sel?.selectedOptions[0]?.textContent ?? 'the collection'}`, 'ok');
    else if (action.startsWith('learn'))
      toast(n ? `Added ${n} flashcard${s} to your deck` : 'They are already in your deck', 'ok', {
        label: 'Review now',
        run: () => navigate('/practice/cards'),
      });
    else {
      toast(action === 'unmark' ? `Removed ${n} mark${s}` : `Deleted ${n} item${s}`, 'ok');
      navigate(location.pathname + location.search, { history: 'replace' });
    }
  } catch (e) {
    toast((e instanceof Error && e.message) || 'Could not do that. Try again.', 'bad');
  }
  delete b.dataset.busy;
}

const w = window as unknown as { lbLibraryBulk?: boolean };
if (!w.lbLibraryBulk) {
  w.lbLibraryBulk = true;
  document.addEventListener('input', (e) => {
    const t = e.target as HTMLElement;
    const tab = t.closest<HTMLElement>('[data-libtab]');
    if (!tab) return;
    if (t.matches('[data-lib-q]')) filter(tab, (t as HTMLInputElement).value);
    else if (t.closest('.bsel')) count(tab);
  });
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const tab = t.closest<HTMLElement>('[data-libtab]');
    if (!tab) return;
    if (t.closest('[data-bulk-toggle]')) selecting(tab, !tab.hasAttribute('data-selecting'));
    else if (t.closest('[data-bulk-all]')) {
      const boxes = rowsOf(tab)
        .filter((r) => !r.hidden)
        .map((r) => r.querySelector<HTMLInputElement>('.bsel input')!);
      const all = boxes.every((x) => x.checked);
      boxes.forEach((x) => (x.checked = !all));
      count(tab);
    } else if (t.closest('[data-lib-clear]')) {
      const q = tab.querySelector<HTMLInputElement>('[data-lib-q]')!;
      q.value = '';
      filter(tab, '');
      q.focus();
    } else {
      const b = t.closest<HTMLButtonElement>('[data-bulk]');
      if (b && !b.disabled) run(tab, b);
    }
  });
}
