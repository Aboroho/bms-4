import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Reusable UI flows for order workflows (Stage 3). Every function drives the
 * real form the way staff do — no direct state mutation.
 */

/**
 * Open a Radix select/combobox and click an option, with the same bounded
 * re-open loop as the district picker below: a trigger click can land during
 * progressive hydration before React has attached Radix's listeners, the
 * listbox never mounts, and an unbounded option locator would then wait out
 * the whole test budget (observed as a 120 s hang in CI). Re-open with
 * bounded probes until the option is really there; fail fast with a reason
 * if it never appears.
 */
export async function selectRadixOption(page: Page, trigger: Locator, option: Locator): Promise<void> {
  let picked = false;
  for (let attempt = 0; attempt < 3 && !picked; attempt++) {
    if (await option.isVisible().catch(() => false)) {
      await option.click();
      picked = true;
      break;
    }
    await trigger.click({ force: true });
    await page.waitForTimeout(300);
  }
  if (!picked) {
    throw new Error(`Radix option never became visible after re-opening the trigger 3 times (locator: ${option}).`);
  }
}

export interface ShippingOrderInput {
  storeName: string;
  sku: string;
  productTitle: string;
  quantity: number;
  phone?: string;
  customerName?: string;
  district?: string;
  deliveryCharge?: string;
  amountPaid?: string;
  lineDiscount?: string;
  orderDiscountValue?: string;
  orderDiscountType?: 'FIXED' | 'PERCENT';
  internalNote?: string;
  courierNote?: string;
  holdUntil?: string;
}

export async function fillShippingCustomer(
  page: Page,
  input: Pick<ShippingOrderInput, 'phone' | 'customerName' | 'district'>,
): Promise<void> {
  // `:visible` scoping: during streaming SSR the form briefly exists twice
  // (revealed tree + hidden segment divs); unscoped #id locators polling in
  // that window trip strict mode. Same pattern as the quantity fields below.
  await page.locator('#customerPhone:visible').fill(input.phone ?? '01712345678');
  await page.locator('#customerName:visible').fill(input.customerName ?? 'E2E Buyer');
  await page.locator('#deliveryAddress:visible').fill('12 Test Road, Bogura');
  // The fixed mobile action bar can sit over the field; the flow, not
  // hit-testing, is what these helpers assert.
  const district = page.locator('#deliveryDistrict:visible');
  await district.click({ force: true });
  // Radix needs a frame to mount the listbox portal (rapid select→select
  // switching can drop the first open).
  await district.getAttribute('aria-expanded', { timeout: 5_000 });
  for (let attempt = 0; attempt < 3; attempt++) {
    const option = page.getByRole('option', { name: input.district ?? 'Bogura' }).first();
    if (await option.isVisible().catch(() => false)) {
      await option.click();
      await expect(district).toHaveAttribute('aria-expanded', 'false', { timeout: 5_000 });
      break;
    }
    await district.click({ force: true });
    await page.waitForTimeout(300);
  }
  // A lingering Radix portal swallows the next click (mobile "Add products"
  // silently no-ops) — dismiss whatever is open before moving on.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
}

export async function selectStore(page: Page, storeName: string): Promise<void> {
  const trigger = page.locator('#storeId:visible');
  const option = page.getByRole('option', { name: storeName, exact: true }).first();
  // Same hydration race as the district picker: on a cold dev server the first
  // forced click can land before React has attached Radix, so the trigger looks
  // pressed but no listbox exists. Re-open until the option is really there.
  await expect(trigger).toBeVisible({ timeout: 15_000 });
  let picked = false;
  for (let attempt = 0; attempt < 5 && !picked; attempt++) {
    await trigger.click({ force: true });
    if (await option.isVisible().catch(() => false)) {
      await option.click();
      picked = true;
      break;
    }
    await page.waitForTimeout(300);
  }
  if (!picked) throw new Error(`store option "${storeName}" never opened`);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false', { timeout: 5_000 });
}

/**
 * Opens the shared product picker, searches by SKU, adds one unit.
 *
 * The picker renders two layouts: desktop cards are buttons that expand to the
 * variant row and end in one shared Add, while the mobile body renders a grid of
 * `<li>` cards that each carry their own Add. Both read their rows from an async
 * search, so an Add that is already on screen may still belong to the previous,
 * unfiltered list — clicking that adds the wrong product. The flow below always
 * binds the click to the card holding the requested SKU and then proves the line
 * it asked for exists, so a mis-add fails here with the SKU named.
 */
