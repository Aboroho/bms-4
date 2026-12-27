import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closeDb, execSetup, seedStoresDb } from './helpers/db';
import { seededIdentity, signIn } from './helpers/auth';

/**
 * Unified-chat mobile experience + attachment rendering, in a REAL browser.
 *
 * Fixture: one Messenger conversation (inbound text, inbound image stored
 * under UPLOAD_DIR, outbound SENT, outbound FAILED, inbound latest) seeded
 * straight into the disposable e2e database. Mobile-project tests assert
 * the genuine full-screen surface (shell covers the dashboard chrome,
 * exactly one header, body scroll locked, composer glued to the visual
 * viewport across a keyboard-style resize, back/browser-back restore the
 * preserved list). Desktop tests assert the three-panel layout survives.
 * The keyboard itself cannot be opened in headless Chromium — the resize
 * simulation (viewport height 844 → 500) is exactly the visualViewport
 * change a soft keyboard produces, and that is what useVisualViewport
 * tracks; real-device keyboard behaviour remains a manual check.
 */

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

let conversationId = '';
let customerName = '';

function uploadRoot(): string {
  return process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.resolve(process.cwd(), 'storage', 'uploads');
}

test.beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  customerName = `Chat E2E Customer ${suffix}`;
  const stores = await seedStoresDb();
  const store = stores.find((s) => s.code === 'MAIN') ?? stores[0]!;
  const pageId = `page-e2echat-${suffix}`;
  const psid = `psid-e2echat-${suffix}`;
  const accountId = `acc-e2echat-${suffix}`;
  const identityId = `idn-e2echat-${suffix}`;
  conversationId = `cnv-e2echat-${suffix}`;
  const imageMessageId = `msg-e2echat-img-${suffix}`;

  await execSetup(
    `INSERT INTO "CommunicationAccount" (id, "storeId", platform, "externalAccountId", "displayName", "facebookPageId", "encryptedAccessToken", "tokenStatus", "connectionStatus", "webhookStatus", "updatedAt")
     VALUES ($1, $2, 'MESSENGER', $3, 'E2E Chat Page', $3, 'dummy-encrypted-token', 'valid', 'CONNECTED', 'ok', now())`,
    [accountId, store.id, pageId],
  );
  await execSetup(
    `INSERT INTO "CommunicationIdentity" (id, "accountId", "externalUserId", "displayName", username, "updatedAt")
     VALUES ($1, $2, $3, $4, $5, now())`,
    [identityId, accountId, psid, customerName, `chat.e2e.${suffix}`],
  );
  await execSetup(
    `INSERT INTO "CommunicationConversation" (id, "accountId", "identityId", "lastMessageAt", "lastMessagePreview", "lastInboundAt", "updatedAt")
     VALUES ($1, $2, $3, now() - interval '1 minute', 'Great, thank you!', now() - interval '1 minute', now())`,
    [conversationId, accountId, identityId],
  );

  const insertMessage = async (id: string, columns: string, values: unknown[]) => {
    const extraCols = columns ? columns.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const extraPlaceholders = extraCols.map((_, index) => `$${11 + index}`).join(', ');
    await execSetup(
      `INSERT INTO "CommunicationMessage" (id, "conversationId", "externalMessageId", direction, status, "senderExternalId", "recipientExternalId", "messageType", text, "sentAt", "updatedAt" ${columns})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10${extraCols.length ? `, ${extraPlaceholders}` : ''})`,
      [id, conversationId, ...values],
    );
  };
  await insertMessage(`msg-e2echat-1-${suffix}`, '', [
    `m-e2echat-1-${suffix}`, 'INBOUND', 'RECEIVED', psid, pageId, 'text', 'Hello, is my order ready?', new Date(Date.now() - 5 * 60_000),
  ]);
  await insertMessage(imageMessageId, '', [
    `m-e2echat-2-${suffix}`, 'INBOUND', 'RECEIVED', psid, pageId, 'image', 'This is the product photo', new Date(Date.now() - 4 * 60_000),
  ]);
  await insertMessage(`msg-e2echat-3-${suffix}`, ', "sentByName"', [
    `m-e2echat-3-${suffix}`, 'OUTBOUND', 'SENT', pageId, psid, 'text', 'Yes, your order is ready for pickup.', new Date(Date.now() - 3 * 60_000), 'Nadia',
  ]);
  await insertMessage(`msg-e2echat-4-${suffix}`, ', "sentByName", "failureCode", "failureMessage", "requestId"', [
    `pending:e2echat-fail-${suffix}`, 'OUTBOUND', 'FAILED', pageId, psid, 'text', 'This one failed to send', new Date(Date.now() - 2 * 60_000), 'Nadia', '100', 'The platform refused the message: (#100) Invalid parameter', `e2echat-fail-${suffix}`,
  ]);
  await insertMessage(`msg-e2echat-5-${suffix}`, '', [
    `m-e2echat-5-${suffix}`, 'INBOUND', 'RECEIVED', psid, pageId, 'text', 'Great, thank you!', new Date(Date.now() - 60_000),
  ]);

  // Filler conversations so the mobile list actually overflows its container
  // (list-scroll behaviour needs a scrollable rows region).
  for (let i = 0; i < 15; i += 1) {
    const fillerIdentityId = `idn-e2echat-list-${i}-${suffix}`;
    const fillerConversationId = `cnv-e2echat-list-${i}-${suffix}`;
    await execSetup(
      `INSERT INTO "CommunicationIdentity" (id, "accountId", "externalUserId", "displayName", username, "updatedAt")
       VALUES ($1, $2, $3, $4, $5, now())`,
      [fillerIdentityId, accountId, `psid-e2echat-list-${i}-${suffix}`, `List Filler ${i} ${suffix}`, `list.filler.${i}.${suffix}`],
    );
    await execSetup(
      `INSERT INTO "CommunicationConversation" (id, "accountId", "identityId", "lastMessageAt", "lastMessagePreview", "lastInboundAt", "updatedAt")
       VALUES ($1, $2, $3, now() - interval '${10 + i} minutes', 'Filler preview ${i}', now() - interval '${10 + i} minutes', now())`,
      [fillerConversationId, accountId, fillerIdentityId],
    );
  }

  // Durable stored media for the inbound image (same layout the app writes).
  const dir = path.join(uploadRoot(), 'communications', 'messages', imageMessageId);
  await fs.mkdir(dir, { recursive: true });
  const fileName = `${randomUUID()}.png`;
  await fs.writeFile(path.join(dir, fileName), PNG_1X1);
  await execSetup(
    `INSERT INTO "CommunicationAttachment" (id, "messageId", type, "mimeType", filename, "sizeBytes", "storageKey", "createdAt")
     VALUES ($1, $2, 'image', 'image/png', 'product.png', $3, $4, now())`,
    [`att-e2echat-${suffix}`, imageMessageId, PNG_1X1.length, `communications/messages/${imageMessageId}/${fileName}`],
  );
});

