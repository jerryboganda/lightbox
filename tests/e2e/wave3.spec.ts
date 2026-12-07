import { expect, test, type Page } from '@playwright/test';
import stats from '../../src/data/stats.json' with { type: 'json' };

// The one-tap day: Home leads with one action, steps tick themselves off, end screens lead to the next step, and a
// card can wait until tomorrow.
const hydrated = (page: Page, name: string) =>
  page.waitForFunction(
    (n) =>
      [...document.querySelectorAll('astro-island')].some(
        (i) => i.getAttribute('component-url')?.includes(n) && !i.hasAttribute('ssr'),
      ),
    name,
  );

test('Home leads with one sentence and one button, and the data tiles live on About the data', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-coach]')).toHaveText(/\w/);
  await expect(
    page.getByRole('region', { name: 'Your plan for today' }).getByRole('button', { name: /^(Start|Continue) ·/ }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Needs your judgement' })).toHaveCount(0);
  await page.getByRole('link', { name: /About the data/ }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { name: 'Needs your judgement' })).toBeVisible();
  await expect(page.getByText('Corpus processed')).toBeVisible();
  const summary = `${stats.pilotFiles} of ${stats.files - stats.duplicates} unique source files processed across ${stats.units} pages, slides, and images.`;
  await expect(page.getByText(summary)).toBeVisible();
  await page.getByRole('link', { name: 'Pipeline explorer' }).click();
  await expect(page.getByRole('heading', { name: 'Pipeline explorer' })).toBeVisible();
  await expect(page.getByText(summary)).toBeVisible();
});

test('unchecked facts can be browsed in pages', async ({ page }) => {
  await page.goto('/about#unchecked');
  const facts = page.locator('#unchecked');
  await expect(facts.getByRole('listitem')).toHaveCount(48);
  const first = await facts.getByRole('listitem').first().textContent();
  await facts.getByRole('link', { name: 'Next', exact: true }).click();
  await expect(page).toHaveURL(/\?uncheckedPage=2#unchecked$/);
  await expect(facts.getByRole('listitem')).toHaveCount(48);
  await expect(facts.getByRole('listitem').first()).not.toHaveText(first!);
});

test('any budget from 10 to 240 minutes makes a plan of that length', async ({ page, isMobile }) => {
  const m = isMobile ? '50' : '45'; // the two runs share one database (each with its own account)
  await page.goto('/');
  await hydrated(page, 'SmartToday');
  const group = page.getByRole('radiogroup', { name: 'Time you have today' });
  await group.getByRole('radio').last().click(); // Other (or the custom time already set today)
  await page.getByLabel('Minutes today, 10 to 240').fill(m);
  await page.getByRole('button', { name: 'Set', exact: true }).click();
  await expect(group.getByRole('radio', { name: m + ' min' })).toHaveAttribute('aria-checked', 'true');
  await page.reload();
  await expect(group.getByRole('radio', { name: m + ' min' })).toHaveAttribute('aria-checked', 'true'); // kept for the day
});

test('Not now moves a card to tomorrow and Undo brings it back', async ({ page }) => {
  await page.goto('/practice/cards?only=new&limit=3');
  await hydrated(page, 'Flashcards');
  const front = () => page.locator('.face:not(.back) p').last().textContent();
  await expect(page.getByRole('button', { name: 'Show answer' })).toBeVisible();
  const first = await front();
  await page.getByRole('button', { name: /^Not now/ }).click();
  await expect(page.getByText('Moved to tomorrow')).toBeVisible();
  await expect.poll(front).not.toBe(first);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(front).toBe(first);
});

test('the end of a session offers the next step of the plan, and Enter starts it', async ({ page }) => {
  await page.goto('/practice/cards?only=new&limit=1');
  await hydrated(page, 'Flashcards');
  await page.getByRole('button', { name: 'Show answer' }).click();
  await page.getByRole('button', { name: /^Easy/ }).click(); // Easy: the card does not come back this session
  const next = page.getByRole('group', { name: "Next in today's plan" });
  await expect(next).toBeVisible();
  const before = page.url();
  await page.locator('body').press('Enter');
  await page.waitForURL((u) => u.href !== before);
});

test('reading a topic counts as study time without the timer', async ({ page }) => {
  await page.clock.install();
  await page.goto('/study/chest/tracheal-diverticulum');
  await page.mouse.wheel(0, 200);
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/activity') && r.method() === 'POST');
  await page.clock.runFor(30_000);
  await page.evaluate(() => document.dispatchEvent(new Event('astro:before-preparation')));
  const body = (await sent).postDataJSON();
  expect(body).toMatchObject({ kind: 'read' });
  expect(body.seconds).toBeGreaterThanOrEqual(10);
});