export async function addProductViaPicker(page: Page, search: string): Promise<void> {
  const trigger = page.getByRole('button', { name: /add products/i }).first();
  // A plain (stability-checked) click: a forced click during a customer-lookup
  // re-render lands on a detached node and silently does nothing.
  await trigger.click({ timeout: 8_000 }).catch(() => trigger.click({ force: true }));
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const searchBox = dialog.getByLabel(/search products/i).or(dialog.getByPlaceholder(/search/i)).first();
  await searchBox.fill(search);
  /*
   * Both layouts render one `<li>` card per product and put that card's Add
   * inside it (desktop reveals the Add when the card is expanded; the mobile
   * body shows it already). Scoping to the card that carries the searched SKU
   * is what keeps this honest: a page-level "first Add" belongs to the previous,
   * unfiltered result list until the async search lands, and clicking it adds
   * whatever product happened to be first.
   */
  const skuPattern = new RegExp(escapeRegExp(search), 'i');
  const card = dialog.locator('li', { hasText: skuPattern }).first();
  await expect(card, `picker card for "${search}"`).toBeVisible({ timeout: 25_000 });
  /*
   * The card header is a toggle that expands the variant row and fires the
   * async detail load the Add button depends on. A single isVisible() probe
   * races the search-results re-render (and, on a cold dev server, route
   * compiles): miss the probe and the card never expands, so no Add button
   * ever renders. Retry the expand — guarded by aria-expanded so an
   * already-expanded card is never toggled shut — until Add appears; the
   * bounded expect below stays the real assertion.
   */
  const toggle = card.getByRole('button', { name: skuPattern }).first();
  const addButton = card.getByRole('button', { name: /^add$/i }).first();
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await addButton.isVisible().catch(() => false)) break;
    if (await toggle.isVisible().catch(() => false)) {
      const expanded = await toggle.getAttribute('aria-expanded').catch(() => null);
      if (expanded !== 'true') await toggle.click().catch(() => undefined);
    }
    await page.waitForTimeout(500);
  }
  await expect(addButton, `picker Add button for "${search}"`).toBeVisible({ timeout: 25_000 });
  // Bounded: a search re-render can detach the button mid-click; retrying
  // unbounded would wait out the whole test budget.
  await addButton.click({ timeout: 10_000 });

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // Fail here, with the SKU named, if the wrong product was added: every caller
  // goes on to edit the line it asked for.
  // The form renders its desktop table and its mobile cards in the same tree, so
  // the label exists twice; only the one in the active layout is visible.
  await expect(
    page.getByLabel(new RegExp(`^Quantity for ${escapeRegExp(search)}`, 'i')).locator('visible=true').first(),
    `order line for "${search}"`,
  ).toBeVisible({ timeout: 25_000 });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Opens one section of the order detail page on either layout.
 *
 * From `sm` up the sections are a tab strip; on a phone the same sections are
 * behind a labelled "Choose an order section" picker, and the tab strip is
 * still in the DOM but `display: none`. A test that only clicks a tab therefore
 * hangs on the mobile project, so this helper asks the layout what it offers.
 */
export async function openOrderSection(page: Page, name: RegExp): Promise<void> {
  const tab = page.getByRole('tab', { name });
  if (await tab.first().isVisible().catch(() => false)) {
    // Verify the tab actually activated: a click landing during progressive
    // hydration can be swallowed, and the section then stays closed while the
    // caller asserts content that never shows (CI courier failure). Retries
    // stay bounded.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await tab.first().click();
      if (await expect(tab.first()).toHaveAttribute('aria-selected', 'true', { timeout: 5_000 }).then(() => true, () => false)) {
        return;
      }
    }
    throw new Error(`order section tab "${name}" never became aria-selected after 3 clicks`);
  }
  const picker = page.getByLabel(/choose an order section/i);
  await expect(picker).toBeVisible();
  await picker.click();
  const option = page.getByRole('option', { name }).first();
  await expect(option).toBeVisible();
  // Bounded: an unbounded click here waits out the whole test budget when the
  // option detaches mid-flight.
  await option.click({ timeout: 10_000 });
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
}

