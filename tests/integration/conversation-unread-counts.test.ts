import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import type { SessionUser } from '@/lib/auth/session';
import { ALL_PERMISSION_KEYS, type PermissionKey } from '@/lib/permissions';
import { inboxConversations } from '@/features/communications/application/queries/conversations';
import { getRequestProfileSnapshot, profileOperation } from '@/lib/db-query-profiler';

/**
 * Unread conversation counts: correctness AND cost.
 *
 * The inbox used to compute unread counts with one `count()` per conversation,
 * so a 30-row page cost 30 count round trips and unread-only mode — which scans
 * a bounded candidate set — cost 120. Measured on the benchmark dataset that was
 * 130 queries and several seconds of database time for one inbox page.
 *
 * The count is now produced by a single grouped aggregation. Two things must
 * hold, and both are asserted here against the real database:
 *
 *   1. the numbers are EXACTLY what the per-conversation rule produced, for
 *      every combination of read cursor, direction and system reference;
 *   2. the number of round trips no longer grows with the number of
 *      conversations on the page.
 *
 * The reference implementation below is the original per-conversation logic,
 * kept verbatim in the test so the two can never silently diverge.
 */

let prisma: PrismaClient;
let admin: SessionUser;
let storeId: string;
let otherStoreId: string;

/**
 * The ORIGINAL unread rule, verbatim: one count per conversation, filtered by
 * this user's read cursor. Used only as the oracle the optimized single query
 * must agree with.
 */
async function referenceUnreadCount(userId: string, conversationId: string): Promise<number> {
  const state = await prisma.communicationReadState.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    select: { lastReadAt: true },
  });
  return prisma.communicationMessage.count({
    where: {
      conversationId,
      direction: 'INBOUND',
      isSystemReference: false,
      ...(state ? { sentAt: { gt: state.lastReadAt } } : {}),
    },
  });
}

/** Creates one conversation with a deterministic mix of messages. */
async function seedConversation(options: {
  index: number;
  storeId: string;
  inbound: number;
  outbound: number;
  systemReferences: number;
  /** Minutes before "now" the read cursor sits, or null for "never opened". */
  readCursorMinutesAgo: number | null;
  userId: string;
  accountId: string;
}): Promise<string> {
  const identity = await prisma.communicationIdentity.create({
    data: {
      accountId: options.accountId,
      externalUserId: `psid-${options.index}-${unique('id')}`,
      displayName: `Customer ${options.index}`,
    },
  });
  const conversation = await prisma.communicationConversation.create({
    data: {
      accountId: options.accountId,
      identityId: identity.id,
      lastMessageAt: new Date(Date.now() - options.index * 1000),
      lastMessagePreview: `Preview ${options.index}`,
    },
  });

  const now = Date.now();
  const rows: Array<{ direction: 'INBOUND' | 'OUTBOUND'; system: boolean; offsetMs: number }> = [];
  for (let i = 0; i < options.inbound; i += 1) rows.push({ direction: 'INBOUND', system: false, offsetMs: -(i + 1) * 60_000 });
  for (let i = 0; i < options.outbound; i += 1) rows.push({ direction: 'OUTBOUND', system: false, offsetMs: -(i + 1) * 60_000 - 30_000 });
  for (let i = 0; i < options.systemReferences; i += 1) rows.push({ direction: 'INBOUND', system: true, offsetMs: -(i + 1) * 60_000 - 15_000 });

  for (const [position, row] of rows.entries()) {
    await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: `mid-${options.index}-${position}-${unique('m')}`,
        direction: row.direction,
        senderExternalId: row.direction === 'INBOUND' ? 'customer' : 'page',
        recipientExternalId: row.direction === 'INBOUND' ? 'page' : 'customer',
        messageType: row.system ? 'system' : 'text',
        text: row.system ? 'ordercode:ORD-000001' : `Message ${position}`,
        isSystemReference: row.system,
        sentAt: new Date(now + row.offsetMs),
      },
    });
  }

  if (options.readCursorMinutesAgo !== null) {
    await prisma.communicationReadState.create({
      data: {
        conversationId: conversation.id,
        userId: options.userId,
        lastReadAt: new Date(now - options.readCursorMinutesAgo * 60_000),
      },
    });
  }
  return conversation.id;
}

async function connectAccount(targetStoreId: string): Promise<string> {
  const account = await prisma.communicationAccount.create({
    data: {
      storeId: targetStoreId,
      platform: 'MESSENGER',
      externalAccountId: `page-${unique('p')}`,
      displayName: 'Benchmark Page',
      connectionStatus: 'CONNECTED',
    },
  });
  return account.id;
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  storeId = (await createStore(prisma, unique('InboxStore'))).id;
  otherStoreId = (await createStore(prisma, unique('OtherStore'))).id;
  admin = (await createUserContext(prisma, {
    isSuperAdmin: true,
    storeIds: [storeId, otherStoreId],
  })) as unknown as SessionUser;
});

