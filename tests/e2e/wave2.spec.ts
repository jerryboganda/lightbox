import { readFileSync } from 'node:fs';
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

test('a builder link carries its topic and count, and Smart 10 starts in one tap', async ({ page }) => {
  await page.goto('/practice/builder?topic=hematometrocolpos&count=5');
  await expect(page.getByRole('button', { name: /Remove topic filter/ })).toBeVisible();
  await expect(page.getByLabel('Questions')).toHaveValue('1'); // only one question tests this topic so far
  await page.goto('/practice');
  await page.getByRole('button', { name: /Smart 10/ }).click();
  await expect(page).toHaveURL(/\/practice\/exam\/\d+$/);
  await expect(page.getByText(/Question 1 of 10/)).toBeVisible();
});

test('results say where the marks went and route on', async ({ page }) => {
  // Keys never reach the browser before an answer, so the test reads them from the content export.
  const bank = JSON.parse(readFileSync('src/data/mcqs.json', 'utf8')) as {
    qid: string;
    key: string;
    options: Record<string, string>;
  }[];
  const r = await page.request.post('/api/exams', {
    data: { mode: 'exam', perQuestion: 60, count: 3, filters: { status: ['keyed'] } },
  });
  const { id } = await r.json();
  const html = await (await page.request.get(`/practice/exam/${id}`)).text();
  const asked = [...new Set([...html.matchAll(/(FEB|AUG)2025-Q[0-9]+/g)].map((m) => m[0]))];
  for (const q of asked) {
    const m = bank.find((x) => x.qid === q)!;
    const wrong = Object.keys(m.options).find((k) => k !== m.key)!;
    await page.request.post(`/api/exams/${id}/answer`, { data: { item: q, choice: wrong } });
  }
  await page.request.post(`/api/exams/${id}/finish`, { data: {} });
  await page.goto(`/practice/exam/${id}`);
  const next = page.getByRole('region', { name: 'What next' });
  await expect(next).toContainText('joined your mistake bank');
  await expect(next.getByRole('link', { name: '10 more like these' })).toHaveAttribute('href', /topic=.*count=10/);
  await page.keyboard.press('j');
  await expect(page.locator('[data-rlist] > li').first()).toBeFocused();
});