test.afterAll(async () => {
  await closeDb();
});

async function openConversation(page: import('@playwright/test').Page) {
  await page.goto('/communications');
  // Prefer the mobile tree when present: during hydration the desktop tree
  // renders first and unmounts on the isMobile flip, so a global first-match
  // click can hit the transient desktop row and race the flip. Desktop
  // projects have no [data-inbox-mobile] and fall through to the global row.
  const mobileRow = page.locator('[data-inbox-mobile]').getByText(customerName).first();
  await mobileRow.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
  if (await mobileRow.isVisible().catch(() => false)) {
    await mobileRow.click();
  } else {
    await page.getByText(customerName).first().click();
  }
}

test('inbound image renders via the protected endpoint; failed message shows retry @chat', async ({ page }) => {
  await signIn(page, await seededIdentity('admin'));
  await openConversation(page);
  const img = page.locator('[data-chat-message] img').first();
  await expect(img).toBeVisible();
  const natural = await img.evaluate((el) => (el as HTMLImageElement).naturalWidth);
  expect(natural).toBeGreaterThan(0);
  const src = await img.getAttribute('src');
  expect(src).toMatch(/^\/api\/communications\/attachments\//);
  await expect(page.locator('[data-chat-retry]')).toBeVisible();
});

test('mobile: opening a conversation is a genuine full-screen surface @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signIn(page, await seededIdentity('admin'));
  await openConversation(page);

  const shell = page.locator('[data-mobile-chat-shell]');
  await expect(shell).toBeVisible();
  const box = await shell.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.abs(box!.x)).toBeLessThan(2);
  expect(Math.abs(box!.y)).toBeLessThan(2);
  expect(Math.abs(box!.width - 390)).toBeLessThan(3);
  expect(Math.abs(box!.height - 844)).toBeLessThan(3);

  // Dashboard chrome (Topbar / bottom nav) is not hittable anywhere.
  const coverage = await page.evaluate(() => {
    const probe = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return el?.closest('[data-mobile-chat-shell]') ? 'shell' : 'outside';
    };
    return { top: probe(195, 30), bottom: probe(195, 830), overflow: document.body.style.overflow };
  });
  expect(coverage.top).toBe('shell');
  expect(coverage.bottom).toBe('shell');
  expect(coverage.overflow).toBe('hidden');

  // Exactly one header, carrying identity + platform + account.
  await expect(page.locator('[data-chat-header]')).toHaveCount(1);
  const headerText = await page.locator('[data-chat-header]').innerText();
  expect(headerText).toContain(customerName);
  expect(headerText).toContain('Messenger');

  // Opens pinned to the latest message.
  const atBottom = await page.evaluate(() => {
    const el = document.querySelector('[data-chat-message-list]');
    return el ? Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) < 4 : false;
  });
  expect(atBottom).toBe(true);
});