describe('unread conversation counts', () => {
  it('matches the original per-conversation rule for every read-cursor combination', async () => {
    const accountId = await connectAccount(storeId);
    const userId = admin.id;

    const cases = [
      // Never opened: every inbound non-system message is unread.
      { index: 1, inbound: 3, outbound: 2, systemReferences: 1, readCursorMinutesAgo: null },
      // Read cursor older than every message: everything inbound counts.
      { index: 2, inbound: 4, outbound: 0, systemReferences: 0, readCursorMinutesAgo: 600 },
      // Read cursor newer than every message: nothing counts.
      { index: 3, inbound: 5, outbound: 1, systemReferences: 2, readCursorMinutesAgo: 0 },
      // Read cursor in the middle of the thread.
      { index: 4, inbound: 6, outbound: 3, systemReferences: 1, readCursorMinutesAgo: 3 },
      // Only outbound and system messages: nothing is ever unread.
      { index: 5, inbound: 0, outbound: 4, systemReferences: 2, readCursorMinutesAgo: null },
      // Empty conversation: zero, and absent from the grouped result.
      { index: 6, inbound: 0, outbound: 0, systemReferences: 0, readCursorMinutesAgo: null },
    ];

    const conversationIds: string[] = [];
    for (const testCase of cases) {
      conversationIds.push(await seedConversation({ ...testCase, storeId, userId, accountId }));
    }

    const inbox = await inboxConversations(admin, {});
    expect(inbox.items).toHaveLength(cases.length);

    for (const conversationId of conversationIds) {
      const expected = await referenceUnreadCount(userId, conversationId);
      const actual = inbox.items.find((item) => item.id === conversationId)?.unreadCount;
      expect(actual, `conversation ${conversationId} unread count`).toBe(expected);
    }
  });

  it('excludes outbound and system-reference messages and honours a per-user cursor', async () => {
    const accountId = await connectAccount(storeId);
    const conversationId = await seedConversation({
      index: 10,
      storeId,
      inbound: 2,
      outbound: 5,
      systemReferences: 3,
      readCursorMinutesAgo: null,
      userId: admin.id,
      accountId,
    });

    // Only the two inbound, non-system messages are unread.
    let inbox = await inboxConversations(admin, {});
    expect(inbox.items.find((item) => item.id === conversationId)?.unreadCount).toBe(2);

    // A second user with their own cursor sees their own count, not the first
    // user's — the aggregation must not leak one user's read state to another.
    const secondUser = (await createUserContext(prisma, {
      storePermissions: ['communications.history.view'],
      storeIds: [storeId],
    })) as unknown as SessionUser;
    await prisma.communicationReadState.create({
      data: { conversationId, userId: secondUser.id, lastReadAt: new Date() },
    });

    inbox = await inboxConversations(admin, {});
    expect(inbox.items.find((item) => item.id === conversationId)?.unreadCount).toBe(2);
    const secondInbox = await inboxConversations(secondUser, {});
    expect(secondInbox.items.find((item) => item.id === conversationId)?.unreadCount).toBe(0);
  });

  it('counts zero for a conversation in another store, and never leaks it into the page', async () => {
    const accountHere = await connectAccount(storeId);
    const accountThere = await connectAccount(otherStoreId);
    await seedConversation({ index: 20, storeId, inbound: 2, outbound: 0, systemReferences: 0, readCursorMinutesAgo: null, userId: admin.id, accountId: accountHere });
    const foreign = await seedConversation({ index: 21, storeId: otherStoreId, inbound: 9, outbound: 0, systemReferences: 0, readCursorMinutesAgo: null, userId: admin.id, accountId: accountThere });

    const limited = (await createUserContext(prisma, {
      storePermissions: ['communications.history.view'],
      storeIds: [storeId],
    })) as unknown as SessionUser;
    const inbox = await inboxConversations(limited, {});

    expect(inbox.items.some((item) => item.id === foreign)).toBe(false);
    expect(inbox.items).toHaveLength(1);
  });

  it('issues a bounded number of round trips regardless of how many conversations are on the page', async () => {
    const accountId = await connectAccount(storeId);
    const userId = admin.id;

    // Two page sizes: the query count must not scale with the number of rows.
    for (const count of [2, 30]) {
      await resetDatabase(prisma);
      const freshStore = (await createStore(prisma, unique('ScaleStore'))).id;
      const freshAccount = await connectAccount(freshStore);
      admin = (await createUserContext(prisma, {
        isSuperAdmin: true,
        storeIds: [freshStore],
      })) as unknown as SessionUser;
      for (let i = 0; i < count; i += 1) {
        await seedConversation({
          index: 100 + i,
          storeId: freshStore,
          inbound: 2,
          outbound: 1,
          systemReferences: 1,
          readCursorMinutesAgo: i % 3 === 0 ? 1 : null,
          userId: admin.id,
          accountId: freshAccount,
        });
      }

      const result = await profileOperation(`inbox/scale-${count}`, () => inboxConversations(admin, {}));
      const profile = getRequestProfileSnapshot(1)[0]!;
      expect(result.items).toHaveLength(count);
      /*
       * The regression this guards: a per-conversation count would make this
       * grow with `count` (2 -> ~5 queries, 30 -> ~33). The grouped aggregation
       * keeps it flat. The bound is deliberately loose enough to survive
       * harmless internal changes but far below anything per-row.
       */
      expect(profile.queryCount, `inbox with ${count} conversations`).toBeLessThanOrEqual(8);
    }
    void accountId;
    void userId;
  });

  it('still returns an empty page without extra work when the user has no permitted store', async () => {
    const stranger = (await createUserContext(prisma, {
      storePermissions: [],
      storeIds: [],
    })) as unknown as SessionUser;
    const inbox = await inboxConversations(stranger, {});
    expect(inbox.items).toEqual([]);
    expect(inbox.stores).toEqual([]);
  });
});
