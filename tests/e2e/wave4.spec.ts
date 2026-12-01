import { expect, test, type Page } from '@playwright/test';

// Viva mode works without AI (reveal and self-grade); admins can pre-generate shared answers once AI is on.
const hydrated = (page: Page, name: string) =>
  page.waitForFunction(
    (n) =>
      [...document.querySelectorAll('astro-island')].some(
        (i) => i.getAttribute('component-url')?.includes(n) && !i.hasAttribute('ssr'),
      ),
    name,
  );

test('a viva from a topic asks its cards, takes the grade and marks misses as weak', async ({ page }) => {
  await page.goto('/study/chest/lobe-collapse-silhouette-signs');
  await page.locator('summary', { hasText: 'More' }).click();
  await page.getByRole('link', { name: /Viva me/ }).click();
  await expect(page).toHaveURL(/\/tutor\/viva\?topic=lobe-collapse-silhouette-signs$/);
  await hydrated(page, 'VivaPlayer');
  const total = Number((await page.getByText(/^Question \d+ of \d+$/).textContent())!.match(/of (\d+)/)![1]);
  for (let i = 0; i < total; i++) {
    await page.getByLabel('Your answer, as you would say it').fill('I am not sure');
    await page.getByRole('button', { name: 'Reveal the answer' }).click();
    await expect(page.getByText('The card', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: i === 0 ? 'Got it' : 'Missed' }).click();
  }
  await expect(page.getByRole('heading', { name: `Score 1 / ${total}` })).toBeVisible();
  if (total > 1) {
    await expect(page.getByText(/now (a )?weak spots?/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Learn these cards' })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Another viva' }).click();
  await expect(page.getByText(/^Question 1 of \d+$/)).toBeVisible();
});

test('admins see what is left to pre-generate', async ({ page }) => {
  await page.goto('/admin?tab=ai');
  const box = page.getByRole('region', { name: 'Pre-generate shared answers' });
  await box.scrollIntoViewIfNeeded(); // the panel loads once it is on screen
  await expect(
    box.getByText(/Still to make: Topic aids \d+ · Fact explanations \d+ · Mistake explanations \d+/),
  ).toBeVisible({
    timeout: 15_000,
  });
  if (!process.env.OPENCODE_API_KEY) await expect(box.getByText('AI is not configured on this server.')).toBeVisible();
});
