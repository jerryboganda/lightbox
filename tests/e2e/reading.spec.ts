import { expect, test, type Page } from '@playwright/test';

// Reading comfort: large enough text, short enough lines, a quiet default view that follows the account.
const TOPIC = '/study/physics/bremsstrahlung';

/** The smallest font size and the longest rendered line (in characters) among the matched elements. */
const typography = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    let size = 99,
      longest = 0,
      count = 0;
    const range = document.createRange();
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (!el.checkVisibility()) continue;
      count++;
      size = Math.min(size, parseFloat(getComputedStyle(el).fontSize));
      const lines = new Map<number, number>(),
        walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null)
        for (let i = 0; i < node.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = range.getClientRects()[0];
          if (r) lines.set(Math.round(r.top), (lines.get(Math.round(r.top)) ?? 0) + 1);
        }
      longest = Math.max(longest, ...lines.values());
    }
    return { count, size, longest };
  }, selector);

for (const [path, selector] of [
  [TOPIC, '.point p.longform'],
  ['/facts/F-M-001', '.statement'],
  ['/sources/final-imm-feb-2025-2/9', '.ptext .lt'],
  ['/facts', '#main li .longform'],
  ['/review', '#main .longform'],
  ['/study/chest/print', '.longform'],
  ['/library/high-yield', '.longform'],
])
  test(`long text on ${path} is at least 16px with lines of 70 characters or fewer`, async ({ page }) => {
    // The high-yield sheet lists weak spots, so give it one (and take it back).
    const weak = (on: boolean) =>
      page.request.post('/api/marks', { data: { type: 'fact', id: 'F-M-002', kind: 'weak', on } });
    if (path === '/library/high-yield') expect((await weak(true)).ok()).toBe(true);
    await page.goto(path);
    await expect(page.locator(selector).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const t = await typography(page, selector);
    expect(t.count).toBeGreaterThan(0);
    expect(t.size).toBeGreaterThanOrEqual(16);
    expect(t.longest).toBeLessThanOrEqual(70);
    if (path === '/library/high-yield') await weak(false);
  });

const savedToAccount = (page: Page) => page.waitForResponse((r) => r.url().endsWith('/api/account/prefs') && r.ok());

test('notes are quiet by default, show IDs on tap, and the detailed view follows the account', async ({
  page,
  isMobile,
}) => {
  await page.goto(TOPIC);
  const line = page.locator('#main .point').first(),
    chip = line.locator('.factchip').first();
  await expect(chip).toBeHidden();
  await line.locator('[data-line-toggle]').click();
  await expect(chip).toBeVisible();
  if (isMobile) expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Lines not tapped keep their routine badges out of the way.
  const routine = page.locator('#main .point:not(.ids-open) .badge:is(.s-cited, .s-agreed)');
  expect(await routine.count()).toBeGreaterThan(0);
  await expect(routine.filter({ visible: true })).toHaveCount(0);

  await Promise.all([savedToAccount(page), page.getByRole('radio', { name: 'Detailed' }).click()]);
  await expect(page.locator('#main .point .factchip').nth(1)).toBeVisible();
  await page.evaluate(() => localStorage.clear()); // another device
  await page.reload();
  await expect(page.locator('#main .point .factchip').nth(1)).toBeVisible();
  await Promise.all([savedToAccount(page), page.getByRole('radio', { name: 'Quiet' }).click()]);
  await expect(page.locator('#main .point .factchip').nth(1)).toBeHidden();
});

test('the status key opens on tap and explains each colour', async ({ page }) => {
  await page.goto(TOPIC);
  await page.getByRole('button', { name: 'Status key' }).click();
  const key = page.locator('[popover]:popover-open');
  await expect(key).toContainText('Unchecked');
  await expect(key).toContainText('No source found');
  const box = (await key.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(8); // centred
});
