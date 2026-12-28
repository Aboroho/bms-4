import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn } from './helpers';

/**
 * Mobile bottom-sheet interaction geometry (DraggableBottomSheet, exercised
 * through the /products filter sheet at its configured 0.66 default height).
 *
 * Component tests can assert state attributes, but they cannot see the sheet
 * jump: a height snap back to the default ratio mid-close, an upward
 * transform jump when a drag release zeroes the transform, or an instant
 * (un-animated) jump when the keyboard opens. These cases sample
 * the sheet's bounding box with requestAnimationFrame while interacting, in
 * a real browser, and assert the motion itself is clean.
 *
 * Mobile project only (390x844, touch): the desktop project renders the
 * right-side Sheet instead of the bottom sheet.
 */

const VIEWPORT_H = 844;
const DEFAULT_RATIO = 0.66;

type SheetSample = { t: number; h: number; top: number; bottom: number };

function skipOnDesktop(page: Page) {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 768, 'bottom sheet is the mobile presentation');
}

async function sampleSheetDuring(page: Page, action: () => Promise<void>, ms = 1000): Promise<SheetSample[]> {
  const sampling = page.evaluate(async (duration) => {
    const el = document.querySelector('[data-draggable-bottom-sheet]');
    const samples: Array<{ t: number; h: number; top: number; bottom: number }> = [];
    if (!el) return samples;
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const tick = () => {
        const r = el.getBoundingClientRect();
        samples.push({ t: performance.now() - start, h: r.height, top: r.top, bottom: r.bottom });
        if (performance.now() - start < duration) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return samples;
  }, ms);
  await action();
  return sampling;
}

/** Distinct heights strictly between `from` and `to` — proof of animation, not a snap. */
function distinctIntermediateHeights(samples: SheetSample[], from: number, to: number): number {
  const seen = new Set<number>();
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  for (const s of samples) {
    const h = Math.round(s.h);
    if (h > lo + 8 && h < hi - 8) seen.add(h);
  }
  return seen.size;
}

/** Samples that would prove the "shrinks to default height, then closes" jump. */
function assertNoCloseJump(samples: SheetSample[]) {
  const defaultBand = VIEWPORT_H * DEFAULT_RATIO;
  const shrunk = samples.filter(
    (s) => s.h > 0 && Math.abs(s.h - defaultBand) < 45 && s.bottom > 120,
  );
  expect(shrunk, 'sheet shrank to its default height mid-close').toEqual([]);

  let upwardJump = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].h === 0 || samples[i - 1].h === 0) continue;
    upwardJump = Math.max(upwardJump, samples[i - 1].top - samples[i].top);
  }
  expect(upwardJump, 'sheet top jumped upwards mid-close (transform reset)').toBeLessThan(6);
}

async function openFiltersSheet(page: Page): Promise<Locator> {
  await signIn(page);
  await page.goto('/products');
  await page.getByRole('button', { name: /^Filters/ }).click({ timeout: 5000 });
  const sheet = page.locator('[data-draggable-bottom-sheet]');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
  // Let the enter animation settle so height samples start from rest.
  await page.waitForTimeout(650);
  return sheet;
}

function handle(page: Page): Locator {
  return page.getByRole('button', { name: /expand bottom sheet|collapse bottom sheet/i });
}

async function dragHandle(page: Page, deltaY: number, steps = 14): Promise<void> {
  const box = await handle(page).boundingBox();
  if (!box) throw new Error('bottom-sheet handle is not visible');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(cx, cy + (deltaY * i) / steps);
    await page.waitForTimeout(25);
  }
  await page.mouse.up();
}

