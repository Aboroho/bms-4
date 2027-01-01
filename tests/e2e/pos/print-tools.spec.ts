import { expect, test, type Page } from '@playwright/test';
import { signIn, seededIdentity } from '../helpers/auth';
import { execSetup } from '../helpers/db';

/**
 * Print tools layout — REAL rendered presentation (variant label workspace +
 * price tag print list).
 *
 * Component tests can only pin class contracts; these assertions measure
 * boxes and scrollTop values in a live browser:
 *  - the variant label workspace is three stacked sections: full-width
 *    "Label rows", then a two-column bounded workspace ("Select variants" /
 *    "Review and print") whose scroll containers move independently;
 *  - the label preview is a dedicated pane inside Review and print, rendered
 *    with the same document component as printing;
 *  - the price tag "Clear all" action empties the print list in place,
 *    leaving search results and variant records untouched.
 */

async function signInAsAdmin(page: Page): Promise<void> {
  await signIn(page, await seededIdentity('admin'));
}

/** Clicks every visible "Add" chip until the search results are exhausted. */
async function addAllSearchResults(page: Page): Promise<number> {
  let added = 0;
  for (;;) {
    const addButtons = page.getByRole('button', { name: 'Add', exact: true });
    const count = await addButtons.count();
    if (count === 0) break;
    await addButtons.first().click();
    added += 1;
    if (added > 40) throw new Error('Add buttons never turn into "Added" — selection is broken');
  }
  return added;
}

type ScrollMetrics = { scrollTop: number; clientHeight: number; scrollHeight: number; overflowY: string };

async function scrollMetrics(page: Page, testId: string): Promise<ScrollMetrics> {
  return page.getByTestId(testId).evaluate((el) => ({
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    overflowY: getComputedStyle(el).overflowY,
  }));
}

async function scrollToBottom(page: Page, testId: string): Promise<number> {
  return page
    .getByTestId(testId)
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
}

test.describe('variant label workspace (desktop 1280×900)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('Label rows spans the full width above a bounded two-column workspace', async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto('/variant-labels');
    await expect(page.getByText('Select variants', { exact: true })).toBeVisible({ timeout: 30_000 });

    const rowsCard = page.getByText('Label rows', { exact: true }).locator('xpath=ancestor::div[@data-slot="card"]');
    const searchCard = page.getByText('Select variants', { exact: true }).locator('xpath=ancestor::div[@data-slot="card"]');
    const reviewCard = page.getByText('Review and print').locator('xpath=ancestor::div[@data-slot="card"]');
    await expect(rowsCard).toBeVisible();

    const rows = await rowsCard.boundingBox();
    const search = await searchCard.boundingBox();
    const review = await reviewCard.boundingBox();
    expect(rows).not.toBeNull();
    expect(search).not.toBeNull();
    expect(review).not.toBeNull();

    // Full-width section: wider than either workspace column, and stacked
    // ABOVE both of them.
    expect(rows!.width).toBeGreaterThan(Math.max(search!.width, review!.width) * 1.3);
    expect(rows!.y + rows!.height).toBeLessThanOrEqual(search!.y + 1);
    expect(rows!.y + rows!.height).toBeLessThanOrEqual(review!.y + 1);
    // The two workspace columns share one grid row and are bounded at 38rem.
    expect(Math.abs(search!.y - review!.y)).toBeLessThan(2);
    expect(search!.height).toBeGreaterThan(500);
    expect(search!.height).toBeLessThan(660);
    expect(Math.abs(search!.height - review!.height)).toBeLessThan(2);
    // Nothing grows the document horizontally.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  });

  test('workspace panels scroll independently and the preview mirrors the row configuration', async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto('/variant-labels');
    await expect(page.getByText('Select variants', { exact: true })).toBeVisible({ timeout: 30_000 });
    // Wait for the seeded variant rows to appear, then select them all.
    await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeVisible({ timeout: 30_000 });
    const added = await addAllSearchResults(page);
    expect(added).toBeGreaterThanOrEqual(12); // seed: 3 colours × 4 sizes

    // Configure optional rows 2 and 3 — the preview must reflect it.
    await page.getByLabel('Row 2 attribute').selectOption({ label: 'Color' });
    await page.getByLabel('Row 3 attribute').selectOption({ label: 'Size' });

    const search = await scrollMetrics(page, 'variant-search-scroll');
    const review = await scrollMetrics(page, 'variant-review-scroll');
    const preview = await scrollMetrics(page, 'variant-inline-preview');
    // All three panels are actual scroll containers INSIDE the bounded grid.
    expect(search.scrollHeight).toBeGreaterThan(search.clientHeight + 2);
    expect(review.scrollHeight).toBeGreaterThan(review.clientHeight + 2);
    expect(preview.scrollHeight).toBeGreaterThan(preview.clientHeight + 2);
    for (const metrics of [search, review, preview]) {
      expect(metrics.overflowY).toMatch(/auto|scroll/);
    }

    // Scrolling the left panel leaves BOTH right-side panels where they are.
    const searchScrolled = await scrollToBottom(page, 'variant-search-scroll');
    expect(searchScrolled).toBeGreaterThan(0);
    expect((await scrollMetrics(page, 'variant-review-scroll')).scrollTop).toBe(0);
    expect((await scrollMetrics(page, 'variant-inline-preview')).scrollTop).toBe(0);

    // Scrolling the review list leaves the search panel scrolled position intact.
    const reviewScrolled = await scrollToBottom(page, 'variant-review-scroll');
    expect(reviewScrolled).toBeGreaterThan(0);
    const searchAfter = await scrollMetrics(page, 'variant-search-scroll');
    expect(searchAfter.scrollTop).toBeCloseTo(searchScrolled, 1);

    // The preview pane scrolls on its own too, and the first label mirrors
    // the configured rows (base SKU / Color / Size).
    const previewScrolled = await scrollToBottom(page, 'variant-inline-preview');
    expect(previewScrolled).toBeGreaterThan(0);
    const label = page.getByTestId('variant-inline-preview').getByTestId('text-row-label').first();
    await expect(label).toBeVisible();
    const labelRows = await label.locator('[data-print-field="text-row"]').allTextContents();
    expect(labelRows).toHaveLength(3);
    expect(labelRows[0]).toMatch(/VAR-RUN-01/);
    // First seeded variant is Black / 39; rows 2+3 mirror the configuration.
    expect(labelRows).toContain('Black');
    expect(labelRows).toContain('39');

    // The enlarged preview dialog still exists on top of the inline pane.
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('[role="dialog"]').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  });
});

