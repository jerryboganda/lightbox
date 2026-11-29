import { expect, test, type Page } from '@playwright/test';

// Every screen has a way back, forward or out, and a mistake is one tap from being undone.
const quiz = async (page: Page, data: object) => {
  const r = await page.request.post('/api/exams', { data });
  expect(r.status()).toBe(201);
  return (await r.json()).id as number;
};
const toacs = async (page: Page, baseURL: string) => {
  const r = await page.request.post('/api/toacs', {
    form: { count: '5', seconds: '60', group: '' },
    headers: { origin: baseURL },
    maxRedirects: 0,
  });
  return Number(r.headers().location.match(/(\d+)$/)![1]);
};

test('an unknown address shows the app with a way home', async ({ page }) => {
  const r = await page.goto('/no-such-page');
  expect(r!.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await page.getByRole('link', { name: 'Home' }).first().click();
  await expect(page).toHaveURL(/\/$/);
});

test('on a phone, a deep page links back to its parent', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only: the breadcrumbs are hidden there');
  await page.goto('/facts/F-M-001');
  await page.getByRole('link', { name: 'Back to Facts' }).click();
  await expect(page).toHaveURL(/\/facts$/);
  await page.getByRole('button', { name: 'More pages' }).click();
  await expect(page.getByRole('link', { name: 'Sources' }).last()).toBeVisible();
});

test('a TOACS grade can be undone, and stations can be revisited', async ({ page, baseURL }) => {
  const id = await toacs(page, baseURL!);
  await page.goto(`/practice/toacs/${id}`);
  await page.getByRole('button', { name: 'Reveal model answer' }).click();
  await page.getByRole('button', { name: /Missed/ }).click();
  await expect(page.getByRole('heading', { name: 'Station 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'Station 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Got it/ })).toBeVisible(); // answer open, ready to regrade
  await page.getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByRole('heading', { name: 'Station 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Station 3' }).click();
  await expect(page.getByRole('heading', { name: 'Station 3' })).toBeVisible();
});

test('the last question of a set ends with a summary and ways on', async ({ page }) => {
  await page.goto('/practice/mcq?q=AUG2025-Q108');
  await page.waitForLoadState('networkidle');
  const option = page.getByRole('radiogroup', { name: 'Options' }).getByRole('radio').first();
  await option.click();
  await expect(option).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Check answer' }).click();
  const end = page.getByRole('region', { name: 'End of this set' });
  await expect(end).toBeVisible();
  await end.getByRole('button', { name: 'Back to the first question' }).click();
  await expect(page.getByText(/^Question 1 of/)).toBeVisible();
});

test('every session and every poll can be found again', async ({ page }) => {
  const title = `Old session ${Date.now()}`;
  await quiz(page, { mode: 'quiz', count: 1, filters: { status: ['keyed'] }, title });
  for (let k = 0; k < 6; k++) await quiz(page, { mode: 'quiz', count: 1, filters: { status: ['keyed'] } });
  await page.goto('/practice');
  await expect(page.getByRole('link', { name: new RegExp(title) })).toHaveCount(0);
  await page.getByRole('link', { name: 'All sessions' }).click();
  await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  await page.goto('/class');
  await page.getByRole('link', { name: /All polls/ }).click();
  await expect(page.getByRole('heading', { name: 'Class polls', level: 1 })).toBeVisible();
});
