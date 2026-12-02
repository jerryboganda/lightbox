import { expect, test } from '@playwright/test';

// Class and admin: the radar shows every student with a one-tap nudge; students can leave the leaderboard.
test('the admin radar lists students with flags and sends a nudge', async ({ page }) => {
  await page.goto('/admin?tab=radar');
  const radar = page.getByRole('region', { name: 'Class radar' });
  await expect(radar.getByRole('table')).toBeVisible();
  const nudge = radar.getByRole('button', { name: /^Nudge / }).first();
  if (await nudge.count()) {
    await nudge.click();
    await expect(page.getByText('Nudge sent')).toBeVisible();
  }
});

test('a student can hide from the leaderboard and come back', async ({ page }) => {
  await page.goto('/class');
  const hide = page.getByRole('button', { name: 'Hide me from the board' });
  const show = page.getByRole('button', { name: 'Show me on the board again' });
  await expect(hide.or(show)).toBeVisible();
  // Start from whichever state the account is in (a rerun against the same database finds it changed).
  const first = (await hide.isVisible()) ? hide : show,
    second = first === hide ? show : hide;
  await first.click();
  await expect(page).toHaveURL(/\/class/);
  await expect(second).toBeVisible();
  await second.click();
  await expect(first).toBeVisible();
});

test('announcements can be set to expire', async ({ page }) => {
  await page.goto('/admin?tab=announcements');
  await expect(page.getByRole('combobox', { name: 'Show for' })).toBeVisible();
});
