import { expect, test, type Page } from '@playwright/test';
import { signIn, SEEDED_ADMIN } from './helpers/auth';

/**
 * Mobile navigation drawer lifecycle on a real phone viewport with real
 * browser history (mobile project only — every drawer trigger is
 * `md:hidden`):
 *
 * - Tapping a drawer link reliably reaches the destination; the drawer
 *   close must not issue a competing `history.back()` that undoes the
 *   navigation, and must not leave a stale sentinel entry behind (exactly
 *   one Back afterwards returns to the page before the drawer opened).
 * - Back with the drawer open closes ONLY the drawer; the next Back is
 *   ordinary navigation again.
 * - Repeated open/close cycles accumulate no stale entries.
 * - Tapping the current page's own link closes the drawer and pops the
 *   sentinel (no dead Back press).
 * - The nav list scrolls natively (touch) between a fixed brand header
 *   and profile footer on a short viewport, and the bottom quick nav
 *   (z-40, underneath the sheet's z-50) never intercepts drawer taps.
 *
 * Links are the real rendered drawer links — nothing is mocked.
 */

const DRAWER_SELECTOR = '[data-mobile-navigation-drawer]';

function bottomMenuButton(page: Page) {
  // CSS locator on purpose: while the modal drawer is open, Radix marks
  // everything outside it aria-hidden, which removes the button from
  // role-based queries entirely.
  return page.locator('.mobile-bottom-nav button[aria-label$="menu"]');
}

function drawerDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Navigation' });
}

async function openDrawer(page: Page) {
  await bottomMenuButton(page).click();
  const drawer = drawerDialog(page);
  await expect(drawer).toBeVisible();
  await expect(bottomMenuButton(page)).toHaveAttribute('aria-expanded', 'true');
  return drawer;
}

/**
 * Sign in and build a known history stack ending at /overview with
 * /products immediately beneath it, so "one Back" assertions are exact:
 * [..., /products, /overview(current)].
 */
async function signInWithKnownStack(page: Page) {
  await signIn(page, SEEDED_ADMIN);
  await page.goto('/products');
  await page.goto('/overview');
  await expect(page).toHaveURL(/\/overview$/);
}

test('mobile: drawer link tap reaches the destination; Back/Forward cross it exactly once', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signInWithKnownStack(page);

  const drawer = await openDrawer(page);
  await drawer.getByRole('link', { name: 'Orders' }).click();

  await expect(page).toHaveURL(/\/orders$/);
  await expect(drawerDialog(page)).toBeHidden();
  await expect(bottomMenuButton(page)).toHaveAttribute('aria-expanded', 'false');

  // The navigation replaced the drawer sentinel: a single Back returns to
  // the page the drawer was opened from (no dead press, no bounce).
  await page.goBack();
  await expect(page).toHaveURL(/\/overview$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/orders$/);
});

test('mobile: Back closes the drawer only; the next Back navigates normally', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signInWithKnownStack(page);

  await openDrawer(page);

  await page.goBack();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(drawerDialog(page)).toBeHidden();
  await expect(bottomMenuButton(page)).toHaveAttribute('aria-expanded', 'false');

  await page.goBack();
  await expect(page).toHaveURL(/\/products$/);
});

test('mobile: repeated open/close cycles leave no stale history entries', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signInWithKnownStack(page);

  for (let i = 0; i < 3; i++) {
    const drawer = await openDrawer(page);
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(drawerDialog(page)).toBeHidden();
  }

  // One Back leaves /overview immediately — no sentinel residue to burn.
  await page.goBack();
  await expect(page).toHaveURL(/\/products$/);
});

test('mobile: tapping the current page link closes the drawer without a dead Back press', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signInWithKnownStack(page);

  const drawer = await openDrawer(page);
  await drawer.getByRole('link', { name: 'Overview' }).click();

  await expect(page).toHaveURL(/\/overview$/);
  await expect(drawerDialog(page)).toBeHidden();

  await page.goBack();
  await expect(page).toHaveURL(/\/products$/);
});

