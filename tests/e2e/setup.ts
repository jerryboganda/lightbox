import { expect, test } from '@playwright/test';

test('first sign-in forces a new password', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Username').fill('e2e');
  await page.getByLabel('Password', { exact: true }).fill('e2e-initial-pass-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/account\?first=1/);
  await page.getByLabel('Temporary password').fill('e2e-initial-pass-1');
  await page.getByLabel('New password', { exact: true }).fill('e2e-chosen-pass-2');
  await page.getByLabel('Repeat new password').fill('e2e-chosen-pass-2');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E');
  await page.context().storageState({ path: 'test-results/auth.json' });
});

// The mobile run gets its own admin account, so neither run starts from what the other left behind.
test('a second account for the mobile run', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: 'test-results/auth.json' });
  const r = await admin.request.post('/api/admin/users', {
    data: { username: 'e2e-m', displayName: 'E2E Mobile', role: 'admin' },
  });
  expect(r.status()).toBe(201);
  const { password } = await r.json();
  await admin.close();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Username').fill('e2e-m');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/account\?first=1/);
  await page.getByLabel('Temporary password').fill(password);
  await page.getByLabel('New password', { exact: true }).fill('e2e-mobile-pass-2');
  await page.getByLabel('Repeat new password').fill('e2e-mobile-pass-2');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).not.toHaveURL(/first=1/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E');
  await ctx.storageState({ path: 'test-results/auth-mobile.json' });
  await ctx.close();
});
