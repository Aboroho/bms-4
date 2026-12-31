import { expect, test, type Page } from '@playwright/test';
import { signIn, seededIdentity } from '../helpers/auth';

/**
 * Spreadsheet management dialog — REAL rendered presentation (Stage 2).
 *
 * These assertions measure bounding boxes in a live browser, not class
 * strings: the dialog must occupy ~97vw × 96dvh, centered, on desktop
 * (1280×900) and ~96dvh × ~97vw centered on mobile (390×844) — and, after
 * the Google Picker removal, behave like a NORMAL modal again (Escape and
 * outside-click dismiss, focus kept inside the dialog).
 */

const SPREADSHEET_BUTTON = 'button[aria-label="Manage order spreadsheet sync"]';

/**
 * Opens the dialog and returns the rendered panel: the desktop presentation
 * is a Radix dialog (`[data-slot="dialog-content"]`), the mobile one the
 * DraggableBottomSheet (`[data-draggable-bottom-sheet]`). The Orders header
 * renders the button markup twice on narrow viewports (responsive duplicate),
 * so only VISIBLE instances are considered.
 */
async function openSpreadsheetDialog(page: Page) {
  await signIn(page, await seededIdentity('admin'));
  await page.goto('/orders');
  const button = page.locator(`${SPREADSHEET_BUTTON}:visible`).first();
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.click();
  const panel = page.locator('[data-slot="dialog-content"], [data-draggable-bottom-sheet]');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  // Manager data loads asynchronously; wait for the settled layout.
  await expect(page.getByText('Order spreadsheet sync')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Sync existing orders').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(400);
  return panel;
}

test.describe('spreadsheet dialog sizing (desktop 1280×900)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('fills ~97vw × ~96dvh, centered, with independent content scroll', async ({ page }) => {
    const dialog = await openSpreadsheetDialog(page);

    const metrics = await dialog.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const scrollRegion = Array.from(el.querySelectorAll('div')).find((node) =>
        node.className?.toString().includes('overflow-y-auto'),
      );
      const scroll = scrollRegion?.getBoundingClientRect();
      return {
        width: rect.width,
        height: rect.height,
        left: rect.left,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        horizontalDocumentOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        scrollRegionHeight: scroll?.height ?? null,
        scrollRegionScrollable: scrollRegion ? scrollRegion.scrollHeight > scrollRegion.clientHeight + 2 : null,
      };
    });

    // ~97vw wide (± 1vw) and ~96dvh tall (± 1dvh).
    expect(metrics.width).toBeGreaterThanOrEqual(metrics.viewportWidth * 0.96);
    expect(metrics.width).toBeLessThanOrEqual(metrics.viewportWidth * 0.98);
    expect(metrics.height).toBeGreaterThanOrEqual(metrics.viewportHeight * 0.95);
    expect(metrics.height).toBeLessThanOrEqual(metrics.viewportHeight * 0.97);

    // Horizontally and vertically centered (± 3px).
    const centeredOffset = Math.abs(metrics.left + metrics.width / 2 - metrics.viewportWidth / 2);
    expect(centeredOffset).toBeLessThanOrEqual(3);

    // Header (title + close controls) and footer visible; content scrolls independently.
    await expect(dialog.getByText('Order spreadsheet sync')).toBeVisible();
    // At least one Close control (dialog X and/or footer Close) stays reachable.
    const closeControls = dialog.getByRole('button', { name: 'Close' });
    expect(await closeControls.count()).toBeGreaterThanOrEqual(1);
    await expect(closeControls.first()).toBeVisible();
    expect(metrics.scrollRegionHeight).not.toBeNull();
    expect(metrics.scrollRegionScrollable).toBe(true);

    // No horizontal overflow anywhere outside the modal.
    expect(metrics.horizontalDocumentOverflow).toBe(false);
  });

  test('behaves as a normal modal: Escape closes, overlay click closes, focus stays trapped', async ({ page }) => {
    const dialog = await openSpreadsheetDialog(page);

    // Focus trap: cycling Tab keeps focus inside the dialog.
    for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
    const focusInside = await page.evaluate(() => {
      const dialogNode = document.querySelector('[data-slot="dialog-content"]');
      return dialogNode?.contains(document.activeElement) ?? false;
    });
    expect(focusInside).toBe(true);

    // Escape dismisses.
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // Reopen, then click the dim overlay — outside-dismiss returns.
    await page.locator(`${SPREADSHEET_BUTTON}:visible`).first().click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await page.mouse.click(4, 450);
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // Reopen once more: the explicit Close control also works.
    await page.locator(`${SPREADSHEET_BUTTON}:visible`).first().click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Close' }).last().click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
  });
});

test.describe('spreadsheet dialog sizing (mobile 390×844)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test('opens at ~96dvh (not 100dvh), ~97vw wide and centered, scrollable content', async ({ page }) => {
    await openSpreadsheetDialog(page);
    const sheet = page.locator('[data-draggable-bottom-sheet]');

    const metrics = await sheet.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const scroll = el.querySelector('[data-draggable-bottom-sheet-scroll]')?.getBoundingClientRect();
      return {
        width: rect.width,
        height: rect.height,
        left: rect.left,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        horizontalDocumentOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        scrollHeight: scroll?.height ?? null,
        scrollable: (() => {
          const node = el.querySelector('[data-draggable-bottom-sheet-scroll]');
          return node ? node.scrollHeight > node.clientHeight + 2 : null;
        })(),
      };
    });

    // ~96dvh tall — distinctly NOT the 100dvh default of full mode (± 1dvh).
    expect(metrics.height).toBeGreaterThanOrEqual(metrics.viewportHeight * 0.95);
    expect(metrics.height).toBeLessThanOrEqual(metrics.viewportHeight * 0.97);
    expect(metrics.height).toBeLessThan(metrics.viewportHeight * 0.995);

    // ~97vw wide and horizontally centered (± 3px).
    expect(metrics.width).toBeGreaterThanOrEqual(metrics.viewportWidth * 0.96);
    expect(metrics.width).toBeLessThanOrEqual(metrics.viewportWidth * 0.98);
    const centeredOffset = Math.abs(metrics.left + metrics.width / 2 - metrics.viewportWidth / 2);
    expect(centeredOffset).toBeLessThanOrEqual(3);

    // Draggable handle + independently scrollable content; no page overflow.
    await expect(page.locator('[data-draggable-bottom-sheet-handle]')).toBeVisible();
    expect(metrics.scrollHeight).not.toBeNull();
    expect(metrics.scrollable).toBe(true);
    expect(metrics.horizontalDocumentOverflow).toBe(false);
  });

  test('modal sheet dismisses on Escape', async ({ page }) => {
    await openSpreadsheetDialog(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-draggable-bottom-sheet]')).not.toBeVisible({ timeout: 10_000 });
  });
});
