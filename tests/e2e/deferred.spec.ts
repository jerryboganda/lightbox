import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// Answer keys stay on the server until a question is answered.
test('the question bank arrives without keys and shows each key once checked', async ({ page }) => {
  const bank = (await (await page.request.get('/api/data/mcqs')).json()) as Record<string, unknown>[];
  expect(bank.some((m) => 'key' in m || 'keyEvidence' in m || 'myAnswer' in m)).toBe(false);
  await page.goto('/practice/mcq');
  await page.getByRole('radiogroup', { name: 'Options' }).getByRole('radio').first().click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByText(/^(Correct\.|The key says [A-E]\.|Unscored: the key is disputed\.)$/)).toBeVisible();
});

test('a practice answer checked offline is marked once the connection is back', async ({ page }) => {
  const r = await page.request.post('/api/exams', { data: { mode: 'quiz', count: 2, filters: { status: ['keyed'] } } });
  const { id } = await r.json();
  await page.goto(`/practice/exam/${id}`);
  await page.route('**/api/exams/*/answer', (route) => route.abort());
  await expect(page.locator('astro-island[component-url*="ExamPlayer"]:not([ssr])')).toHaveCount(1);
  const answer = page.locator('.xp article').getByRole('radio').first();
  await answer.click();
  await expect(answer).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByText("Saved on this device. The answer appears once you're back online.")).toBeVisible();
  await page.unroute('**/api/exams/*/answer');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText(/^(Correct\.|The key says [A-D]\.)$/)).toBeVisible();
});

// Library: filter, select many, and study a collection.
const anki = JSON.parse(readFileSync('src/data/anki.json', 'utf8')) as { factId: string }[];

test('the library filters as you type and removes many bookmarks at once', async ({ page }, info) => {
  const ids = anki
    .slice(info.project.name === 'mobile' ? 40 : 30)
    .slice(0, 3)
    .map((a) => a.factId);
  for (const id of ids)
    await page.request.post('/api/marks', { data: { type: 'fact', id, kind: 'bookmark', on: true } });
  await page.goto('/library?type=fact');
  const rows = page.locator('[data-list] [data-row]');
  await page.getByPlaceholder('Filter bookmarks').fill(ids[0]);
  await expect(rows.filter({ visible: true })).toHaveCount(1);
  await page.getByPlaceholder('Filter bookmarks').fill('');
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  for (const id of ids) await page.locator(`[data-row][data-id="${id}"] .bsel input`).check();
  await expect(page.getByText('3 selected')).toBeVisible();
  const remove = page.getByRole('button', { name: 'Remove bookmarks' });
  await remove.click();
  await remove.click();
  await expect(page.getByText('Removed 3 marks')).toBeVisible();
  for (const id of ids) await expect(page.locator(`[data-row][data-id="${id}"]`)).toHaveCount(0);
});

test('a collection can be studied as flashcards or as a quiz', async ({ page }, info) => {
  const r = await page.request.post('/api/collections', { data: { name: `Study me ${info.project.name}` } });
  const { id } = await r.json();
  for (const a of anki.slice(50, 53))
    await page.request.post(`/api/collections/${id}/items`, { data: { type: 'fact', id: a.factId, on: true } });
  await page.goto(`/library/c/${id}`);
  const study = page.getByRole('region', { name: 'Study this collection' });
  await expect(study).toContainText('3 flashcards');
  await study.getByRole('button', { name: 'Flashcards' }).click();
  await expect(page).toHaveURL(new RegExp(`/practice/cards\\?col=${id}`));
  await page.goto(`/library/c/${id}`);
  const quiz = study.getByRole('button', { name: /^Quiz me on/ });
  if (await quiz.count()) {
    await quiz.click();
    await expect(page).toHaveURL(/\/practice\/exam\/\d+$/);
  }
});

// Reading a whole system as one page.
const topicsJson = JSON.parse(readFileSync('src/data/topics.json', 'utf8')) as {
  slug: string;
  system: string;
  title: string;
}[];