test.describe('mobile bottom sheet', () => {
  test('opens at the configured default height with a header that stays pinned while scrolling', async ({ page }) => {
    skipOnDesktop(page);
    const sheet = await openFiltersSheet(page);

    const box = await sheet.boundingBox();
    expect(Math.abs((box?.height ?? 0) - VIEWPORT_H * DEFAULT_RATIO)).toBeLessThan(40);

    const close = page.getByRole('button', { name: 'Close bottom sheet' });
    await expect(close).toBeVisible();

    // Scroll the sheet content to the end; title and close must remain in view
    // because the header is pinned above the scroll region, not inside it.
    await page.evaluate(() => {
      const region = document.querySelector('[data-draggable-bottom-sheet-scroll]');
      if (region) region.scrollTop = region.scrollHeight;
    });
    await page.waitForTimeout(200);

    const sheetBox = await sheet.boundingBox();
    const closeBox = await close.boundingBox();
    const headingBox = await page.getByRole('heading', { name: 'Filter products' }).boundingBox();
    expect(sheetBox).not.toBeNull();
    expect(closeBox?.y ?? -1).toBeGreaterThanOrEqual((sheetBox?.y ?? 0) - 2);
    expect(headingBox?.y ?? -1).toBeGreaterThanOrEqual((sheetBox?.y ?? 0) - 2);

    // Structural pin: the close control lives outside the scrolling region,
    // so it can never scroll away with long form content.
    const closeInsideScroll = await page.evaluate(() => {
      const region = document.querySelector('[data-draggable-bottom-sheet-scroll]');
      const close = document.querySelector('[aria-label="Close bottom sheet"]');
      return Boolean(region && close && region.contains(close));
    });
    expect(closeInsideScroll, 'close button must not be inside the scroll region').toBe(false);
  });

  test('tapping the handle expands the sheet smoothly to full height', async ({ page }) => {
    skipOnDesktop(page);
    const sheet = await openFiltersSheet(page);
    const before = await sheet.boundingBox();
    const handleBox = await handle(page).boundingBox();
    if (!handleBox) throw new Error('handle is not visible');

    const samples = await sampleSheetDuring(page, async () => {
      await page.touchscreen.tap(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    });

    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full');
    await expect(handle(page)).toHaveAccessibleName(/collapse bottom sheet/i);
    const after = await sheet.boundingBox();
    expect(Math.abs((after?.height ?? 0) - VIEWPORT_H)).toBeLessThan(40);
    expect(
      distinctIntermediateHeights(samples, before?.height ?? 0, after?.height ?? 0),
      'expansion was instant instead of animated',
    ).toBeGreaterThanOrEqual(3);
  });

  test('closing a full-height sheet does not snap back to the default height first', async ({ page }) => {
    skipOnDesktop(page);
    const sheet = await openFiltersSheet(page);
    await dragHandle(page, -320);
    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full');
    await page.waitForTimeout(450);

    const samples = await sampleSheetDuring(
      page,
      async () => {
        await page.getByRole('button', { name: 'Close bottom sheet' }).click({ timeout: 5000 });
      },
      1200,
    );

    await expect(sheet).toHaveCount(0);
    assertNoCloseJump(samples);
  });

  test('dragging down from full height collapses, then dismisses, without a transform jump', async ({ page }) => {
    skipOnDesktop(page);
    const sheet = await openFiltersSheet(page);
    await dragHandle(page, -320);
    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'full');
    await page.waitForTimeout(450);

    // First downward drag: full -> default (handle-driven), still open.
    await dragHandle(page, 240);
    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
    await page.waitForTimeout(450);

    // Second downward drag: default -> dismissed. Sample the release: the
    // sheet must glide away from where the finger left it, never jumping
    // back up to its resting transform first.
    const box = await handle(page).boundingBox();
    if (!box) throw new Error('handle is not visible');
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(cx, cy + (220 * i) / 10);
      await page.waitForTimeout(20);
    }
    const samples = await sampleSheetDuring(page, async () => {
      await page.mouse.up();
    }, 1200);

    await expect(sheet).toHaveCount(0);
    let upwardJump = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].h === 0 || samples[i - 1].h === 0) continue;
      upwardJump = Math.max(upwardJump, samples[i - 1].top - samples[i].top);
    }
    expect(upwardJump, 'sheet top jumped upwards on drag-dismiss release').toBeLessThan(6);
  });

  test('keyboard opening grows the sheet from its fixed bottom edge; hiding it or dragging down restores the pre-focus height', async ({ page }) => {
    skipOnDesktop(page);
    const sheet = await openFiltersSheet(page);
    // The filter form's first visible control is a native <select> (the
    // preceding inputs are hidden form state). Focus it programmatically:
    // a tap would also open the native select popup, which would swallow
    // the subsequent handle drag — and focusin is the exact code path under
    // test either way.
    const field = sheet.locator('select').first();
    await field.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(field).toBeVisible();
    const before = await sheet.boundingBox();
    if (!before) throw new Error('sheet is not visible');

    // A real on-screen keyboard shrinks only the VISUAL viewport; the layout
    // viewport (and therefore the sheet's fixed bottom edge) never moves.
    // Simulate it exactly — override visualViewport.height and fire resize,
    // in steps, the way the browser animates keyboard emergence.
    const setVisualHeight = (height: number) =>
      page.evaluate((h) => {
        Object.defineProperty(window.visualViewport!, 'height', { value: h, configurable: true });
        Object.defineProperty(window.visualViewport!, 'offsetTop', { value: 0, configurable: true });
        window.visualViewport?.dispatchEvent(new Event('resize'));
      }, height);

    await field.evaluate((el) => el.focus());
    const samples = await sampleSheetDuring(page, async () => {
      for (const h of [760, 680, 600, 520, 430]) {
        await setVisualHeight(h);
        await page.waitForTimeout(70);
      }
    }, 1200);

    const grown = await sheet.boundingBox();
    expect(grown, 'sheet grows while the keyboard is open').not.toBeNull();
    expect(grown!.height).toBeGreaterThan(before.height + 200);
    expect(Math.abs(grown!.y + grown!.height - VIEWPORT_H), 'bottom edge stays pinned to the layout viewport bottom').toBeLessThanOrEqual(3);
    expect(await sheet.getAttribute('data-draggable-bottom-sheet-state'), 'the keyboard does not change the sheet mode').toBe('default');
    expect(
      distinctIntermediateHeights(samples, before.height, grown!.height),
      'keyboard growth was instant instead of tracking the keyboard',
    ).toBeGreaterThanOrEqual(3);
    for (const sample of samples) {
      if (sample.h > 0) {
        expect(Math.abs(sample.bottom - VIEWPORT_H), 'bottom edge moved during keyboard growth').toBeLessThanOrEqual(3);
      }
    }

    // Keyboard hides (field blurs, visual viewport grows back in steps):
    // the sheet returns smoothly to exactly its pre-focus height.
    await field.evaluate((el) => el.blur());
    for (const h of [520, 600, 680, 760, 844]) {
      await setVisualHeight(h);
      await page.waitForTimeout(70);
    }
    await expect
      .poll(async () => (await sheet.boundingBox())?.height ?? 0)
      .toBeCloseTo(before.height, 0);
    expect(await sheet.getAttribute('data-draggable-bottom-sheet-state')).toBe('default');

    // Reopen the keyboard, then drag the handle down: the drag blurs the
    // field (the browser then closes the keyboard), and once the visual
    // viewport is restored the sheet is back at its pre-focus height —
    // never dismissed outright on the first drag.
    await field.evaluate((el) => el.focus());
    await setVisualHeight(430);
    await page.waitForTimeout(300);
    await dragHandle(page, 140);
    await expect(sheet).toHaveAttribute('data-draggable-bottom-sheet-state', 'default');
    await expect(sheet).toBeVisible();
    const blurred = await field.evaluate((el) => document.activeElement !== el);
    expect(blurred).toBe(true);
    await setVisualHeight(844);
    await expect
      .poll(async () => (await sheet.boundingBox())?.height ?? 0)
      .toBeCloseTo(before.height, 0);
  });

  test('backdrop tap dismisses the sheet, sliding it away rather than vanishing in place', async ({ page }) => {
    skipOnDesktop(page);
    const sheet = await openFiltersSheet(page);
    const samples = await sampleSheetDuring(page, async () => {
      await page.touchscreen.tap(195, 60);
    }, 1200);
    await expect(sheet).toHaveCount(0);
    const maxTop = Math.max(...samples.filter((s) => s.h > 0).map((s) => s.top), 0);
    expect(maxTop, 'backdrop dismissal must slide the sheet down out of view').toBeGreaterThan(150);
  });
});
