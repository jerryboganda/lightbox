import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
// Counts come from the content export, not the tests.
const stats = JSON.parse(readFileSync('src/data/stats.json', 'utf8')) as {
  facts: number;
  unchecked: number;
  anki: number;
};
import fs from 'node:fs';

// Links that open exactly what they name, and screens that say what went wrong instead of loading forever.
const mcqs = JSON.parse(fs.readFileSync('src/data/mcqs.json', 'utf8')) as {
  qid: string;
  options: Record<string, string>;
  keyEvidence: string;
}[];
// No options and no answer line: only its paper page can show it.
const unplayable = mcqs.find((m) => Object.keys(m.options).length < 2 && !m.keyEvidence)!.qid;
const openPalette = async (page: Page, isMobile: boolean) => {
  await page.waitForLoadState('networkidle');
  if (isMobile) await page.getByRole('button', { name: /Search/ }).click();
  else await page.keyboard.press('Control+k');
  return page.getByPlaceholder(new RegExp(`Search ${stats.facts} facts`));
};
/** Fails the first request to `path`, then lets the rest through. */
const failOnce = async (page: Page, path: string) => {
  let failed = false;
  await page.route(`**${path}`, async (route) => {
    if (failed) return route.continue();
    failed = true;
    await route.fulfill({ status: 500, body: 'down' });
  });
};

test('a fact found by search opens its own page', async ({ page, isMobile }) => {
  await page.goto('/');
  const input = await openPalette(page, isMobile);
  await input.fill('F-M-014');
  await page
    .getByRole('option', { name: /F-M-014/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/facts\/F-M-014$/);
});

test('a question the player cannot show says so and links to its paper page', async ({ page }) => {
  await page.goto(`/practice/mcq?q=${unplayable}`);
  await expect(page.getByText(`${unplayable} is not in the question bank`)).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await page.getByRole('link', { name: 'Open its paper page' }).click();
  await expect(page).toHaveURL(/\/sources\/[a-z0-9-]+\/\d+$/);
});

test('search that fails to load offers a retry', async ({ page, isMobile }) => {
  await failOnce(page, '/api/search-index');
  await page.goto('/');
  const input = await openPalette(page, isMobile);
  await input.fill('tracheal diverticulum');
  const [retried] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/search-index'),
    page.getByRole('option', { name: /Check your connection and try again/ }).click(),
  ]);
  expect(retried.ok()).toBe(true);
  await expect(page.getByRole('option', { name: /Tracheal diverticulum/ }).first()).toBeVisible({ timeout: 15_000 });
});

test('a fact list that fails to load offers a retry', async ({ page }) => {
  await failOnce(page, '/api/data/facts');
  await page.goto('/facts');
  await expect(page.getByRole('alert')).toContainText('Could not load the facts');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(new RegExp(`Showing \\d+ of ${stats.facts} facts`))).toBeVisible();
});

const startExam = async (page: Page, data: object) => {
  const r = await page.request.post('/api/exams', { data: { count: 2, filters: { status: ['keyed'] }, ...data } });
  expect(r.status()).toBe(201);
  return (await r.json()).id as number;
};

test('exam mode starts from keyed questions and an unkeyed paper is practice only', async ({ page }) => {
  await page.goto('/practice/builder?mode=exam');
  await expect(page.getByRole('button', { name: /^Has a key/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Full paper IMM Aug 2025/ })).toContainText('practice only');
  await page.getByRole('radio', { name: 'Practice' }).click();
  await expect(page.getByRole('button', { name: /^Has a key/ })).toHaveAttribute('aria-pressed', 'false');
});

test('exam answers given offline survive a reload', async ({ page }) => {
  const id = await startExam(page, { mode: 'exam', perQuestion: 600 });
  await page.goto(`/practice/exam/${id}`);
  await page.route('**/api/exams/*/answer', (route) => route.abort());
  await page.getByRole('radio').first().click();
  await expect(page.getByText('Not saved yet, retrying')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true');
  await page.unroute('**/api/exams/*/answer');
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/answer') && r.ok()), page.reload()]);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true'); // the server has it
});

test('a practice quiz finishes itself when every question is checked', async ({ page }) => {
  const id = await startExam(page, { mode: 'quiz' });
  await page.goto(`/practice/exam/${id}`);
  await expect(page.locator('astro-island[component-url*="ExamPlayer"]:not([ssr])')).toHaveCount(1);
  for (const k of [1, 2]) {
    await expect(page.getByText(`Question ${k} of 2`)).toBeVisible();
    const answer = page.getByRole('radio').first();
    await answer.click();
    await expect(answer).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Check answer' }).click();
    if (k === 1) await page.getByRole('button', { name: 'Next' }).click();
  }
  await expect(page.getByText('This session is finished and counted.', { exact: false })).toBeVisible();
  await page
    .getByRole('button', { name: /See results/ })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
});

test('flashcards open from the saved copy when the connection is gone', async ({ page }) => {
  await page.goto('/practice/cards');
  await expect(
    page.getByRole('button', { name: /Show answer/ }).or(page.getByText('Nothing due right now')),
  ).toBeVisible();
  for (const api of ['**/api/srs/queue*', '**/api/data/anki']) await page.route(api, (r) => r.abort());
  await page.reload();
  await expect(page.getByText(/Offline: these are the cards saved on this device/)).toBeVisible();
});

test('flashcards that cannot load say so and retry', async ({ page }) => {
  await page.route('**/api/srs/queue*', (r) => r.abort());
  await page.goto('/practice/cards');
  await expect(page.getByRole('alert')).toContainText('Could not load your flashcards');
  await page.unroute('**/api/srs/queue*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('an oversized request is refused', async ({ page }) => {
  const r = await page.request.post('/api/exams', {
    data: { mode: 'quiz', count: 1, filters: {}, title: 'x'.repeat(2_000_000) },
  });
  expect(r.status()).toBeGreaterThanOrEqual(400);
});

test('only a page that is opened counts as a visit', async ({ page, isMobile }) => {
  const path = isMobile ? '/facts/F-M-004' : '/facts/F-M-003'; // the runs share one database
  const recent = () =>
    page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /Continue where you left off|Start here/ }) })
      .locator(`a[href="${path}"]`);
  await page.request.get(path); // what a prefetch does
  await page.goto('/');
  await expect(recent()).toHaveCount(0);
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/visit') && r.status() === 204),
    page.goto(path),
  ]);
  await page.goto('/');
  await expect(recent().first()).toBeVisible();
});

test('flashcards can go back to re-rate a card, and skip one for later', async ({ page }) => {
  await page.goto('/practice/cards?only=new&limit=3');
  const front = () => page.locator('.face:not(.back) p').last().textContent();
  await page.getByRole('button', { name: 'Show answer' }).click();
  const first = await front();
  await page.getByRole('button', { name: /^Easy/ }).click();
  await expect(page.getByText(/^1 \//)).toBeVisible();
  await page.getByRole('button', { name: /^Back/ }).click();
  await expect(page.getByText(/^0 \//)).toBeVisible();
  await expect.poll(front).toBe(first);
  await expect(page.getByRole('button', { name: /^Good/ })).toBeEnabled(); // answer showing, ready to re-rate
  await page.keyboard.press('ArrowRight');
  await expect.poll(front).not.toBe(first);
});
