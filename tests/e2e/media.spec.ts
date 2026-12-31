import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { one } from './helpers/db';
import { selectRadixOption } from './helpers/ui';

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
    await expect(page.getByRole('button', { name: /New folder/ }).first()).toBeVisible();
    await page.getByRole('button', { name: /New folder/ }).first().click();
    await page.locator('#media-new-folder').fill(folderName);
    await page.getByRole('button', { name: 'Create folder' }).click();
    await page.getByRole('button', { name: `Open folder ${folderName}` }).dblclick();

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
    await selectRadixOption(page, page.locator('#categoryId:visible'), page.getByRole('option', { name: 'Footwear', exact: true }).first());

    // The media controls live in the collapsed gallery section of the form.
    const gallerySection = page.getByRole('button', { name: '2 · Primary image and gallery' });
    if ((await gallerySection.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
      await gallerySection.click();
    }
    await page.getByRole('button', { name: 'Media library' }).click();
    const dialog = page.getByRole('dialog', { name: /media library/i });
    await dialog.getByRole('button', { name: folderName }).first().click();
    await selectRadixOption(page, dialog.getByRole('button', { name: folderName }).first(), dialog.getByRole('option', { name: new RegExp(filename) }).first());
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
    await page.getByRole('button', { name: `Open folder ${folderName}` }).dblclick();
    await page.getByRole('button', { name: `Select ${filename}` }).click();
    await expect(page.getByText('Used by')).toBeVisible();
    await expect(page.getByText(productTitle)).toBeVisible();

    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByLabel('New name').fill(renamed);
    await page.getByLabel('New name').press('Enter');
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
    await page.getByRole('button', { name: `Open folder ${folderName}` }).dblclick();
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
    await page.getByRole('button', { name: `Open folder ${folderName}` }).dblclick();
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

async function createFolderViaUi(page: import('@playwright/test').Page, name: string) {
  await page.getByRole('button', { name: /New folder/ }).first().click();
  await page.locator('#media-new-folder').fill(name);
  await page.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByRole('button', { name: `Open folder ${name}` })).toBeVisible({ timeout: 15_000 });
}

async function uploadViaUi(page: import('@playwright/test').Page, filename: string) {
  // Park the cursor on a neutral spot first: the toast region overlaps the
  // toolbar, and a toast sitting under the pointer is hover-paused by
  // sonner (it then never auto-dismisses) — its subtree intercepts the
  // "Upload files" click for the whole test timeout. Waiting out the toast
  // makes the toolbar click deterministic.
  await page.mouse.move(4, 420);
  await page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'), undefined, { timeout: 8_000 }).catch(() => undefined);
  // Go through the real Upload button + file chooser instead of
  // setInputFiles: setting files on the hidden input right after goto()
  // can beat hydration — React's root change listener is not attached
  // yet, the change event is lost, and no upload ever starts (observed
  // as zero /api/media/upload requests). A click only opens the chooser
  // once hydrated, so retry the click until it does.
  let started = false;
  for (let attempt = 0; attempt < 5 && !started; attempt++) {
    const chooserPromise = page.waitForEvent('filechooser', { timeout: 4_000 }).catch(() => null);
    await page.getByRole('button', { name: 'Upload files' }).click();
    const chooser = await chooserPromise;
    if (!chooser) continue; // click landed pre-hydration; retry
    await chooser.setFiles({
      name: filename,
      mimeType: 'image/png',
      buffer: PNG_1X1,
    });
    started = true; // upload is in flight — never re-fire it (duplicates)
  }
  await expect(page.getByRole('button', { name: `Select ${filename}` })).toBeVisible({ timeout: 30_000 });
}