test('a system reads as one page, with contents, and marks each topic read when finished', async ({ page }) => {
  const sys = 'chest',
    list = topicsJson.filter((t) => t.system === sys).sort((a, b) => a.title.localeCompare(b.title));
  await page.goto(`/study/${sys}`);
  await page.getByRole('link', { name: 'Read it all' }).click();
  await expect(page).toHaveURL(`/study/${sys}/read`, { timeout: 25_000 });
  await expect(page.locator('article[data-hl-path]')).toHaveCount(list.length);
  const toc = page.getByRole('navigation', { name: 'Topics' });
  await expect(toc.getByRole('link')).toHaveCount(list.length);
  const last = list[list.length - 1];
  const visit = page.waitForRequest((r) => r.url().endsWith('/api/visit') && r.postData()!.includes(last.slug));
  await toc.getByRole('link', { name: last.title }).click();
  await page.locator(`[data-end="${last.slug}"]`).scrollIntoViewIfNeeded();
  await visit; // after a few seconds in the topic with its end on screen
  await expect(toc.getByRole('link', { name: last.title })).toHaveAttribute('data-read', '');
});

test('a highlight whose words moved is found again, and one that is gone waits in the tray', async ({ page }, info) => {
  const t = topicsJson.find((x) => x.system === 'gu')!;
  const path = `/study/gu/${t.slug}`;
  await page.goto(path);
  const line = (await page.locator('.point p.longform').first().innerText()).replace(/\s+/g, ' ').trim();
  const words = line.split(' ').slice(0, 6).join(' ');
  const tag = info.project.name;
  const moved = await page.request.post('/api/highlights', {
    data: { path, quote: words.toUpperCase(), note: `moved ${tag}` },
  });
  const gone = await page.request.post('/api/highlights', {
    data: { path, quote: `words that never were ${tag}`, note: `gone ${tag}` },
  });
  expect(moved.ok() && gone.ok()).toBe(true);
  await page.goto(path);
  await expect(page.locator(`mark.lb-hl[data-hl-id="${(await moved.json()).id}"]`).first()).toBeVisible();
  const tray = page.getByRole('button', { name: /not found on this page/ });
  await tray.click();
  const panel = page.getByRole('region', { name: 'Highlights not found on this page' });
  await expect(panel).toContainText(`words that never were ${tag}`);
  await panel
    .locator('li', { hasText: `words that never were ${tag}` })
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(page.getByText('Highlight deleted')).toBeVisible();
});

test('comparing look-alikes shows what tells them apart and can hide what they share', async ({ page }) => {
  await page.goto('/study/compare');
  await page.locator('a.panel').first().click();
  await expect(page).toHaveURL(/compare\?t=[\w-]+,[\w-]+/);
  const apart = page.getByRole('region', { name: 'Tell them apart' });
  await expect(apart).toBeVisible();
  const only = page.getByRole('button', { name: /Differences only/ });
  if (await only.count()) {
    await only.click();
    await expect(only).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-cmp] [data-shared]').first()).toBeHidden();
  }
});

test('the admin can check the learner model against plain accuracy', async ({ page }) => {
  await page.goto('/admin?tab=radar');
  await page.getByRole('button', { name: 'Run the check' }).click();
  await expect(page.getByText(/Brier score: model|Not enough answered questions/)).toBeVisible();
});

test('the search palette loads only when first opened', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url()));
  await page.goto('/study');
  await page.waitForFunction(() => window.lbPaletteReady === true);
  expect(asked.some((u) => /PaletteDialog/.test(u))).toBe(false);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible();
  expect(asked.some((u) => /PaletteDialog/.test(u))).toBe(true);
  await page.keyboard.type('pneumothorax');
  await expect(page.getByRole('option').first()).toBeVisible({ timeout: 15_000 });
});

test('the post-deploy smoke test passes against this build', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['deploy/smoke.mjs'], {
    env: {
      ...process.env,
      BASE: `http://localhost:${process.env.E2E_PORT || 4400}`,
      DB_PATH: './data/e2e.db',
      TAG: '',
    },
  }).toString();
  expect(out).toContain('smoke test passed');
  expect(out).toContain('ok   home, signed in');
});