/** Full shipping-order creation; returns the order id from the URL. */
export async function createShippingOrder(page: Page, input: ShippingOrderInput): Promise<string> {
  await page.goto('/orders/new');
  await expect(page.getByRole('navigation', { name: 'Form sections' })).toBeVisible();
  await selectStore(page, input.storeName);
  await fillShippingCustomer(page, input);
  await addProductViaPicker(page, input.sku);

  const qty = page.getByLabel(`Quantity for ${input.sku}`).locator('visible=true').first();
  await qty.fill(String(input.quantity));

  // Line-discount controls are intentionally not rendered on the create form
  // (they live on the edit form), so a requested line discount is applied
  // right after creation via the edit page below.
  if (input.deliveryCharge) {
    /*
     * Delivery is calculated from the store's rules now, so the field starts
     * read-only. These specs assert an exact amount, so they take the field over
     * through the permitted override and then type it — the same path an
     * operator uses.
     */
    // The button's accessible name comes from its aria-label, not its
    // visible "Override" text.
    const override = page.getByRole('button', { name: /^override delivery charge$/i }).locator('visible=true').first();
    if (await override.count()) await override.click();
    await page.locator('#deliveryCharge').locator('visible=true').first().fill(input.deliveryCharge);
  }
  if (input.orderDiscountValue) {
    await page.locator('#orderDiscountValue').fill(input.orderDiscountValue);
    if (input.orderDiscountType) {
      // Radix select: trigger is a button, options read "৳ off" / "% off".
      const trigger = page.locator('#orderDiscountType');
      const optionName = input.orderDiscountType === 'PERCENT' ? '% off' : '৳ off';
      let picked = false;
      for (let attempt = 0; attempt < 5 && !picked; attempt++) {
        // JS click: the trigger sits under the mobile action bar and the page
        // is mid-re-render, so coordinate clicks are unreliable here.
        await trigger.evaluate((el) => (el as HTMLElement).click()).catch(() => undefined);
        const option = page.getByRole('option', { name: optionName }).first();
        if (await option.isVisible().catch(() => false)) {
          await option.click();
          picked = true;
        } else {
          await page.waitForTimeout(300);
        }
      }
      if (!picked) throw new Error(`order discount type option "${optionName}" never opened`);
    }
  }
  if (input.amountPaid) await page.locator('#amountPaid').fill(input.amountPaid);
  if (input.internalNote) await page.locator('#internalNote').fill(input.internalNote);
  if (input.courierNote) await page.locator('#courierNote').fill(input.courierNote);

  await page.getByRole('button', { name: 'Create order' }).first().click();
  await page.waitForURL(/\/orders\/(?!new)[a-z0-9]{15,}/i, { timeout: 90_000 });
  const url = new URL(page.url());
  const orderId = url.pathname.split('/').pop()!;

  if (input.lineDiscount) {
    /*
     * Only the edit form renders line-discount controls (the create form
     * hides them by design). Create first, then apply the requested discount
     * through the normal edit + Save path so the persisted document matches
     * what the operator would have entered on any surface where the field
     * exists.
     */
    await page.goto(`/orders/${orderId}/edit`);
    /*
     * A discount-free line opens with no type chosen ("—") and its amount
     * input disabled: pick the ৳ type first, which unlocks the amount —
     * the same two steps an operator takes on the edit form.
     */
    const typeTrigger = page.getByLabel(`Discount type for ${input.sku}`).locator('visible=true').first();
    await typeTrigger.click();
    await page.getByRole('option', { name: '৳' }).first().click();
    await page.getByLabel(`Discount value for ${input.sku}`).locator('visible=true').first().fill(input.lineDiscount);
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await page.waitForURL(new RegExp(`/orders/${orderId}$`), { timeout: 90_000 });
  }
  return orderId;
}

/**
 * Drives the detail-page status flow: "Change status" menu → pick the target
 * label → confirm in the dialog. Returns once the dialog closes.
 */
export async function changeOrderStatusViaUi(
  page: Page,
  targetLabel: string,
  options: { confirmLabel?: string; reason?: string } = {},
): Promise<void> {
  const confirmLabel = options.confirmLabel ?? 'Confirm change';
  const trigger = page.getByRole('button', { name: /change status/i }).first();
  await trigger.scrollIntoViewIfNeeded().catch(() => undefined);
  await trigger.click({ timeout: 10_000 });
  const item = page.getByRole('menuitem', { name: targetLabel, exact: true }).first();
  await expect(item, `status menu item "${targetLabel}"`).toBeVisible({ timeout: 5_000 });
  await item.click();
  const confirm = page.getByRole('button', { name: confirmLabel }).first();
  await expect(confirm, `confirm button "${confirmLabel}"`).toBeVisible({ timeout: 5_000 });
  if (options.reason) {
    // Cancellations and overrides require a reason of at least 5 characters.
    await page.getByLabel(/^reason/i).fill(options.reason);
  }
  await confirm.click();
  await expect(confirm).toBeHidden({ timeout: 15_000 });
}