test.describe('media manager interactions', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('folders first in grid, list and search; opening a search folder navigates there', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const folderName = `mm-fold-${stamp}`;
    await page.goto('/media');
    await createFolderViaUi(page, folderName);
    // A root file whose name sorts before the folder alphabetically.
    await uploadViaUi(page, `aaa-${stamp}.png`);

    // Grid: the folder card precedes the file card.
    const gridCards = page.getByRole('button', { name: new RegExp(`Open folder ${folderName}|Select aaa-${stamp}\\.png`) });
    await expect(gridCards.first()).toHaveAccessibleName(new RegExp(folderName));

    // List view: folder row still first.
    await page.getByRole('button', { name: 'List view' }).click();
    const rows = page.getByRole('button', { name: new RegExp(`Open folder ${folderName}|Select aaa-${stamp}\\.png`) });
    await expect(rows.first()).toHaveAccessibleName(new RegExp(folderName));

    // Search: matching folder is listed (with its path) and opens on click.
    await page.getByLabel('Search media library').fill(folderName);
    const hit = page.getByRole('button', { name: `Open folder ${folderName}` });
    await expect(hit).toBeVisible({ timeout: 15_000 });
    await expect(hit).toContainText(folderName);
    await hit.click();
    await expect.poll(() => page.url()).toContain('folder=');
    await expect(page.getByRole('button', { name: 'Back to library' })).toHaveCount(0);
    await expect(page.getByText('This folder is empty.')).toBeVisible();
  });

  test('single click selects without opening; double click previews; context menu closes on browser Back', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const filename = `click-${stamp}.png`;
    await page.goto('/media');
    await uploadViaUi(page, filename);

    const card = page.getByRole('button', { name: `Select ${filename}` });
    await card.click();
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await card.dblclick();
    await expect(page.getByRole('dialog').first()).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Right-click opens the action menu; browser Back closes the menu
    // before it would navigate away.
    await card.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Preview' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('menuitem', { name: 'Preview' })).toHaveCount(0);
    await expect(card).toBeVisible();
  });

  test('inline rename: stem pre-selected, extension kept when omitted, Esc cancels, errors stay inline', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const filename = `before-${stamp}.png`;
    await page.goto('/media');
    await uploadViaUi(page, filename);

    await page.getByRole('button', { name: `Select ${filename}` }).click();
    await page.keyboard.press('F2');
    const input = page.getByLabel('New name');
    await expect(input).toBeVisible();
    const sel = await input.evaluate((el: HTMLInputElement) => ({ start: el.selectionStart, end: el.selectionEnd }));
    expect(sel.start).toBe(0);
    expect(sel.end).toBe(filename.length - '.png'.length);

    // Invalid name: inline error, editor stays open.
    await input.fill('bad/name.png');
    await input.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: /valid file name/i })).toBeVisible();
    await expect(input).toBeVisible();

    // Esc cancels without changes.
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('New name')).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Select ${filename}` })).toBeVisible();

    // Extensionless rename keeps the existing extension.
    await page.getByRole('button', { name: `Select ${filename}` }).click();
    await page.keyboard.press('F2');
    await page.getByLabel('New name').fill(`after-${stamp}`);
    await page.getByLabel('New name').press('Enter');
    await expect(page.getByRole('button', { name: `Select after-${stamp}.png` })).toBeVisible({ timeout: 15_000 });
  });

  test('multi-select: ctrl toggle, shift range, select-all, counts, Esc clears, bulk trash', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    await page.goto('/media');
    await createFolderViaUi(page, `mm-multi-${stamp}`);
    await page.getByRole('button', { name: `Open folder mm-multi-${stamp}` }).dblclick();
    const names = [`m1-${stamp}.png`, `m2-${stamp}.png`, `m3-${stamp}.png`];
    for (const n of names) await uploadViaUi(page, n);

    const bar = page.getByRole('toolbar', { name: 'Selected items' });
    await page.getByRole('button', { name: `Select ${names[0]}` }).click();
    await page.getByRole('button', { name: `Select ${names[2]}` }).click({ modifiers: ['Control'] });
    await expect(bar).toContainText('2 selected');

    // Shift extends a contiguous range from the anchor.
    await page.getByRole('button', { name: `Select ${names[1]}` }).click({ modifiers: ['Shift'] });
    await expect(bar).toContainText('3 selected');

    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);

    await page.keyboard.press('Control+a');
    await expect(bar).toContainText('3 selected');

    await bar.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Move to recycle bin' }).click();
    for (const n of names) {
      await expect(page.getByRole('button', { name: `Select ${n}` })).toHaveCount(0);
    }
  });

  test('history: internal back/forward, breadcrumb up, deep link, refresh and invalid folder', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const parentName = `hist-parent-${stamp}`;
    const childName = `hist-child-${stamp}`;
    await page.goto('/media');
    await createFolderViaUi(page, parentName);
    await page.getByRole('button', { name: `Open folder ${parentName}` }).dblclick();
    await createFolderViaUi(page, childName);
    const childRow = await one<{ id: string }>('SELECT id FROM "MediaFolder" WHERE name = $1', [childName]);
    expect(childRow?.id).toBeTruthy();

    await page.getByRole('button', { name: `Open folder ${childName}` }).dblclick();
    // Wait for THIS folder's id in the URL: a plain 'folder=' check passes
    // immediately on the parent URL while the child push is still pending,
    // and an instant Back click then races the navigation commit.
    await expect.poll(() => page.url()).toContain(`folder=${childRow!.id}`);

    // Internal Back → parent; Forward → child; Up → parent.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('button', { name: `Open folder ${childName}` })).toBeVisible();
    await page.getByRole('button', { name: 'Forward' }).click();
    await expect(page.getByText('This folder is empty.')).toBeVisible();
    await page.getByRole('button', { name: 'Up one level' }).click();
    await expect(page.getByRole('button', { name: `Open folder ${childName}` })).toBeVisible();

    // Deep link + refresh keeps the folder and correct breadcrumbs.
    await page.goto(`/media?folder=${childRow!.id}`);
    await expect(
      page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: parentName, exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(page.getByText('This folder is empty.')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.url()).toContain(`folder=${childRow!.id}`);

    // Browser Back returns to the previous media folder.
    await page.goBack();
    await expect(page.getByRole('button', { name: `Open folder ${childName}` })).toBeVisible({ timeout: 15_000 });

    // Unknown folder id: clean landing on the root with a cleaned URL.
    await page.goto('/media?folder=doesnotexist123');
    await expect(page.getByRole('button', { name: `Open folder ${parentName}` })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.url()).not.toContain('doesnotexist123');
  });

  test('drag and drop moves a file into a folder', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const folderName = `dropdest-${stamp}`;
    const filename = `dropme-${stamp}.png`;
    await page.goto('/media');
    await createFolderViaUi(page, folderName);
    await uploadViaUi(page, filename);

    await page.evaluate(() => {
      const file = document.querySelector<HTMLElement>('[aria-label^="Select dropme-"]');
      const folder = document.querySelector<HTMLElement>('[aria-label^="Open folder dropdest-"]');
      if (!file || !folder) throw new Error('drag source/target missing');
      const dt = new DataTransfer();
      file.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      folder.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      folder.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      file.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    });

    await expect(page.getByRole('button', { name: `Select ${filename}` })).toHaveCount(0, { timeout: 15_000 });
    await page.getByRole('button', { name: `Open folder ${folderName}` }).dblclick();
    await expect(page.getByRole('button', { name: `Select ${filename}` })).toBeVisible({ timeout: 15_000 });
  });

  test('mobile: long-press selects, tap toggles without navigating, view choice persists', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile project only.');
    const stamp = Date.now();
    const folderName = `mmobile-${stamp}`;
    const filename = `mtouch-${stamp}.png`;
    await page.goto('/media');
    await createFolderViaUi(page, folderName);
    await uploadViaUi(page, filename);

    const press = async (selector: string) => {
      await page.evaluate((sel) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) throw new Error(`missing ${sel}`);
        const rect = el.getBoundingClientRect();
        const init: PointerEventInit = {
          bubbles: true,
          cancelable: true,
          pointerType: 'touch',
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          isPrimary: true,
        };
        el.dispatchEvent(new PointerEvent('pointerdown', init));
      }, selector);
      await page.waitForTimeout(650);
      await page.evaluate((sel) => {
        const el = document.querySelector<HTMLElement>(sel);
        el?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', isPrimary: true }));
      }, selector);
    };

    await press(`[aria-label="Select ${filename}"]`);
    const bar = page.getByRole('toolbar', { name: 'Selected items' });
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await expect(bar).toContainText('1 selected');

    // Tap on the folder while selection is active toggles — never navigates.
    await page.getByRole('button', { name: `Open folder ${folderName}` }).tap();
    await expect(bar).toContainText('2 selected');
    expect(page.url()).not.toContain('folder=');

    // Clear, then a tap opens the folder again.
    await bar.getByRole('button', { name: 'Clear' }).tap();
    await expect(bar).toHaveCount(0);
    await page.getByRole('button', { name: `Open folder ${folderName}` }).tap();
    await expect.poll(() => page.url()).toContain('folder=');

    // Browser Back returns to the root listing.
    await page.goBack();
    await expect(page.getByRole('button', { name: `Open folder ${folderName}` })).toBeVisible({ timeout: 15_000 });
    expect(page.url()).not.toContain('folder=');

    // View choice persists across reloads.
    await page.getByRole('button', { name: 'List view' }).tap();
    await expect(page.getByRole('button', { name: 'List view' })).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.getByRole('button', { name: 'List view' })).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });

    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(wide).toBe(false);
  });

  // --- Explorer UX refinement regressions ------------------------------------

  test('rename from the context menu keeps the editor open and focused (file and folder)', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const filename = `ctx-${stamp}.png`;
    const folderName = `ctxfold-${stamp}`;
    await page.goto('/media');
    await createFolderViaUi(page, folderName);
    await uploadViaUi(page, filename);

    // File: right-click → Rename. The editor must survive the menu close
    // (Radix focus restoration used to blur-commit it instantly).
    await page.getByRole('button', { name: `Select ${filename}` }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const input = page.getByLabel('New name');
    await expect(input).toBeVisible({ timeout: 5_000 });
    await expect(input).toBeFocused();
    await page.waitForTimeout(600);
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await page.keyboard.type(`ctxrenamed-${stamp}`);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: `Select ctxrenamed-${stamp}.png` })).toBeVisible({ timeout: 15_000 });

    // Folder equivalent.
    await page.getByRole('button', { name: `Open folder ${folderName}` }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const folderInput = page.getByLabel('New name');
    await expect(folderInput).toBeVisible({ timeout: 5_000 });
    await expect(folderInput).toBeFocused();
    await page.keyboard.type(`ctxfoldrenamed-${stamp}`);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: `Open folder ctxfoldrenamed-${stamp}` })).toBeVisible({ timeout: 15_000 });
  });

  test('context-menu selection rule, background menu, and blank-click deselect', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const fileA = `sel-a-${stamp}.png`;
    const fileB = `sel-b-${stamp}.png`;
    await page.goto('/media');
    await uploadViaUi(page, fileA);
    await uploadViaUi(page, fileB);
    const cardA = page.getByRole('button', { name: `Select ${fileA}` });
    const cardB = page.getByRole('button', { name: `Select ${fileB}` });
    const bar = page.getByRole('toolbar', { name: 'Selected items' });
    const section = page.getByRole('region', { name: 'Library items' });

    // Right-clicking an unselected item selects ONLY it.
    await cardA.click();
    await expect(bar).toContainText('1 selected');
    await cardB.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Preview' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(cardB).toHaveAttribute('aria-pressed', 'true');
    await expect(cardA).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toContainText('1 selected');

    // Right-clicking a member of a multi-selection preserves it.
    await cardA.click({ modifiers: ['Control'] });
    await expect(bar).toContainText('2 selected');
    await cardA.click({ button: 'right' });
    await page.keyboard.press('Escape');
    await expect(bar).toContainText('2 selected');

    // A plain click on blank browser space clears the selection. Point:
    // middle-right empty grid space — top-right hits the toolbar strip and
    // bottom-right sits under the selection bar, both of which must NOT
    // clear by design.
    const box = await section.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.click(box!.x + box!.width - 14, box!.y + box!.height * 0.45);
    await expect(bar).toHaveCount(0);

    // Right-clicking blank space opens the background menu.
    await page.mouse.click(box!.x + box!.width - 14, box!.y + box!.height * 0.45, { button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'New folder' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Refresh' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Refresh' }).click();
    await expect(page.getByRole('menuitem', { name: 'Refresh' })).toHaveCount(0);
  });

  test('marquee drag-selects intersecting items in grid and list views', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    await page.goto('/media');
    await uploadViaUi(page, `mq-${stamp}-1.png`);
    await uploadViaUi(page, `mq-${stamp}-2.png`);
    const section = page.getByRole('region', { name: 'Library items' });
    const bar = page.getByRole('toolbar', { name: 'Selected items' });

    const dragAcross = async (first: number, last: number) => {
      const items = section.locator('[data-media-item]');
      const a = await items.nth(first).boundingBox();
      const b = await items.nth(last).boundingBox();
      expect(a && b).toBeTruthy();
      await page.mouse.move(a!.x - 6, a!.y - 6);
      await page.mouse.down();
      await page.mouse.move(b!.x + b!.width + 4, b!.y + b!.height - 5, { steps: 12 });
      await page.mouse.up();
    };

    await dragAcross(0, 1);
    await expect(bar).toContainText('2 selected');

    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await page.getByRole('button', { name: 'List view' }).click();
    await dragAcross(0, 2);
    await expect(bar).toContainText('3 selected');
  });

  test('one outer workspace boundary; sidebar and inspector collapse independently and persist', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const parentName = `treeparent-${stamp}`;
    const childName = `treechild-${stamp}`;
    await page.goto('/media');
    await createFolderViaUi(page, parentName);
    await page.getByRole('button', { name: `Open folder ${parentName}` }).dblclick();
    await createFolderViaUi(page, childName);
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'All files' }).click();

    const workspace = page.locator('[data-media-workspace]');
    await expect(workspace).toBeVisible();
    const wsBox = await workspace.boundingBox();
    const treeBox = await page.locator('aside[aria-label="Folders"]').boundingBox();
    const sectionBox = await page.getByRole('region', { name: 'Library items' }).boundingBox();
    const detailsBox = await page.locator('aside[aria-label="Item details"]').boundingBox();
    expect(wsBox && treeBox && sectionBox && detailsBox).toBeTruthy();
    // All three panes live inside the one outer boundary.
    expect(treeBox!.x).toBeGreaterThanOrEqual(wsBox!.x - 1);
    expect(treeBox!.x).toBeLessThan(sectionBox!.x);
    expect(sectionBox!.x + sectionBox!.width).toBeLessThanOrEqual(detailsBox!.x + 1);
    expect(detailsBox!.x + detailsBox!.width).toBeLessThanOrEqual(wsBox!.x + wsBox!.width + 1);

    // Tree branch collapse is independent of navigation.
    await expect(page.getByRole('button', { name: childName, exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: `Collapse ${parentName}` }).click();
    await expect(page.getByRole('button', { name: childName, exact: true }).first()).toBeHidden();
    await page.getByRole('button', { name: `Expand ${parentName}` }).click();
    await expect(page.getByRole('button', { name: childName, exact: true }).first()).toBeVisible();

    // Sidebar collapse: browser reclaims the width, preference persists.
    const widthBefore = (await page.getByRole('region', { name: 'Library items' }).boundingBox())!.width;
    await page.getByRole('button', { name: 'Toggle folders panel' }).click();
    await expect(page.locator('aside[aria-label="Folders"]')).toHaveCount(0);
    const widthAfter = (await page.getByRole('region', { name: 'Library items' }).boundingBox())!.width;
    expect(widthAfter).toBeGreaterThan(widthBefore + 100);
    await page.reload();
    await expect(page.locator('aside[aria-label="Folders"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Toggle folders panel' }).click();

    // Inspector collapses independently and persists too.
    await page.getByRole('button', { name: 'Toggle details panel' }).click();
    await expect(page.locator('aside[aria-label="Item details"]')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('aside[aria-label="Item details"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Toggle details panel' }).click();
    await expect(page.locator('aside[aria-label="Item details"]')).toBeVisible();
  });

  test('recent files view lists the newest uploads', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop project only.');
    const stamp = Date.now();
    const filename = `recent-${stamp}.png`;
    await page.goto('/media');
    await uploadViaUi(page, filename);
    await page.getByRole('button', { name: 'Recent files', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Recent files' })).toBeVisible();
    await expect(page.getByRole('button', { name: `Select ${filename}` })).toBeVisible({ timeout: 15_000 });
  });

  test('mobile: folder drawer navigates; details open in a sheet and close on Back', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile project only.');
    const stamp = Date.now();
    const folderName = `mdrawer-${stamp}`;
    const filename = `mdetail-${stamp}.png`;
    await page.goto('/media');
    await createFolderViaUi(page, folderName);
    await uploadViaUi(page, filename);

    // Folder drawer: open from the current-folder control, pick the folder.
    // Retry the tap while aria-expanded is false: a tap can land on a node
    // replaced by the upload-completion re-render and be lost.
    const browseBtn = page.getByRole('button', { name: /Browse folders/ });
    const drawer = page.getByRole('dialog').last();
    await expect.poll(async () => {
      if (await drawer.isVisible().catch(() => false)) return true;
      if ((await browseBtn.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
        await browseBtn.tap().catch(() => undefined);
      }
      return false;
    }, { timeout: 15_000 }).toBe(true);
    await drawer.getByRole('button', { name: folderName, exact: true }).tap();
    await expect.poll(() => page.url()).toContain(`folder=`);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goBack();
    await expect(page.getByRole('button', { name: `Select ${filename}` })).toBeVisible({ timeout: 15_000 });

    // Details via the touch actions sheet.
    await page.getByRole('button', { name: `Actions for ${filename}` }).tap();
    await page.getByRole('button', { name: 'Details' }).tap();
    await expect(page.getByText('Filename')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(filename).first()).toBeVisible();
    await page.goBack();
    await expect(page.getByText('Filename')).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Select ${filename}` })).toBeVisible();
  });

  test('mobile: workspace fills the content region without document overflow', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile project only.');
    await page.goto('/media');
    const workspace = page.locator('[data-media-workspace]');
    await expect(workspace).toBeVisible();
    const wsBox = await workspace.boundingBox();
    const mainBox = await page.locator('#main-content').boundingBox();
    expect(wsBox && mainBox).toBeTruthy();
    // Edge-to-edge inside <main>: nearly the full main width.
    expect(wsBox!.width).toBeGreaterThan(mainBox!.width - 40);
    expect(wsBox!.x).toBeLessThanOrEqual(mainBox!.x + 2);
    // Virtually all remaining viewport height (topbar + bottom nav aside).
    expect(wsBox!.height).toBeGreaterThan(page.viewportSize()!.height * 0.55);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(wide).toBe(false);
  });
});
