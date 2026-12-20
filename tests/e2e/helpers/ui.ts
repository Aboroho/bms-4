import { expect, type Page } from '@playwright/test';

/**
 * Reusable UI flows for order workflows (Stage 3). Every function drives the
 * real form the way staff do — no direct state mutation.
 */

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

export async function fillShippingCustomer(page: Page, input: ShippingOrderInput): Promise<void> {
  await page.locator('#customerPhone').fill(input.phone ?? '01712345678');
  await page.locator('#customerName').fill(input.customerName ?? 'E2E Buyer');
  await page.locator('#deliveryAddress').fill('12 Test Road, Bogura');
  // The fixed mobile action bar can sit over the field; the flow, not
  // hit-testing, is what these helpers assert.
  const district = page.locator('#deliveryDistrict');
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
  const trigger = page.locator('#storeId');
  await trigger.click({ force: true });
  await trigger.getAttribute('aria-expanded', { timeout: 5_000 });
  await page.getByRole('option', { name: storeName, exact: true }).first().click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false', { timeout: 5_000 });
}

/** Opens the shared product picker, searches by SKU, adds one unit. */
export async function addProductViaPicker(page: Page, search: string): Promise<void> {
  const trigger = page.getByRole('button', { name: /add products/i }).first();
  // A plain (stability-checked) click: a forced click during a customer-lookup
  // re-render lands on a detached node and silently does nothing.
  await trigger.click({ timeout: 8_000 }).catch(() => trigger.click({ force: true }));
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const searchBox = dialog.getByLabel(/search products/i).or(dialog.getByPlaceholder(/search/i)).first();
  await searchBox.fill(search);
  // Desktop: the product card is a button that expands to the variant row.
  // Mobile: the card is a plain <li> with its Add button already rendered.
  const card = dialog.getByRole('button', { name: new RegExp(escapeRegExp(search), 'i') }).first();
  const addButton = dialog.getByRole('button', { name: /^add$/i }).first();
  // Wait for results (either shape) before deciding which flow we are in.
  await expect(card.or(addButton).first(), `picker result for "${search}"`).toBeVisible({ timeout: 25_000 });
  if (await card.isVisible().catch(() => false)) {
    await card.click();
  }
  // The search leaves a single matching product, so its Add is the only one.
  await expect(addButton, `picker Add button for "${search}"`).toBeVisible({ timeout: 25_000 });
  await addButton.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

  if (input.lineDiscount) {
    await page.getByLabel(`Discount value for ${input.sku}`).locator('visible=true').first().fill(input.lineDiscount);
  }
  if (input.deliveryCharge) await page.locator('#deliveryCharge').fill(input.deliveryCharge);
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
  await page.waitForURL(/\/orders\/(?!new)[a-z0-9]{15,}/i, { timeout: 30_000 });
  const url = new URL(page.url());
  return url.pathname.split('/').pop()!;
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
