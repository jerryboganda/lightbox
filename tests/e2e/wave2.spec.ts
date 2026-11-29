import { expect, test, type Page } from '@playwright/test';

// Practice that teaches: recall mode, fair disputed keys and the same feedback everywhere.
const hydrated = (page: Page, name: string) =>
  page.waitForFunction(
    (n) =>
      [...document.querySelectorAll('astro-island')].some(
        (i) => i.getAttribute('component-url')?.includes(n) && !i.hasAttribute('ssr'),
      ),
    name,
  );

test('a question without options is practised in recall mode and graded by the student', async ({ page, isMobile }) => {
  const qid = isMobile ? 'AUG2025-Q02' : 'AUG2025-Q01'; // the two runs share one database
  await page.goto('/practice/mcq?q=' + qid);
  await page.getByRole('link', { name: 'Practise it in recall mode' }).click();
  await expect(page).toHaveURL(new RegExp(`/practice/recall\\?q=${qid}$`));
  await hydrated(page, 'RecallPlayer');
  await page.getByRole('button', { name: "Reveal the paper's answer" }).click();
  await expect(page.getByText('Answer line in the paper')).toBeVisible();
  await page.getByRole('button', { name: /Missed/ }).click();
  await expect(page.getByText(/It comes back tomorrow/)).toBeVisible();
  await page.getByRole('button', { name: 'Previous question' }).click();
  await expect(page.getByText('last: missed')).toBeVisible();
});

test('a disputed key is shown as two positions and not scored', async ({ page }) => {
  await page.goto('/practice/mcq?q=FEB2025-Q14');
  await hydrated(page, 'McqPlayer');
  await page
    .getByRole('radiogroup', { name: 'Options' })
    .getByRole('radio', { name: /Anechoic rim/ })
    .click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByText('Unscored: the key is disputed.')).toBeVisible();
  await expect(page.getByText('Printed key:')).toBeVisible();
  await expect(page.getByText(/Added to your mistakes/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Printed key D or your C/ })).toBeVisible();
});

test('a practice quiz asks how sure you are and shows the same feedback as the bank', async ({ page }) => {
  const r = await page.request.post('/api/exams', { data: { mode: 'quiz', count: 1, filters: { status: ['keyed'] } } });
  const { id } = await r.json();
  await page.goto(`/practice/exam/${id}`);
  await hydrated(page, 'ExamPlayer');
  await page.getByRole('radio', { name: 'Guess' }).click();
  await page.getByRole('radiogroup').first().getByRole('radio').first().click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByText(/^Correct\.$|^The key says/)).toBeVisible();
  await expect(page.getByText('Answer line in the source', { exact: false })).toBeVisible();
});
