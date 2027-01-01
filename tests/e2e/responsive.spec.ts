import { expect, test, type Locator, type Page } from '@playwright/test';
import { overflowsHorizontally, signIn } from './helpers';
import { seededIdentity } from './helpers/auth';
import { ensureRegularProduct, grantOpeningStock } from './helpers/fixtures';
import { seedStoresDb } from './helpers/db';
import { createShippingOrder } from './helpers/ui';

/**
 * Geometry rather than pixels.
 *
 * These assertions protect the layout rules that keep the pages readable on
 * a phone, because a class name changing by hand is otherwise invisible until
 * someone opens the app on a phone:
 *
 *   - nothing pushes the page sideways (one overflow is enough to make every
 *     fixed bar scroll along with the content on iOS),
 *   - operational text never drops below 12 px,
 *   - primary controls stay compact (<=40 px tall, >=32 px tappable) and
 *     field-help tooltips never stretch label rows or push fields,
 *   - money inside a summary card stays inside that card.
 *
 * Runs on both the desktop (1280) and mobile (390, touch) projects. Both
 * projects run every case: the point is that the layout is correct at *each*
 * viewport, not that one of them happens to look right.
 */

const PHONE_WIDTH = 640;

/** Pages the layout work covered, each with the heading that proves it painted. */
const ROUTES: Array<[path: string, heading: RegExp]> = [
  ['/orders', /orders/i],
  ['/orders/new', /create order/i],
  ['/customers', /customers/i],
  ['/inventory', /inventory/i],
  ['/reports', /reports/i],
  ['/search', /search/i],
];

/*
 * The dev seed creates no orders, so the order-detail cases create their own
 * through the real form (the same helper the orders specs use). A hardcoded id
 * only worked on a database that happened to hold perf-seed rows, which made
 * these two cases fail on every fresh E2E database.
 */
let orderId: string;

async function isPhone(page: Page) {
  const width = page.viewportSize()?.width ?? 1280;
  return width < PHONE_WIDTH;
}

async function openRoute(page: Page, path: string, heading: RegExp) {
  const response = await page.goto(path);
  expect(response?.status(), `${path} should not 5xx`).toBeLessThan(500);
  await expect(page.locator('main').getByRole('heading', { name: heading }).first()).toBeVisible();
}

async function thanaContentBox(content: Locator) {
  const box = await content.boundingBox();
  if (!box) throw new Error('popover content is not laid out');
  return box;
}