test('mobile: keyboard-style viewport shrink keeps composer at the visible bottom @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signIn(page, await seededIdentity('admin'));
  await openConversation(page);
  await page.locator('[data-mobile-chat-shell]').waitFor();

  await page.setViewportSize({ width: 390, height: 500 });
  await page.waitForTimeout(500);
  const during = await page.evaluate(() => {
    const shell = document.querySelector('[data-mobile-chat-shell]')?.getBoundingClientRect();
    const composer = document.querySelector('[data-chat-composer]')?.getBoundingClientRect();
    const header = document.querySelector('[data-chat-header]')?.getBoundingClientRect();
    return { vv: window.visualViewport?.height ?? 0, shell: shell?.height ?? 0, composerBottom: composer?.bottom ?? 0, headerTop: header?.top ?? -1 };
  });
  expect(Math.abs(during.vv - 500)).toBeLessThan(40);
  expect(Math.abs(during.shell - during.vv)).toBeLessThan(40);
  expect(Math.abs(during.composerBottom - during.vv)).toBeLessThan(60);
  expect(during.headerTop).toBeLessThan(4);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  const restored = await page.evaluate(() => {
    const shell = document.querySelector('[data-mobile-chat-shell]')?.getBoundingClientRect();
    const composer = document.querySelector('[data-chat-composer]')?.getBoundingClientRect();
    return { shell: shell?.height ?? 0, composerBottom: composer?.bottom ?? 0 };
  });
  expect(Math.abs(restored.shell - 844)).toBeLessThan(40);
  expect(Math.abs(restored.composerBottom - 844)).toBeLessThan(60);
});

test('mobile: back button and browser back return to the preserved list @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signIn(page, await seededIdentity('admin'));
  await openConversation(page);
  await page.locator('[data-mobile-chat-shell]').waitFor();

  await page.locator('[data-chat-back]').click();
  await expect(page.locator('[data-mobile-chat-shell]')).toHaveCount(0);
  await expect(page.getByText(customerName).first()).toBeVisible();
  const overflow = await page.evaluate(() => document.body.style.overflow);
  expect(overflow).not.toBe('hidden');

  // Reopen (pushState entry) then use the browser Back button.
  await page.getByText(customerName).first().click();
  await page.locator('[data-mobile-chat-shell]').waitFor();
  await page.goBack();
  await expect(page.locator('[data-mobile-chat-shell]')).toHaveCount(0, { timeout: 10000 });
});

test('mobile: contextual chat route is full-screen with one header @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signIn(page, await seededIdentity('admin'));
  await page.goto(`/communications/c/${conversationId}?from=/overview`);
  await expect(page.locator('[data-mobile-chat-shell]')).toBeVisible();
  await expect(page.locator('[data-chat-header]')).toHaveCount(1);
});

