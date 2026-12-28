import { expect, test, type Page } from '@playwright/test';
import { Client } from 'pg';
import { signIn, SEEDED_ADMIN } from './helpers/auth';
import { e2eDatabaseUrl, one } from './helpers/db';

/**
 * Store/Channel pairing on the order form is decided by the width
 * available to their FieldRow container (a CSS container query), not by
 * the device: side by side whenever the container fits a comfortable
 * pair, each full-width on its own row when it does not — with no
 * clipped controls and no horizontal overflow at any width.
 */

type Box = { top: number; left: number; width: number; height: number };

async function fieldBox(page: Page, fieldId: string): Promise<Box> {
  const data = await page.evaluate((id) => {
    const els = [...document.querySelectorAll(`[data-field="${id}"]`)];
    const el = els.find((e) => e.getBoundingClientRect().width > 0) ?? els[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  }, fieldId);
  expect(data, `field ${fieldId} rendered`).not.toBeNull();
  return data!;
}

async function rowWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-field-row]')];
    const el = els.find((e) => e.getBoundingClientRect().width > 0) ?? els[0];
    return el ? el.getBoundingClientRect().width : 0;
  });
}

async function gotoNewOrder(page: Page) {
  await signIn(page, SEEDED_ADMIN);
  await page.goto('/orders/new');
  await expect(page.locator('[data-field="storeId"]').first()).toBeVisible();
}

test('Store and Channel share a row whenever the container allows', async ({ page }) => {
  await gotoNewOrder(page);
  // 1440 (wide desktop), 1024 (the lg squeeze that used to stack them),
  // and 480 (a 406px container just above the pairing floor).
  for (const width of [1440, 1024, 480]) {
    await page.setViewportSize({ width, height: 900 });
    const store = await fieldBox(page, 'storeId');
    const channel = await fieldBox(page, 'channel');
    expect(Math.abs(store.top - channel.top), `same row at ${width}px`).toBeLessThanOrEqual(4);
    expect(channel.left, `channel right of store at ${width}px`).toBeGreaterThan(store.left + 100);
    expect(channel.width, `reasonable column width at ${width}px`).toBeGreaterThanOrEqual(170);
    expect(await rowWidth(page)).toBeGreaterThanOrEqual(384);
  }
});

test('Store and Channel stack full-width in a narrow container', async ({ page }) => {
  await gotoNewOrder(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const store = await fieldBox(page, 'storeId');
  const channel = await fieldBox(page, 'channel');
  // Channel starts strictly below Store's bottom edge…
  expect(channel.top).toBeGreaterThanOrEqual(store.top + store.height - 4);
  // …at the same left edge and the full available width.
  expect(Math.abs(channel.left - store.left)).toBeLessThanOrEqual(2);
  expect(Math.abs(channel.width - store.width)).toBeLessThanOrEqual(2);
  expect(store.width).toBeGreaterThanOrEqual((await rowWidth(page)) - 2);
});

test('no horizontal overflow at any width', async ({ page }) => {
  await gotoNewOrder(page);
  for (const width of [1440, 1280, 1024, 900, 768, 480, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth, `no horizontal overflow at ${width}px`).toBeLessThanOrEqual(
      overflow.innerWidth + 1,
    );
  }
});

test('a long store name truncates inside its select instead of overflowing', async ({ page }) => {
  await gotoNewOrder(page);
  const trigger = page.locator('[data-field="storeId"]').first().locator('[role="combobox"]');
  const shownName = (await trigger.innerText()).trim();
  const store = await one<{ id: string; name: string }>('SELECT id, name FROM "Store" WHERE name = $1', [shownName]);
  test.skip(!store, 'selected store not identifiable by its displayed name');

  // The shared db helper is a read-only assertion layer; this one test
  // needs a real (restored) rename, so it uses its own client.
  const longName = 'A Very Long Store Name That Keeps Going — Bogura North Branch Warehouse';
  const client = new Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query('UPDATE "Store" SET name = $1 WHERE id = $2', [longName, store!.id]);
    try {
      for (const width of [1024, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.reload();
        await expect(page.locator('[data-field="storeId"]').first()).toBeVisible();
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(overflow.scrollWidth, `long name fits at ${width}px`).toBeLessThanOrEqual(overflow.innerWidth + 1);
        // The control itself stays inside the page: the value truncates.
        const box = await trigger.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      }
    } finally {
      await client.query('UPDATE "Store" SET name = $1 WHERE id = $2', [store!.name, store!.id]);
    }
  } finally {
    await client.end();
  }
});
