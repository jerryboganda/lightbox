import { expect, test } from '@playwright/test';

// One learner model: self-tests count, readiness says what to do, and an exam date gets a run-up plan.
test('a Quick check answer counts toward mastery, which the note then shows', async ({ page }) => {
  await page.goto('/study/chest/lobe-collapse-silhouette-signs');
  const card = page.locator('#quick-check details').first();
  await card.locator('summary').click();
  await card.getByRole('button', { name: "Didn't" }).click();
  await expect(card.getByText('Noted: it counts toward your weak spots.')).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^Mastery \d+%$/)).toBeVisible();
});

test('every readiness part says what raises it, and an exam date gets a run-up', async ({ page }) => {
  const g = await (await page.request.get('/api/goals')).json();
  const exam = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  expect((await page.request.put('/api/goals', { data: { ...g.goals, examDate: exam } })).status()).toBe(200);
  try {
    await page.goto('/analytics');
    const ready = page.locator('#readiness');
    for (const label of ['Learn 20 new cards', 'Review due cards', 'Retry your mistakes', 'Study today'])
      await expect(ready.getByRole('link', { name: new RegExp(`^${label}`) })).toBeVisible();
    await expect(ready.getByText(/this week/i).first()).toBeVisible();
    const road = page.locator('#roadmap');
    await expect(road.getByText('Build', { exact: true })).toBeVisible();
    await expect(road.getByRole('list', { name: 'New cards this week by system' })).toBeVisible();
    await page.goto('/');
    await expect(page.getByText(/^Build phase: \d+ new cards this week$/)).toBeVisible();
  } finally {
    await page.request.put('/api/goals', { data: g.goals }); // the other specs share this account
  }
});
