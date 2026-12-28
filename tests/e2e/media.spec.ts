import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { one } from './helpers/db';

/**
 * Media Manager end-to-end lifecycle (spec: folder → upload → alt text →
 * product select → save → reference count → rename/move → still resolves →
 * remove references → trash → restore → permanent delete).
 *
 * Runs on the desktop project; the mobile project gets the touch-layout
 * smoke test below.
 */

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhqbHAAAAAElFTkSuQmCC',
  'base64',
);

test.describe('media manager lifecycle', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('folder, upload, product reference, rename alias, trash and permanent delete', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only; mobile has its own smoke test.');

    const stamp = Date.now();
    const folderName = `e2e-media-${stamp}`;
    const filename = `lifecycle-${stamp}.png`;
    const renamed = `renamed-${stamp}.png`;
    const oldUrl = `/media/${folderName}/${filename}`;
    const newUrl = `/media/${folderName}/${renamed}`;

    // --- Create a folder in the library -------------------------------------
    await page.goto('/media');
    await expect(page.getByRole('button', { name: /New folder/ })).toBeVisible();
    await page.getByRole('button', { name: /New folder/ }).click();
    await page.locator('#media-new-folder').fill(folderName);
    await page.getByRole('button', { name: 'Create folder' }).click();
    await page.getByRole('button', { name: `Open folder ${folderName}` }).click();

    // --- Upload a real file into it -----------------------------------------
    await page.locator('input[type="file"]').first().setInputFiles({
      name: filename,
      mimeType: 'image/png',
      buffer: PNG_1X1,
    });
    const selectButton = page.getByRole('button', { name: `Select ${filename}` });
    await expect(selectButton).toBeVisible({ timeout: 15_000 });

    // --- Set the library default alt text ------------------------------------
    await selectButton.click();
    await expect(page.getByText('Details')).toBeVisible();
    const altInput = page.getByLabel('Default alt text');
    await altInput.fill('E2E lifecycle shoe');
    await page.getByRole('button', { name: 'Save alt text' }).click();
    await expect(page.getByText('Alt text saved.')).toBeVisible();

    const assetRow = await one<{ id: string }>(
      'SELECT id FROM "MediaAsset" WHERE "storageKey" = $1',
      [`${folderName}/${filename}`],
    );
    expect(assetRow?.id).toBeTruthy();

    // --- Attach it to a product through the media picker ----------------------
    const productTitle = `E2E Media Shoe ${stamp}`;
    await page.goto('/products/new');
    await expect(page.locator('#title:visible')).toBeVisible();
    await page.locator('#title:visible').fill(productTitle);
    await page.locator('#slug:visible').fill(`e2e-media-shoe-${stamp}`);
    await page.locator('#baseSku:visible').fill(`E2E-MED-${stamp}`);
    await page.locator('#sellingPrice:visible').fill('1999');
    await page.locator('#categoryId:visible').click();
    await page.getByRole('option', { name: 'Footwear', exact: true }).click();

    // The media controls live in the collapsed gallery section of the form.
    const gallerySection = page.getByRole('button', { name: '2 · Primary image and gallery' });
    if ((await gallerySection.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
      await gallerySection.click();
    }
    await page.getByRole('button', { name: 'Media library' }).click();
    const dialog = page.getByRole('dialog', { name: /media library/i });
    await dialog.getByRole('button', { name: folderName }).first().click();
    await dialog.getByRole('option', { name: new RegExp(filename) }).click();
    await dialog.getByRole('button', { name: /Use 1 file/ }).click();
    await expect(page.locator('img[src*="lifecycle"]').first()).toBeVisible();

    await page.getByRole('button', { name: 'Create product' }).first().click();
    await page.waitForURL(/\/products\/(?!new\b)[a-z0-9]+/i, { timeout: 30_000 });
    const productId = page.url().match(/\/products\/([a-z0-9]+)/i)?.[1];
    expect(productId).toBeTruthy();

    // Saving the product registered an authoritative media reference.
    const refCount = await one<{ c: number }>(
      'SELECT count(*)::int AS c FROM "MediaReference" WHERE "assetId" = $1',
      [assetRow!.id],
    );
    expect(refCount?.c).toBeGreaterThan(0);

    // --- Renaming keeps the old URL resolving --------------------------------
    await page.goto('/media');
    await page.getByRole('button', { name: `Open folder ${folderName}` }).click();
    await page.getByRole('button', { name: `Select ${filename}` }).click();
    await expect(page.getByText('Used by')).toBeVisible();
    await expect(page.getByText(productTitle)).toBeVisible();

    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.locator('#media-rename').fill(renamed);
    await page.getByRole('button', { name: 'Rename', exact: true }).last().click();
    await expect(page.getByRole('button', { name: `Select ${renamed}` })).toBeVisible({ timeout: 15_000 });

    const legacy = await page.request.get(oldUrl, { maxRedirects: 0 });
    expect(legacy.status()).toBe(302);
    expect(legacy.headers().location ?? '').toContain(renamed);
    const canonical = await page.request.get(newUrl);
    expect(canonical.status()).toBe(200);
    expect(canonical.headers()['content-type'] ?? '').toContain('image/png');

    // --- Remove the product reference, then the file may be trashed ----------
    await page.goto(`/products/${productId}/edit`);
    const editGallerySection = page.getByRole('button', { name: '2 · Primary image and gallery' });
    if ((await editGallerySection.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
      await editGallerySection.click();
    }
    await page.getByRole('button', { name: 'Remove image 1' }).click();
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await page.waitForURL(/\/products\/(?!new\b)[a-z0-9]+/i, { timeout: 30_000 });

    // Poll: the save is a server action, so the reference row disappears
    // asynchronously relative to the navigation the assertions above wait for.
    await expect.poll(async () => {
      const row = await one<{ c: number }>(
        'SELECT count(*)::int AS c FROM "MediaReference" WHERE "assetId" = $1',
        [assetRow!.id],
      );
      return row?.c ?? -1;
    }, { timeout: 15_000 }).toBe(0);

    await page.goto('/media');
    await page.getByRole('button', { name: `Open folder ${folderName}` }).click();
    await page.getByRole('button', { name: `Select ${renamed}` }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
    await page.getByRole('button', { name: 'Move to recycle bin' }).click();
    await expect(page.getByRole('button', { name: `Select ${renamed}` })).toHaveCount(0);

    // --- Recycle bin: restore, then permanently delete ------------------------
    await page.getByRole('button', { name: /Recycle bin/ }).first().click();
    await expect(page.getByText(`Was: ${folderName}/${renamed}`)).toBeVisible();
    await page.getByRole('button', { name: /Restore/ }).first().click();
    await expect(page.getByText(`Was: ${folderName}/${renamed}`)).toHaveCount(0, { timeout: 15_000 });

    await page.goto('/media');
    await page.getByRole('button', { name: `Open folder ${folderName}` }).click();
    await page.getByRole('button', { name: `Select ${renamed}` }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
    await page.getByRole('button', { name: 'Move to recycle bin' }).click();
    await expect(page.getByRole('button', { name: `Select ${renamed}` })).toHaveCount(0);

    await page.getByRole('button', { name: /Recycle bin/ }).first().click();
    await page.getByRole('button', { name: 'Delete forever' }).first().click();
    await page.getByRole('button', { name: 'Delete permanently' }).click();

    await expect.poll(async () => {
      const row = await one<{ id: string }>('SELECT id FROM "MediaAsset" WHERE id = $1', [assetRow!.id]);
      return row?.id ?? null;
    }, { timeout: 15_000 }).toBeNull();

    const gone = await page.request.get(newUrl, { maxRedirects: 0 });
    expect([404, 410]).toContain(gone.status());
  });

  test('mobile layout offers touch upload, recycle entry and no root back button', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile project only.');
    await page.goto('/media');
    await expect(page.getByRole('button', { name: 'Upload files' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: /Recycle bin/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back one folder' })).toHaveCount(0);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(wide).toBe(false);
  });
});