test('picking files stages them server-side and previews before send @chat', async ({ page }) => {
  await signIn(page, await seededIdentity('admin'));
  await openConversation(page);
  await page.locator('textarea[aria-label="Message"]').waitFor();
  await page.locator('input[type="file"][aria-label="Choose files to attach"]').setInputFiles({
    name: 'verify.png',
    mimeType: 'image/png',
    buffer: PNG_1X1,
  });
  await expect(page.getByText('verify.png')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Remove verify.png' }).click();
  await expect(page.getByText('verify.png')).toHaveCount(0);
});

test('mobile: list fills the viewport, only rows scroll, scroll restores after chat @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signIn(page, await seededIdentity('admin'));
  await page.goto('/communications');

  const scroller = page.locator('[data-inbox-mobile] [data-conversation-list-scroll]');
  await expect(scroller).toBeVisible();

  // The heading is just the title — no long description above the list.
  await expect(page.getByRole('heading', { name: 'Conversations' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('across your permitted stores');

  // The page itself does not scroll: rows area takes the remaining viewport.
  const pageFit = await page.evaluate(() => ({
    docH: document.documentElement.scrollHeight,
    innerH: window.innerHeight,
    y: window.scrollY,
  }));
  expect(pageFit.docH).toBeLessThanOrEqual(pageFit.innerH + 2);
  expect(pageFit.y).toBe(0);

  // Scrolling the rows moves only the rows — the page stays put.
  await scroller.evaluate((el) => {
    el.scrollTop = 300;
  });
  await page.waitForTimeout(300);
  const afterScroll = await page.evaluate(() => ({
    y: window.scrollY,
    top: document.querySelector('[data-inbox-mobile] [data-conversation-list-scroll]')?.scrollTop ?? -1,
  }));
  expect(afterScroll.y).toBe(0);
  expect(afterScroll.top).toBeGreaterThan(50);

  // Open a visible conversation without letting the browser scroll the list,
  // then come back: the row scroll position is restored.
  await page.evaluate(() => {
    const box = document.querySelector('[data-inbox-mobile] [data-conversation-list-scroll]')?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-inbox-mobile] [data-inbox-conversation]')];
    const visible = rows.find((row) => {
      const r = row.getBoundingClientRect();
      return box ? r.top >= box.top && r.bottom <= box.bottom : false;
    });
    (visible as HTMLElement | undefined)?.click();
  });
  await page.locator('[data-mobile-chat-shell]').waitFor({ timeout: 15000 });
  await page.locator('[data-chat-back]').click();
  await expect(page.locator('[data-mobile-chat-shell]')).toHaveCount(0);
  await page.waitForTimeout(300);
  const restored = await page.evaluate(() => document.querySelector('[data-inbox-mobile] [data-conversation-list-scroll]')?.scrollTop ?? -1);
  expect(Math.abs(restored - afterScroll.top)).toBeLessThan(60);
});

test('mobile: reply preview sits above the composer across a keyboard-style shrink @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile project only');
  await signIn(page, await seededIdentity('admin'));
  await openConversation(page);
  await page.locator('[data-mobile-chat-shell]').waitFor();

  // Header identity: platform icon + neutral avatar placeholder (no initials).
  await expect(page.locator('[data-chat-header] [data-platform-icon="MESSENGER"]')).toBeVisible();
  await expect(page.locator('[data-chat-header] [data-chat-avatar-placeholder]')).toBeVisible();
  // No 24-hour warning anywhere in the composer.
  expect(await page.locator('[data-chat-composer]').innerText()).not.toMatch(/24-hour|24 hour/i);

  // Arm a reply to the latest (inbound) message.
  await page.locator('[data-chat-reply-button]').last().click();
  const preview = page.locator('[data-chat-reply-preview]');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Great, thank you!');

  // Simulate the keyboard opening: the preview must stay above the composer,
  // the composer at the visible bottom, and the header on screen.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.waitForTimeout(600);
  const geo = await page.evaluate(() => {
    const p = document.querySelector('[data-chat-reply-preview]')?.getBoundingClientRect();
    const c = document.querySelector('[data-chat-composer]')?.getBoundingClientRect();
    const h = document.querySelector('[data-chat-header]')?.getBoundingClientRect();
    return { pBottom: p?.bottom ?? -1, cBottom: c?.bottom ?? -1, hTop: h?.top ?? -1, vv: window.visualViewport?.height ?? 0 };
  });
  expect(geo.pBottom).toBeLessThanOrEqual(geo.cBottom + 2);
  expect(Math.abs(geo.cBottom - geo.vv)).toBeLessThan(60);
  expect(geo.hTop).toBeLessThan(4);

  // Cancel clears the preview; closing the chat restores body scroll.
  await page.locator('[data-chat-reply-cancel]').click();
  await expect(page.locator('[data-chat-reply-preview]')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-chat-back]').click();
  await expect(page.locator('[data-mobile-chat-shell]')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.body.style.overflow);
  expect(overflow).not.toBe('hidden');
});

test('desktop: three-panel layout without the mobile shell @chat', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop project only');
  await signIn(page, await seededIdentity('admin'));
  await page.goto('/communications');
  await expect(page.locator('[data-inbox-desktop]').first()).toBeVisible();
  await expect(page.locator('[data-mobile-chat-shell]')).toHaveCount(0);
  await page.getByText(customerName).first().click();
  await expect(page.locator('[data-chat-panel]')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-chat-header]')).toHaveCount(1);
  await expect(page.locator('[data-conversation-context]').first()).toBeVisible();
});
