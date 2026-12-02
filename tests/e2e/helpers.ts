import type { Page } from '@playwright/test';

/**
 * Waits until the page is still: no one-off animation running on the page clock (looping and scroll-linked ones
 * never end), no element mid-fade under an inline opacity, and no AI answer still streaming (aria-busy). Contrast is
 * judged on the settled page: a badge still fading in reads as low contrast on a slow runner. Gives up after `ms`.
 */
export async function settle(page: Page, ms = 4000) {
  await page
    .waitForFunction(
      () => {
        const moving = document
          .getAnimations()
          .some(
            (x) =>
              x.playState === 'running' &&
              x.timeline === document.timeline &&
              x.effect?.getTiming().iterations !== Infinity,
          );
        const fading = [...document.querySelectorAll<HTMLElement>('[style*="opacity"]')].some((e) => {
          const o = Number(getComputedStyle(e).opacity);
          return o > 0.02 && o < 0.98;
        });
        // Islands that hydrate on load or idle may still add something that fades in (the study timer's pill).
        const waking = !!document.querySelector('astro-island[ssr][client="load"], astro-island[ssr][client="idle"]');
        const still = !moving && !fading && !waking && !document.querySelector('[aria-busy="true"]');
        // Still for three polls in a row (300 ms), so something mounting right after a quiet moment is caught.
        const w = window as unknown as { __lbStill?: number };
        w.__lbStill = still ? (w.__lbStill ?? 0) + 1 : 0;
        return w.__lbStill >= 3;
      },
      undefined,
      { timeout: ms, polling: 100 },
    )
    .catch(() => {});
}