test.describe('variant label workspace (mobile 390×844)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test('stacks the three sections with practical fixed-height scroll panels', async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto('/variant-labels');
    await expect(page.getByText('Select variants', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await addAllSearchResults(page);
    await page.getByLabel('Row 2 attribute').selectOption({ label: 'Color' });

    const rowsCard = page.getByText('Label rows', { exact: true }).locator('xpath=ancestor::div[@data-slot="card"]');
    const searchCard = page.getByText('Select variants', { exact: true }).locator('xpath=ancestor::div[@data-slot="card"]');
    const reviewCard = page.getByText('Review and print').locator('xpath=ancestor::div[@data-slot="card"]');
    const rows = await rowsCard.boundingBox();
    const search = await searchCard.boundingBox();
    const review = await reviewCard.boundingBox();
    expect(rows!.y + rows!.height).toBeLessThanOrEqual(search!.y + 1);
    expect(search!.y + search!.height).toBeLessThanOrEqual(review!.y + 1);

    // Mobile panels are capped (max-h-80) so every section stays reachable.
    for (const testId of ['variant-search-scroll', 'variant-review-scroll', 'variant-inline-preview']) {
      const metrics = await scrollMetrics(page, testId);
      expect(metrics.clientHeight).toBeLessThanOrEqual(321);
      expect(metrics.overflowY).toMatch(/auto|scroll/);
    }
    // No horizontal page scroll; print action reachable.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print' })).toBeEnabled(); // batch selected
  });
});

test.describe('price tag print list — Clear all', () => {
  test.beforeEach(async ({ page }) => {
    // The seed leaves barcodes null; the print list only accepts barcode-bearing
    // rows, so fixture-setup gives the seeded catalogue scan codes.
    // MD5-derived so repeated runs and time-prefixed ids can never collide.
    await execSetup(
      `UPDATE "StockItem" SET barcode = 'BC-' || LEFT(MD5(id), 8) WHERE barcode IS NULL AND "isActive" = true`,
      [],
    );
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('empties the selection, keeps search results, and disables the print actions', async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto('/price-tags');
    await expect(page.getByText('sellable variant(s)')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeVisible({ timeout: 30_000 });

    // Build a batch: three variants, one with a custom quantity.
    for (let i = 0; i < 3; i += 1) {
      await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    }
    const summary = page.getByText(/variant\(s\) · \d+ label\(s\) total/);
    await expect(summary).toHaveText(/3 variant\(s\) · 3 label\(s\) total/);
    const firstQty = page.locator('input[id^="qty-"]').first();
    await firstQty.fill('4');
    await expect(summary).toHaveText(/3 variant\(s\) · 6 label\(s\) total/);

    // Preview and Print are live for a non-empty list.
    await expect(page.getByRole('button', { name: 'Preview' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Print' })).toBeEnabled();

    // Clear all empties the list in place.
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.getByText('No labels selected')).toBeVisible();
    await expect(summary).toHaveText(/0 variant\(s\) · 0 label\(s\) total/);
    await expect(page.getByRole('button', { name: 'Clear all' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Preview' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Print' })).toBeDisabled();

    // Search results and the underlying records were untouched: searching and
    // selecting still works right after the clear.
    await page.getByPlaceholder('Search by product name, SKU, or barcode').fill('Speedline');
    await page.getByPlaceholder('Search by product name, SKU, or barcode').press('Enter');
    await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await expect(summary).toHaveText(/1 variant\(s\) · 1 label\(s\) total/);
    await expect(page.getByRole('button', { name: 'Print' })).toBeEnabled();
  });

  test('keeps the page usable on mobile while a batch is selected', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsAdmin(page);
    await page.goto('/price-tags');
    await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await expect(page.getByText(/1 variant\(s\)/)).toBeVisible();
    // Regression diagnostics: on failure the message lists the widest layout
    // boxes so the blown-out element is identified without a rerun.
    const offenders = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('*'))
        .map((el) => ({ el, right: el.offsetLeft + el.offsetWidth, testid: el.getAttribute('data-testid') }))
        .filter((x) => x.right > window.innerWidth + 1)
        .sort((a, b) => b.right - a.right)
        .slice(0, 5)
        .map((x) => `${x.el.tagName}.${(x.el.className?.toString() ?? '').slice(0, 60)} offsetRight=${Math.round(x.right)} testid=${x.testid ?? '-'}`),
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth), offenders.join('\n')).toBeLessThanOrEqual(391);
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.getByText('No labels selected')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print' })).toBeDisabled();
  });
});