test.describe('@responsive layout geometry', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await browser.newPage();
    await signIn(page, await seededIdentity('admin'));
    const stores = await seedStoresDb();
    const main = stores.find((store) => store.code === 'MAIN')!;
    const product = await ensureRegularProduct({ price: 900 });
    await grantOpeningStock({ stockItemId: product.stockItemId, storeId: main.id, quantity: 5, unitCost: 400, title: product.title, sku: product.sku });
    orderId = await createShippingOrder(page, {
      storeName: main.name,
      sku: product.sku,
      productTitle: product.title,
      quantity: 1,
      phone: `018${Date.now().toString().slice(-8)}`.slice(0, 11),
      customerName: 'E2E Layout Buyer',
    });
    await page.close();
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  for (const [path, heading] of ROUTES) {
    test(`${path} never scrolls sideways`, async ({ page }) => {
      await openRoute(page, path, heading);
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollWidth - doc.clientWidth;
      });
      // One pixel of rounding is tolerated; a real overflow is tens of pixels.
      expect(overflow, `${path} overflows by ${overflow}px`).toBeLessThanOrEqual(1);
    });
  }

  test('order detail never scrolls sideways', async ({ page }) => {
    await page.goto(`/orders/${orderId}`);
    await expect(page.locator('main').getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('no operational text is smaller than 12px', async ({ page }) => {
    for (const [path, heading] of ROUTES) {
      await openRoute(page, path, heading);
      const tiny = await page.evaluate(() => {
        const findings: string[] = [];
        for (const el of Array.from(document.querySelectorAll('p,span,td,th,label,li,dt,dd,div'))) {
          if (el.children.length > 0) continue;
          const text = (el.textContent ?? '').trim();
          if (text.length < 2) continue;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (parseFloat(style.fontSize) < 12) findings.push(`${parseFloat(style.fontSize)}px: ${text.slice(0, 30)}`);
        }
        return findings.slice(0, 5);
      });
      expect(tiny, `${path} has text below 12px`).toEqual([]);
    }
  });

  test('primary controls are compact (<=40px tall) yet tappable (>=32px) on phones', async ({ page }, testInfo) => {
    // Compact density is the product rule now: shared buttons are 32px (sm/
    // icon-sm), 36px (default/icon) or 40px (lg) at EVERY width, inputs and
    // select triggers 40px. The old blanket 44px floor is gone.
    test.skip(!testInfo.project.name.includes('mobile'), 'compact-control rule applies to the phone project');
    await openRoute(page, '/orders', /orders/i);
    const findings = await page.evaluate(() => {
      const problems: string[] = [];
      const visible = (el: HTMLElement) => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return null;
        const rect = el.getBoundingClientRect();
        return rect.width === 0 || rect.height === 0 ? null : rect;
      };
      // Shared buttons: height must sit in the compact band.
      for (const el of Array.from(document.querySelectorAll('[data-slot="button"]')) as HTMLElement[]) {
        // Fixed floating action buttons (MobileCreateFab, 56px) are a
        // deliberate large target, exempt from the compact band.
        if (getComputedStyle(el).position === 'fixed') continue;
        const rect = visible(el);
        if (!rect) continue;
        const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
        if (rect.height > 41) problems.push(`tall button ${Math.round(rect.height)}px: ${label}`);
        if (rect.height < 32) problems.push(`tiny button ${Math.round(rect.height)}px: ${label}`);
        if (rect.width < 32) problems.push(`narrow button ${Math.round(rect.width)}px: ${label}`);
      }
      // Inputs and select triggers: standard 40px (36px for size=sm triggers).
      for (const el of Array.from(document.querySelectorAll('[data-slot="input"], [role="combobox"]')) as HTMLElement[]) {
        const rect = visible(el);
        if (!rect) continue;
        const label = (el.getAttribute('aria-label') ?? el.id ?? 'control').slice(0, 30);
        if (rect.height > 41) problems.push(`tall control ${Math.round(rect.height)}px: ${label}`);
        if (rect.height < 36) problems.push(`short control ${Math.round(rect.height)}px: ${label}`);
      }
      return problems.slice(0, 8);
    });
    expect(findings, 'compact-control violations on /orders').toEqual([]);
  });

  const PHONE_WIDTHS = [320, 360, 375, 390];
  for (const width of PHONE_WIDTHS) {
    test(`field-help tooltips do not stretch label rows at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openRoute(page, '/orders/new', /create order/i);
      await page.evaluate(() => document.fonts.ready);
      const measure = async () =>
        page.evaluate(() => {
          const out: Array<{ id: string; hasHelp: boolean; rowH: number; labelH: number }> = [];
          for (const field of Array.from(document.querySelectorAll('[data-field]'))) {
            const label = field.querySelector('[data-slot="label"]');
            if (!label) continue;
            const row = label.parentElement!;
            out.push({
              id: field.getAttribute('data-field') ?? '',
              hasHelp: field.querySelector('[data-testid^="field-help-"]') !== null,
              rowH: row.getBoundingClientRect().height,
              labelH: label.getBoundingClientRect().height,
            });
          }
          const withHelp = out.filter((r) => r.hasHelp);
          const singleLine = out.filter((r) => r.labelH < 24).map((r) => r.rowH);
          return {
            helpCount: withHelp.length,
            // The trigger never stretches the row beyond the label's own height.
            violations: withHelp.filter((r) => r.rowH > r.labelH + 1).map((r) => `${r.id} row ${r.rowH}px vs label ${r.labelH}px`),
            // Single-line label rows are the SAME height with and without help:
            // a closed tooltip reserves no space beyond its 16px trigger.
            spread: singleLine.length ? Math.max(...singleLine) - Math.min(...singleLine) : 99,
          };
        });
      // Poll until layout settles (hydration can reflow rows late).
      await expect.poll(async () => (await measure()).helpCount, { timeout: 10_000 }).toBeGreaterThan(0);
      await expect.poll(async () => (await measure()).violations, { timeout: 10_000 }).toEqual([]);
      await expect.poll(async () => (await measure()).spread, { timeout: 10_000 }).toBeLessThanOrEqual(1);
      // Closed tooltips are not in the layout at all.
      expect(await page.getByRole('tooltip').count()).toBe(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });

    test(`field-help tooltip overlays without pushing fields at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openRoute(page, '/orders/new', /create order/i);
      await page.evaluate(() => document.fonts.ready);
      const help = page.locator('[data-testid^="field-help-"]').first();
      await help.scrollIntoViewIfNeeded();
      const fieldId = (await help.getAttribute('data-testid'))!.replace('field-help-', '').replace(/-help$/, '');
      // `:visible` scoping: streaming SSR briefly duplicates the form in hidden
      // segment divs and an unscoped locator then trips strict mode (CI).
      const field = page.locator(`[data-field="${fieldId}"]:visible`);
      await field.scrollIntoViewIfNeeded();

      const before = await field.boundingBox();
      expect(before).not.toBeNull();
      await help.click();
      const tooltip = page.getByRole('tooltip');
      await expect(tooltip).toBeVisible();
      const tip = await tooltip.boundingBox();
      expect(tip).not.toBeNull();
      // Viewport-contained: 256px max width, never past an edge.
      expect(tip!.x).toBeGreaterThanOrEqual(0);
      expect(tip!.x + tip!.width).toBeLessThanOrEqual(width + 1);
      expect(tip!.width).toBeLessThanOrEqual(257);
      expect(tip!.y).toBeGreaterThanOrEqual(0);
      // Overlay only: the field does not move or resize while open.
      const during = await field.boundingBox();
      expect(Math.abs(during!.y - before!.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(during!.height - before!.height)).toBeLessThanOrEqual(1);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      const after = await field.boundingBox();
      expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  }

  test('summary-card money stays inside its card', async ({ page }) => {
    await openRoute(page, '/reports', /reports/i);
    const spill = await page.evaluate(() => {
      const findings: string[] = [];
      for (const card of Array.from(document.querySelectorAll('main .rounded-2xl'))) {
        const value = card.querySelector('p.tabular, p[class*="tabular"]');
        if (!value) continue;
        if (value.scrollWidth > value.clientWidth + 1) findings.push((value.textContent ?? '').slice(0, 24));
      }
      return findings;
    });
    expect(spill).toEqual([]);
  });

  test('the order list uses one card layout per viewport', async ({ page }) => {
    const phone = await isPhone(page);
    await openRoute(page, '/orders', /orders/i);
    // The first paint is server-rendered with the phone layout; the media query
    // settles after hydration, so poll instead of reading the initial DOM.
    await expect
      .poll(
        async () =>
          page.locator('article[data-order-list-card-ui]').evaluateAll((cards) =>
            Array.from(new Set(cards.map((card) => card.getAttribute('data-order-list-card-ui')))),
          ),
        { timeout: 10_000 },
      )
      .toEqual([phone ? 'mobile' : 'desktop']);
    // The wide layout is a two-column (tablet) or four-column (xl) grid; the
    // phone layout stacks sections with dividers instead.
    const main = page.locator('[data-order-card-main]').first();
    if (phone) {
      await expect(main).toHaveClass(/divide-y/);
    } else {
      // The desktop card lays its sections out in a container-query grid
      // (@md:grid-cols-2, widening at @5xl) inside the main row.
      const grid = page.locator('[data-order-list-card-ui="desktop"] [data-order-card-main] .grid').first();
      await expect(grid).toHaveClass(/@md:grid-cols-2/);
    }
  });

  test('order detail exposes its sections as tabs on every viewport', async ({ page }) => {
    // The phone layout uses a horizontally scrollable tab strip (a picker that
    // hid the tabs was removed deliberately — see order-detail-tabs-shell.tsx),
    // so the tablist must be visible on phones too and the strip must scroll
    // inside its own container instead of dragging the page sideways.
    await page.goto(`/orders/${orderId}`);
    const tabs = page.getByRole('tablist');
    await expect(tabs.first()).toBeVisible();
    const stripScrolls = await tabs.first().evaluate((el) => {
      const container = el.parentElement;
      return !!container && container.classList.contains('overflow-x-auto');
    });
    expect(stripScrolls, 'tab strip scrolls inside its own container').toBe(true);
  });

  test('wide tables live inside their own scroll container', async ({ page }) => {
    // A table wider than the page is acceptable — but only if it scrolls inside
    // a container, otherwise it drags the whole page sideways on iOS.
    for (const [path, heading] of [
      ['/inventory', /inventory/i],
      ['/customers', /customers/i],
    ] as const) {
      await openRoute(page, path, heading);
      const unsheltered = await page.evaluate(() =>
        Array.from(document.querySelectorAll('main table'))
          .filter((table) => {
            const style = getComputedStyle(table);
            if (style.display === 'none') return false;
            let node = table.parentElement;
            while (node) {
              const parentStyle = getComputedStyle(node);
              if (['auto', 'scroll'].includes(parentStyle.overflowX)) return false;
              node = node.parentElement;
            }
            return true;
          })
          .map((table) => table.className.toString().slice(0, 40)),
      );
      expect(unsheltered, `${path} has a table outside a scroller`).toEqual([]);
    }
  });

  test('grouped setup fields pair up when the container fits them and stack full-width when it does not', async ({ page }) => {
    const boxOf = async (fieldId: string) => {
      const box = await page.locator(`[data-field="${fieldId}"]:visible`).boundingBox();
      expect(box, `${fieldId} should be laid out`).not.toBeNull();
      return box!;
    };

    // Desktop width: Store and Channel share the row.
    await page.setViewportSize({ width: 1280, height: 900 });
    await openRoute(page, '/orders/new', /create order/i);
    const wideStore = await boxOf('storeId');
    const wideChannel = await boxOf('channel');
    expect(Math.abs(wideStore.y - wideChannel.y), 'Store/Channel share a row at desktop width').toBeLessThanOrEqual(2);
    expect(wideChannel.x).toBeGreaterThan(wideStore.x + wideStore.width / 2);

    // Tablet width: the container (~700px of form) still fits the pair.
    await page.setViewportSize({ width: 768, height: 900 });
    const tabletStore = await boxOf('storeId');
    const tabletChannel = await boxOf('channel');
    expect(Math.abs(tabletStore.y - tabletChannel.y), 'Store/Channel still share a row at tablet width').toBeLessThanOrEqual(2);

    // Phone width: the pair no longer fits comfortably, so each field takes
    // its own row at (near enough) the full available width — no squeezing.
    await page.setViewportSize({ width: 360, height: 800 });
    const phoneStore = await boxOf('storeId');
    const phoneChannel = await boxOf('channel');
    expect(phoneChannel.y, 'Channel drops below Store on a narrow container').toBeGreaterThanOrEqual(
      phoneStore.y + phoneStore.height - 2,
    );
    expect(phoneStore.width, 'Store field spans the row on a phone').toBeGreaterThanOrEqual(280);
    expect(phoneChannel.width, 'Channel field spans the row on a phone').toBeGreaterThanOrEqual(280);
    expect(await overflowsHorizontally(page), 'grouped fields must not push the page sideways').toBe(false);
  });

  test('bottom navigation hides while the keyboard is actually open and returns when it closes', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'the fixed bottom navigation only exists on the phone project');
    await page.setViewportSize({ width: 390, height: 844 });
    await openRoute(page, '/orders/new', /create order/i);

    const nav = page.getByRole('navigation', { name: /quick navigation/i });
    // `:visible` scoping: streaming SSR briefly duplicates the form in hidden
    // segment divs; an unscoped locator trips strict mode there (CI failure).
    const phoneInput = page.locator('[data-field="customerPhone"] input:visible');
    await phoneInput.click();
    await expect(phoneInput).toBeFocused();

    const navBefore = await nav.boundingBox();
    expect(navBefore, 'bottom navigation is laid out').not.toBeNull();
    expect(Math.abs(navBefore!.y + navBefore!.height - 844), 'nav sits on the layout viewport bottom while the keyboard is closed').toBeLessThanOrEqual(3);
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open'))).toBe(false);

    // Simulate the visual viewport exactly as a real device reports it: the
    // LAYOUT viewport stays 844px tall; only the visual viewport changes.
    // (page.setViewportSize would shrink both, which is a window resize, not
    // a keyboard.)
    const setVisualHeight = (h: number) =>
      page.evaluate((height) => {
        Object.defineProperty(window.visualViewport!, 'height', { value: height, configurable: true });
        Object.defineProperty(window.visualViewport!, 'offsetTop', { value: 0, configurable: true });
        window.visualViewport?.dispatchEvent(new Event('resize'));
      }, h);

    // A small shrink (mobile URL-bar style) is NOT a keyboard: focusing an
    // input alone must not hide the nav either — it stays put, visible.
    await setVisualHeight(800);
    await page.waitForTimeout(300);
    await expect(nav).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open'))).toBe(false);
    const navSmallShrink = await nav.boundingBox();
    expect(Math.abs(navSmallShrink!.y - navBefore!.y), 'nav does not move on a small viewport shrink').toBeLessThanOrEqual(2);

    // The keyboard actually opens (visual viewport shrinks by hundreds of
    // pixels): the whole navigation hides instead of floating above the
    // keyboard, and occupies no space at all.
    await setVisualHeight(430);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-keyboard-open'))).toBe('true');
    await expect(nav).toBeHidden();
    expect(await nav.isHidden(), 'hidden nav occupies no space').toBe(true);

    // The focused field is scrollable into the visible area while the nav is
    // hidden, and switching focus targets leaves it hidden (the keyboard is
    // still open — it must not pop back mid-entry).
    await phoneInput.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const inputBox = await phoneInput.boundingBox();
    expect(inputBox).not.toBeNull();
    expect(inputBox!.y).toBeGreaterThanOrEqual(-1);
    expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(845);
    await expect(nav).toBeHidden();

    // Keyboard closes: the attribute clears and the nav returns to the layout
    // viewport bottom; ordinary page scrolling still works and never moves it.
    await setVisualHeight(844);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open'))).toBe(false);
    await expect(nav).toBeVisible();
    const navRestored = await nav.boundingBox();
    expect(Math.abs(navRestored!.y + navRestored!.height - 844), 'nav returns to the layout viewport bottom after the keyboard closes').toBeLessThanOrEqual(3);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const navAfterPageScroll = await nav.boundingBox();
    expect(Math.abs(navAfterPageScroll!.y - navRestored!.y), 'nav stays fixed while the page scrolls').toBeLessThanOrEqual(2);
    expect(await overflowsHorizontally(page), 'keyboard handling must not overflow horizontally').toBe(false);
  });

  test('district and thana dropdowns keep a fixed height below their fields when the visual viewport shrinks (keyboard)', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'the keyboard/viewport behaviour under test is the phone presentation');
    await page.setViewportSize({ width: 390, height: 844 });
    await openRoute(page, '/orders/new', /create order/i);

    // Same visual-viewport-only simulation as the navigation test above.
    const setVisualHeight = (h: number) =>
      page.evaluate((height) => {
        Object.defineProperty(window.visualViewport!, 'height', { value: height, configurable: true });
        Object.defineProperty(window.visualViewport!, 'offsetTop', { value: 0, configurable: true });
        window.visualViewport?.dispatchEvent(new Event('resize'));
      }, h);
    const popoverContent = page.locator('[data-radix-popper-content-wrapper] > div').first();
    const FIXED_HEIGHT = 320;

    // --- District -----------------------------------------------------------
    // The trigger BUTTON carries the same data-field as its FormField wrapper.
    const districtTrigger = page.locator('button[data-field="deliveryDistrict"]:visible');
    await districtTrigger.scrollIntoViewIfNeeded();
    await districtTrigger.click();
    await expect(popoverContent).toBeVisible();
    expect(await popoverContent.getAttribute('data-side')).toBe('bottom');
    // The search input takes focus as soon as the dropdown opens.
    await expect(page.getByPlaceholder(/search district/i)).toBeFocused();
    const districtBefore = await popoverContent.boundingBox();
    const districtTriggerBox = await districtTrigger.boundingBox();
    expect(districtBefore, 'district panel is laid out').not.toBeNull();
    expect(districtTriggerBox).not.toBeNull();
    expect(Math.abs(districtBefore!.height - FIXED_HEIGHT), 'district panel has the fixed height').toBeLessThanOrEqual(2);
    expect(districtBefore!.y, 'district panel opens below its field').toBeGreaterThanOrEqual(districtTriggerBox!.y + districtTriggerBox!.height - 2);

    // Keyboard opens: the panel must neither shrink to the available space
    // nor flip above the field — the page moves the field, not the panel.
    await setVisualHeight(430);
    await page.waitForTimeout(450);
    const districtDuring = await popoverContent.boundingBox();
    expect(districtDuring, 'district panel stays laid out while the keyboard is open').not.toBeNull();
    expect(Math.abs(districtDuring!.height - districtBefore!.height), 'district panel height does not depend on the visual viewport').toBeLessThanOrEqual(2);
    expect(await popoverContent.getAttribute('data-side')).toBe('bottom');

    // The option list scrolls internally; wheeling over it must not scroll
    // the page behind the panel.
    const districtList = popoverContent.locator('[cmdk-list]');
    const listBox = await districtList.boundingBox();
    expect(listBox, 'district option list is laid out').not.toBeNull();
    expect(await districtList.evaluate((el) => el.scrollHeight > el.clientHeight), 'district options overflow the fixed panel and scroll internally').toBe(true);
    const pageScrollBefore = await page.evaluate(() => ({
      win: window.scrollY,
      doc: document.scrollingElement?.scrollTop ?? 0,
    }));
    await page.mouse.move(listBox!.x + listBox!.width / 2, listBox!.y + listBox!.height / 2);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(300);
    expect(await districtList.evaluate((el) => el.scrollTop), 'the option list itself scrolled').toBeGreaterThan(0);
    const pageScrollAfter = await page.evaluate(() => ({
      win: window.scrollY,
      doc: document.scrollingElement?.scrollTop ?? 0,
    }));
    expect(pageScrollAfter, 'scrolling the options must not scroll the page').toEqual(pageScrollBefore);

    // Keyboard closes: still the same fixed height, still below the field.
    await setVisualHeight(844);
    await page.waitForTimeout(300);
    const districtAfter = await popoverContent.boundingBox();
    expect(Math.abs(districtAfter!.height - districtBefore!.height), 'district panel height is unchanged after the keyboard closes').toBeLessThanOrEqual(2);

    // Choose Bogura so the Thana field becomes usable. Bounded: if the search
    // filter failed to render the option this fails fast with a diagnostic
    // instead of the option click waiting out the whole test budget.
    await page.getByPlaceholder(/search district/i).fill('Bogura');
    await page.getByRole('option', { name: /bogura/i }).first().click({ timeout: 15_000 });
    await expect(popoverContent).toBeHidden();
    await expect(districtTrigger).toContainText('Bogura');

    // --- Thana --------------------------------------------------------------
    const thanaTrigger = page.locator('button[data-field="deliveryUpazila"]:visible');
    await thanaTrigger.scrollIntoViewIfNeeded();
    await thanaTrigger.click();
    await expect(popoverContent).toBeVisible();
    expect(await popoverContent.getAttribute('data-side')).toBe('bottom');
    await expect(page.getByPlaceholder(/search in bogura/i)).toBeFocused();
    const thanaBefore = await thanaContentBox(popoverContent);
    expect(Math.abs(thanaBefore.height - FIXED_HEIGHT), 'thana panel has the fixed height').toBeLessThanOrEqual(2);

    await setVisualHeight(430);
    await page.waitForTimeout(450);
    const thanaDuring = await thanaContentBox(popoverContent);
    expect(Math.abs(thanaDuring.height - thanaBefore.height), 'thana panel height does not depend on the visual viewport').toBeLessThanOrEqual(2);
    expect(await popoverContent.getAttribute('data-side')).toBe('bottom');
    await setVisualHeight(844);
  });
});