test('mobile: quick navigation underneath never intercepts a drawer item tap', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signInWithKnownStack(page);

  const drawer = await openDrawer(page);
  // Playwright's click already asserts the hit target is the link itself;
  // the tap must land on the drawer item, not the fixed bottom nav below it.
  await drawer.getByRole('link', { name: 'Products' }).click();

  await expect(page).toHaveURL(/\/products$/);
  await expect(drawerDialog(page)).toBeHidden();
});

test('mobile: drawer list touch-scrolls between fixed header and footer on a short viewport', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await page.setViewportSize({ width: 390, height: 480 });
  await signInWithKnownStack(page);

  const drawer = await openDrawer(page);
  const nav = drawer.getByRole('navigation', { name: 'Main navigation' });
  const scroller = page.locator(`${DRAWER_SELECTOR} div.overflow-y-auto`);
  await expect(scroller).toBeVisible();

  const metrics = await scroller.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollTop: el.scrollTop,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  // Fixed frame: the list starts below the 4rem brand header and the
  // profile footer stays on screen at the bottom of the short viewport.
  const scrollerBox = await scroller.boundingBox();
  expect(scrollerBox).not.toBeNull();
  expect(scrollerBox!.y).toBeGreaterThanOrEqual(63);
  const profileBox = await drawer.locator('a[href="/profile"]').boundingBox();
  expect(profileBox).not.toBeNull();
  expect(profileBox!.y + profileBox!.height).toBeLessThanOrEqual(480);

  // A genuine touch drag (CDP touch events) scrolls the list natively.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: 160, y: 380, id: 1 }],
  });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 160, y: 380 - i * 20, id: 1 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(
    (selector) => {
      const el = document.querySelector(selector);
      return (el?.scrollTop ?? 0) > 100;
    },
    `${DRAWER_SELECTOR} div.overflow-y-auto`,
    { timeout: 5_000 },
  );

  // The last group is reachable at the bottom of the list and tappable.
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const activity = nav.getByRole('link', { name: 'Activity' });
  await expect(activity).toBeVisible();
  await activity.click();
  await expect(page).toHaveURL(/\/activity$/);
  await expect(drawerDialog(page)).toBeHidden();
});

test('mobile: bottom quick nav stays pinned at the visible bottom edge while scrolling in both directions', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signInWithKnownStack(page);
  // The orders list is long enough to scroll on a phone viewport; a short
  // viewport guarantees the document overflows even if seeded data is light.
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto('/orders');
  await expect(page).toHaveURL(/\/orders$/);
  await expect(bottomMenuButton(page)).toBeVisible();

  const nav = page.locator('.mobile-bottom-nav');
  const box = async () => {
    const rect = await nav.boundingBox();
    expect(rect, 'bottom nav has a real bounding box while scrolling').not.toBeNull();
    return { ...rect!, display: await nav.evaluate((el) => getComputedStyle(el).display) };
  };

  // A transitory toolbar collapse (browser chrome hiding) used to be misread
  // as a keyboard and hid the nav mid-scroll. The nav must keep its bounding
  // box pinned to the visible bottom edge through ordinary scrolling, both
  // directions, and through rapid direction changes (no flicker).
  const viewportHeight = await page.evaluate(() => window.innerHeight);
  for (const direction of ['down', 'up', 'down', 'up'] as const) {
    await page.evaluate((dir) => {
      const doc = document.documentElement;
      if (dir === 'down') window.scrollTo({ top: doc.scrollHeight, behavior: 'instant' });
      else window.scrollTo({ top: 0, behavior: 'instant' });
      void doc;
    }, direction);
    await page.waitForTimeout(120);
    const rect = await box();
    expect(rect.display, `nav stays visible scrolling ${direction}`).not.toBe('none');
    expect(rect.y + rect.height, `nav stays at the bottom edge scrolling ${direction}`).toBeLessThanOrEqual(viewportHeight + 2);
    expect(rect.height, 'nav keeps its full height while scrolling').toBeGreaterThanOrEqual(48);
  }
});
