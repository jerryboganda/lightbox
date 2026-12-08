import { expect, test } from '@playwright/test';

// Reading and finding: exam traps vs data quality, abbreviations, the fact hub, rapid-review sheets, search over
// your own notes.
test('Exam traps keep the traps; unchecked facts live on About the data', async ({ page }) => {
  await page.goto('/review');
  await expect(page.getByRole('heading', { level: 1, name: 'Exam traps' })).toBeVisible();
  await expect(page.locator('#unchecked')).toHaveCount(0);
  await page.goto('/about#unchecked');
  await expect(page.getByRole('heading', { name: 'Unchecked facts' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Not answered blind' })).toBeVisible();
});

test('a note explains its abbreviations and the fact page links back to its line', async ({ page }) => {
  await page.goto('/study/chest/lobe-collapse-silhouette-signs');
  const ab = page.locator('abbr[title]').first();
  await expect(ab).toHaveAttribute('title', /\w/);
  const fact = await page.locator('.point[data-fact]').first().getAttribute('data-fact');
  await page.goto(`/facts/${fact}`);
  await expect(page.getByText(/Not in your deck yet\.|In your deck|Your recall now/)).toBeVisible();
  const back = page.locator(`a[href$="#f-${fact}"]`).first();
  await back.click();
  await expect(page).toHaveURL(new RegExp(`#f-${fact}$`));
  await expect(page.locator(`#f-${fact}`)).toHaveCount(1);
});

test('rapid-review sheets cover the numbers until tapped', async ({ page }) => {
  await page.goto('/study/physics');
  await page.getByRole('link', { name: 'Rapid review' }).click();
  await expect(page).toHaveURL(/\/study\/physics\/sheets/);
  await page.getByRole('button', { name: 'Cover' }).click();
  const first = page.locator('.cv').first();
  await expect(first).toHaveCSS('filter', /blur/);
  await first.click();
  await expect(first).toHaveCSS('filter', 'none');
});

test('Ctrl K finds your own notes', async ({ page, isMobile }) => {
  const word = `zebra${isMobile ? 'm' : 'd'}${Date.now() % 100000}`;
  expect(
    (
      await page.request.put('/api/notes', {
        data: { type: 'topic', id: 'lobe-collapse-silhouette-signs', body: `Remember ${word}` },
      })
    ).ok(),
  ).toBe(true);
  let releaseSharedIndex!: () => void;
  const sharedIndex = new Promise<void>((resolve) => {
    releaseSharedIndex = resolve;
  });
  await page.route('**/api/search-index', async (route) => {
    await sharedIndex;
    await route.continue();
  });
  await page.goto('/study');
  try {
    if (isMobile) await page.getByRole('button', { name: /Search/ }).click();
    else await page.keyboard.press('Control+k');
    await page.getByPlaceholder(/Search/).fill(word);
    await expect(page.getByRole('option', { name: new RegExp(word) })).toBeVisible();
  } finally {
    releaseSharedIndex();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
