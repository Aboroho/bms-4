import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct, updateProductContent } from '@/features/catalogue/server';
import {
  applyApprovalRequest,
  applyApprovedItem,
  approveApprovalItem,
  approveApprovalItems,
  approveApprovalRequest,
  cancelApprovalRequest,
  completeItemExecution,
  createApprovalRequest,
  decideSelectionsAcrossRequests,
  getApprovalRequest,
  recoverStaleExecutions,
  rejectApprovalItem,
  rejectApprovalItems,
  rejectApprovalRequest,
} from '@/features/approvals/server';
import { ApprovalExpiredError } from '@/features/approvals/domain/errors';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type { CreateProductInput } from '@/features/catalogue/shared';

/**
 * Approval engine, end to end against the real handlers and the real
 * catalogue commands (nothing in the engine is mocked):
 *
 * agent proposal -> pending request -> human decision -> execution through
 * the normal BMS command -> audit events. Pins the invariants the feature
 * promises: no mutation before approval, immutable hash-bound proposals,
 * four-eyes, expiry, version conflicts never overwriting newer data,
 * permission re-checks at execution, idempotent replay, and partial
 * batch decisions.
 */

vi.mock('next/cache', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/cache')>();
  return { ...original, revalidatePath: () => undefined, revalidateTag: () => undefined };
});

let prisma: PrismaClient;
let admin: SessionUser;
let requester: SessionUser;
let approver: SessionUser;
let approverNoContent: SessionUser;
let outsider: SessionUser;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  requester = await createUserContext(prisma, {
    globalPermissions: ['products.view', 'products.content.edit', 'products.media.manage', 'approvals.view'],
  });
  approver = await createUserContext(prisma, {
    globalPermissions: ['products.view', 'products.content.edit', 'products.media.manage', 'approvals.view', 'approvals.approve'],
  });
  approverNoContent = await createUserContext(prisma, {
    globalPermissions: ['products.view', 'approvals.view', 'approvals.approve'],
  });
  outsider = await createUserContext(prisma, { globalPermissions: ['products.view'] });
});

function productInput(categoryId: string, overrides: Partial<CreateProductInput> = {}): CreateProductInput {
  return {
    title: unique('Product'),
    baseSku: unique('SKU').toUpperCase(),
    productType: 'REGULAR',
    brandId: null,
    description: 'Original description',
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
    categoryId,
    ...overrides,
  } as CreateProductInput;
}

async function createTestProduct(overrides: Partial<CreateProductInput> = {}) {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, productInput(category.id, overrides));
  return id;
}

function proposeContent(productId: string, title: string, extra: Record<string, unknown> = {}) {
  return createApprovalRequest(requester, {
    actionType: 'product.update_content',
    source: 'AGENT',
    items: [{ productId, title, ...extra }],
  });
}

async function productTitle(productId: string) {
  const row = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true, version: true } });
  return row;
}

async function eventTypes(reference: string) {
  const request = await prisma.approvalRequest.findFirstOrThrow({ where: { reference }, select: { id: true } });
  const events = await prisma.approvalEvent.findMany({ where: { requestId: request.id }, orderBy: { createdAt: 'asc' } });
  return events.map((e) => e.type);
}

describe('proposal creation', () => {
  it('creates a pending, hash-bound proposal without mutating the product', async () => {
    const productId = await createTestProduct({ title: 'Before Title' });
    const before = await productTitle(productId);

    const view = await proposeContent(productId, 'After Title');

    expect(view.reference).toMatch(/^APR-/);
    expect(view.status).toBe('PENDING');
    expect(view.items).toHaveLength(1);
    expect(view.items[0]?.status).toBe('PENDING');
    const preview = view.items[0]?.preview as {
      changes?: Array<{ field: string; label: string; kind: string; from: unknown; to: unknown }>;
    };
    expect(preview.changes).toEqual([
      { field: 'title', label: 'Title', kind: 'changed', from: 'Before Title', to: 'After Title' },
    ]);

    const after = await productTitle(productId);
    expect(after.title).toBe('Before Title');
    expect(after.version).toBe(before.version);

    const stored = await prisma.approvalItem.findFirstOrThrow({ where: { targetEntityId: productId } });
    expect(stored.proposalHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.expectedFingerprint).toBeTruthy();
    expect(await eventTypes(view.reference)).toContain('REQUEST_CREATED');
  });

  it('rejects unknown action types, unauthorized fields, and empty proposals', async () => {
    const productId = await createTestProduct();

    await expect(
      createApprovalRequest(requester, {
        actionType: 'product.delete_everything',
        source: 'AGENT',
        items: [{ productId }],
      }),
    ).rejects.toThrow(/no approval handler is registered/i);

    await expect(proposeContent(productId, 'New Title', { sellingPrice: '1.00' })).rejects.toThrow(ValidationError);
    await expect(proposeContent(productId, 'New Title', { baseSku: 'HACKED' })).rejects.toThrow(ValidationError);
    await expect(
      createApprovalRequest(requester, {
        actionType: 'product.update_content',
        source: 'AGENT',
        items: [{ productId }],
      }),
    ).rejects.toThrow(/does not change any field/i);

    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('refuses proposals from actors without the handler permission', async () => {
    const productId = await createTestProduct();
    await expect(
      createApprovalRequest(outsider, {
        actionType: 'product.update_content',
        source: 'AGENT',
        items: [{ productId, title: 'Nope Title' }],
      }),
    ).rejects.toThrow(ForbiddenError);
  });

  it('replays idempotency keys for the same actor and refuses cross-actor reuse', async () => {
    const productId = await createTestProduct();
    const input = {
      actionType: 'product.update_content',
      source: 'AGENT' as const,
      items: [{ productId, title: 'Idempotent Title' }],
      idempotencyKey: unique('idem'),
    };

    const first = await createApprovalRequest(requester, input);
    const replay = await createApprovalRequest(requester, input);
    expect(replay.reference).toBe(first.reference);
    expect(await prisma.approvalRequest.count()).toBe(1);

    await expect(
      createApprovalRequest(approver, { ...input, items: [{ productId, title: 'Other Title' }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('decisions and execution', () => {
  it('approves and applies through the catalogue command, then replays safely', async () => {
    const productId = await createTestProduct({ title: 'Old Title' });
    const view = await proposeContent(productId, 'New Title');

    await approveApprovalRequest(approver, { reference: view.reference });
    expect((await productTitle(productId)).title).toBe('Old Title');

    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.requestStatus).toBe('APPLIED');
    expect(applied.outcomes[0]?.status).toBe('APPLIED');

    const after = await productTitle(productId);
    expect(after.title).toBe('New Title');

    const types = await eventTypes(view.reference);
    expect(types).toContain('ITEM_APPROVED');
    expect(types).toContain('APPLICATION_SUCCEEDED');

    const replayed = await applyApprovalRequest(approver, { reference: view.reference });
    expect(replayed.outcomes[0]?.status).toBe('APPLIED');
    expect((await productTitle(productId)).version).toBe(after.version);
  });

  it('enforces four-eyes on both decide and apply', async () => {
    const productId = await createTestProduct();
    const view = await createApprovalRequest(approver, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: [{ productId, title: 'Self Approved' }],
    });

    await expect(approveApprovalRequest(approver, { reference: view.reference })).rejects.toThrow(ForbiddenError);
    await expect(applyApprovalRequest(approver, { reference: view.reference })).rejects.toThrow(ForbiddenError);
    expect((await productTitle(productId)).title).not.toBe('Self Approved');
  });

  it('never overwrites newer data when the product changed after proposal', async () => {
    const productId = await createTestProduct({ title: 'Version One' });
    const view = await proposeContent(productId, 'Stale Proposal');

    await updateProductContent(admin, { productId, title: 'Version Two' });
    await approveApprovalRequest(approver, { reference: view.reference });
    const applied = await applyApprovalRequest(approver, { reference: view.reference });

    expect(applied.outcomes[0]?.status).toBe('CONFLICTED');
    expect(applied.outcomes[0]?.failureCode).toBeTruthy();
    expect((await productTitle(productId)).title).toBe('Version Two');
    expect(await eventTypes(view.reference)).toContain('VERSION_CONFLICT');
  });

  it('re-checks permissions at execution time', async () => {
    const productId = await createTestProduct({ title: 'Guarded Title' });
    const view = await proposeContent(productId, 'Should Not Apply');

    await approveApprovalRequest(approver, { reference: view.reference });
    await expect(applyApprovalRequest(approverNoContent, { reference: view.reference })).rejects.toThrow(ForbiddenError);

    expect((await productTitle(productId)).title).toBe('Guarded Title');
    expect(await eventTypes(view.reference)).toContain('PERMISSION_DENIED');
  });

  it('supports partial batch decisions', async () => {
    const category = await createCategory(prisma);
    const first = await createProduct(admin, productInput(category.id, { title: unique('First') }));
    const second = await createProduct(admin, productInput(category.id, { title: unique('Second') }));

    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: [
        { productId: first.id, title: 'First Updated' },
        { productId: second.id, title: 'Second Updated' },
      ],
    });
    expect(view.items).toHaveLength(2);

    const [itemA, itemB] = view.items;
    await approveApprovalItem(approver, { reference: view.reference, itemId: itemA!.id });
    const partial = await getApprovalRequest(approver, view.reference);
    expect(partial.status).toBe('PARTIALLY_APPROVED');

    await rejectApprovalItem(approver, { reference: view.reference, itemId: itemB!.id, reason: 'Not this one' });

    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes).toHaveLength(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: first.id }, select: { title: true } })).title).toBe('First Updated');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: second.id }, select: { title: true } })).title).not.toBe('Second Updated');
  });

  it('rejects a whole request including approved-but-unapplied items', async () => {
    const productId = await createTestProduct({ title: 'Reject Me' });
    const view = await proposeContent(productId, 'Rejected Title');
    await approveApprovalRequest(approver, { reference: view.reference });

    const rejected = await rejectApprovalRequest(approver, { reference: view.reference, reason: 'Wrong copy' });
    expect(rejected.status).toBe('REJECTED');

    await expect(applyApprovalRequest(approver, { reference: view.reference })).rejects.toThrow();
    expect((await productTitle(productId)).title).toBe('Reject Me');
  });

  it('lets the requester cancel, and nobody else cancel at random', async () => {
    const productId = await createTestProduct();
    const view = await proposeContent(productId, 'Cancellable Title');

    await expect(cancelApprovalRequest(outsider, { reference: view.reference })).rejects.toThrow(ForbiddenError);
    const cancelled = await cancelApprovalRequest(requester, { reference: view.reference, reason: 'Changed my mind' });
    expect(cancelled.status).toBe('CANCELLED');
    expect(await eventTypes(view.reference)).toContain('REQUEST_CANCELLED');
  });

  it('expires stale proposals and refuses late decisions', async () => {
    const productId = await createTestProduct();
    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: [{ productId, title: 'Expiring Title' }],
      ttlMs: 5 * 60_000,
    });

    await prisma.approvalRequest.update({
      where: { reference: view.reference },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    await expect(approveApprovalRequest(approver, { reference: view.reference })).rejects.toThrow(ApprovalExpiredError);
    const fresh = await getApprovalRequest(approver, view.reference);
    expect(fresh.status).toBe('EXPIRED');
    expect((await productTitle(productId)).title).not.toBe('Expiring Title');
  });

  it('applies exactly once under concurrent execution attempts', async () => {
    const productId = await createTestProduct({ title: 'Race Title' });
    const view = await proposeContent(productId, 'Race Winner');
    await approveApprovalRequest(approver, { reference: view.reference });

    const attempt = () =>
      applyApprovalRequest(approver, { reference: view.reference }).then(
        (r) => ({ ok: true as const, r }),
        (e: unknown) => ({ ok: false as const, e }),
      );
    const results = await Promise.all([attempt(), attempt()]);
    expect(results.some((r) => r.ok)).toBe(true);

    const after = await productTitle(productId);
    expect(after.title).toBe('Race Winner');
    const appliedEvents = (await eventTypes(view.reference)).filter((t) => t === 'APPLICATION_SUCCEEDED');
    expect(appliedEvents).toHaveLength(1);
  });

  it('bulk-approves an explicit selection and leaves unselected items untouched', async () => {
    const category = await createCategory(prisma);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const created = await createProduct(admin, productInput(category.id, { title: unique('Bulk') }));
      ids.push(created.id);
    }
    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: ids.map((id, i) => ({ productId: id, title: `Bulk Updated ${i}` })),
    });
    const [a, b, c] = view.items;

    const report = await approveApprovalItems(approver, {
      reference: view.reference,
      itemIds: [a!.id, b!.id],
    });
    expect(report.decidedItemIds).toEqual([a!.id, b!.id]);
    expect(report.skipped).toEqual([]);

    const after = await getApprovalRequest(approver, view.reference);
    expect(after.status).toBe('PARTIALLY_APPROVED');
    expect(after.items.find((i) => i.id === a!.id)?.status).toBe('APPROVED');
    expect(after.items.find((i) => i.id === b!.id)?.status).toBe('APPROVED');
    expect(after.items.find((i) => i.id === c!.id)?.status).toBe('PENDING');

    // Re-selecting an already-decided item reports it skipped; the still
    // pending selected item is decided.
    const second = await approveApprovalItems(approver, {
      reference: view.reference,
      itemIds: [a!.id, c!.id],
    });
    expect(second.decidedItemIds).toEqual([c!.id]);
    expect(second.skipped).toEqual([{ itemId: a!.id, reason: expect.stringContaining('no longer pending') }]);

    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes.filter((o) => o.status === 'APPLIED')).toHaveLength(3);
  });

  it('bulk-rejects an explicit selection with a recorded reason', async () => {
    const category = await createCategory(prisma);
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const created = await createProduct(admin, productInput(category.id, { title: unique('BulkRej') }));
      ids.push(created.id);
    }
    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: ids.map((id, i) => ({ productId: id, title: `Bulk Reject ${i}` })),
    });
    const [a, b] = view.items;

    const report = await rejectApprovalItems(approver, {
      reference: view.reference,
      itemIds: [b!.id],
      reason: 'Second item has wrong copy',
    });
    expect(report.decidedItemIds).toEqual([b!.id]);

    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items.find((i) => i.id === a!.id)?.status).toBe('PENDING');
    expect(after.items.find((i) => i.id === b!.id)?.status).toBe('REJECTED');
    expect(await eventTypes(view.reference)).toContain('ITEM_REJECTED');
  });

  it('scopes visibility: requester and approvals.view holders only', async () => {
    const productId = await createTestProduct();
    const view = await proposeContent(productId, 'Visible Title');

    await expect(getApprovalRequest(outsider, view.reference)).rejects.toThrow(ForbiddenError);
    expect((await getApprovalRequest(requester, view.reference)).reference).toBe(view.reference);
    expect((await getApprovalRequest(approver, view.reference)).reference).toBe(view.reference);
  });
});

describe('complete approval previews', () => {
  it('stores complete long values (never truncated copies) with change kinds', async () => {
    const longDescription = 'D'.repeat(5000);
    const productId = await createTestProduct({ seoTitle: 'Existing SEO', description: 'short' });

    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: [
        {
          productId,
          description: longDescription,
          seoTitle: null, // cleared
          socialTitle: 'New social', // added (currently null)
          title: (await productTitle(productId)).title, // unchanged value
        },
      ],
    });

    const preview = view.items[0]?.preview as {
      changes: Array<{ field: string; kind: string; from: unknown; to: unknown }>;
    };
    const byField = new Map(preview.changes.map((c) => [c.field, c]));

    const description = byField.get('description');
    expect(description?.kind).toBe('changed');
    expect(description?.to).toBe(longDescription);
    expect(typeof description?.to).toBe('string');
    expect(description?.to).not.toMatchObject({ truncated: true });

    expect(byField.get('seoTitle')).toMatchObject({ kind: 'cleared', from: 'Existing SEO', to: null });
    expect(byField.get('socialTitle')).toMatchObject({ kind: 'added', from: null, to: 'New social' });
    expect(byField.get('title')?.kind).toBe('unchanged');

    // The immutable payload/snapshot agree with the preview exactly.
    const stored = await prisma.approvalItem.findFirstOrThrow({ where: { targetEntityId: productId } });
    const payload = stored.proposedPayload as { description?: string };
    expect(payload.description).toBe(longDescription);
  });

  it('identifies the product (id, SKU, version) in every preview', async () => {
    const productId = await createTestProduct({ title: 'Identity Check' });
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { baseSku: true, version: true },
    });
    const view = await proposeContent(productId, 'Identity Updated');
    const preview = view.items[0]?.preview as Record<string, unknown>;
    expect(preview).toMatchObject({
      productId,
      productTitle: 'Identity Check',
      baseSku: product.baseSku,
      productVersion: product.version,
    });
  });
});

describe('cross-request bulk decisions', () => {
  async function multiItemRequest(titles: string[]) {
    const category = await createCategory(prisma);
    const ids: string[] = [];
    for (const title of titles) {
      const created = await createProduct(admin, productInput(category.id, { title: unique(title) }));
      ids.push(created.id);
    }
    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: ids.map((id, i) => ({ productId: id, title: `Proposed ${titles[i]}` })),
    });
    return { view, ids };
  }

  it('decides explicit selections across requests and reports skips accurately', async () => {
    const first = await multiItemRequest(['Alpha', 'Beta']);
    const second = await multiItemRequest(['Gamma']);
    const [a1, a2] = first.view.items;
    const [b1] = second.view.items;

    // Approve a1 (first request) and b1 (second); a2 stays unselected.
    // Also select a bogus item id on the first request.
    const report = await decideSelectionsAcrossRequests(approver, {
      verdict: 'APPROVED',
      selections: [
        { reference: first.view.reference, itemIds: [a1!.id, 'no-such-item'] },
        { reference: second.view.reference, itemIds: [b1!.id] },
      ],
    });
    expect(report.decided).toEqual([
      { reference: first.view.reference, itemId: a1!.id },
      { reference: second.view.reference, itemId: b1!.id },
    ]);
    expect(report.skipped).toEqual([
      { reference: first.view.reference, itemId: 'no-such-item', reason: 'Not part of this request.' },
    ]);

    const afterFirst = await getApprovalRequest(approver, first.view.reference);
    expect(afterFirst.items.find((i) => i.id === a1!.id)?.status).toBe('APPROVED');
    expect(afterFirst.items.find((i) => i.id === a2!.id)?.status).toBe('PENDING');
    expect(afterFirst.status).toBe('PARTIALLY_APPROVED');

    // Re-deciding an already-decided item reports it skipped, exactly.
    const again = await decideSelectionsAcrossRequests(approver, {
      verdict: 'APPROVED',
      selections: [{ reference: first.view.reference, itemIds: [a1!.id, a2!.id] }],
    });
    expect(again.decided).toEqual([{ reference: first.view.reference, itemId: a2!.id }]);
    expect(again.skipped).toEqual([
      { reference: first.view.reference, itemId: a1!.id, reason: 'Item is APPROVED, no longer pending.' },
    ]);
  });

  it('skips expired requests and four-eyes-blocked requests item by item', async () => {
    const expired = await multiItemRequest(['ExpireMe']);
    await prisma.approvalRequest.update({
      where: { id: expired.view.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const own = await createApprovalRequest(approver, {
      actionType: 'product.update_content',
      source: 'APPLICATION',
      items: [{ productId: expired.ids[0], title: 'Own Proposal' }],
    });

    const report = await decideSelectionsAcrossRequests(approver, {
      verdict: 'REJECTED',
      reason: 'Not today',
      selections: [
        { reference: expired.view.reference, itemIds: expired.view.items.map((i) => i.id) },
        { reference: own.reference, itemIds: own.items.map((i) => i.id) },
      ],
    });
    expect(report.decided).toEqual([]);
    expect(report.skipped).toHaveLength(2);
    expect(report.skipped[0]?.reason).toMatch(/expired/i);
    expect(report.skipped[1]?.reason).toMatch(/four-eyes/i);
  });

  it('reports permission failures without deciding anything', async () => {
    const { view } = await multiItemRequest(['PermCheck']);
    const report = await decideSelectionsAcrossRequests(outsider, {
      verdict: 'APPROVED',
      selections: [{ reference: view.reference, itemIds: view.items.map((i) => i.id) }],
    });
    expect(report.decided).toEqual([]);
    expect(report.skipped[0]?.reason).toMatch(/approvals\.approve/);
    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items[0]?.status).toBe('PENDING');
  });

  it('cross-request rejection records reasons only on items it actually rejected', async () => {
    const { view } = await multiItemRequest(['RejectA', 'RejectB']);
    const [a, b] = view.items;
    const report = await decideSelectionsAcrossRequests(approver, {
      verdict: 'REJECTED',
      reason: 'Bad copy',
      selections: [{ reference: view.reference, itemIds: [b!.id] }],
    });
    expect(report.decided).toEqual([{ reference: view.reference, itemId: b!.id }]);
    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items.find((i) => i.id === a!.id)?.status).toBe('PENDING');
    const bRow = after.items.find((i) => i.id === b!.id);
    expect(bRow?.status).toBe('REJECTED');
    const types = await eventTypes(view.reference);
    expect(types.filter((t) => t === 'ITEM_REJECTED')).toHaveLength(1);
  });
});

describe('whole-request rejection audit accuracy', () => {
  it('records ITEM_REJECTED only for items it actually transitioned', async () => {
    const category = await createCategory(prisma);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const created = await createProduct(admin, productInput(category.id, { title: unique('AuditRej') }));
      ids.push(created.id);
    }
    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: ids.map((id, i) => ({ productId: id, title: `Audit Reject ${i}` })),
    });
    await approveApprovalItem(approver, { reference: view.reference, itemId: view.items[0]!.id });

    await rejectApprovalRequest(approver, { reference: view.reference, reason: 'Whole thing is off' });

    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items.every((i) => i.status === 'REJECTED')).toBe(true);
    const types = await eventTypes(view.reference);
    // 1 approve + 3 item rejections (incl. the previously approved item) + batches.
    expect(types.filter((t) => t === 'ITEM_APPROVED')).toHaveLength(1);
    expect(types.filter((t) => t === 'ITEM_REJECTED')).toHaveLength(3);
    expect(types.filter((t) => t === 'BATCH_REJECTED')).toHaveLength(1);

    // A second whole-request rejection fails loudly and writes NO new events.
    const before = types.length;
    await expect(rejectApprovalRequest(approver, { reference: view.reference })).rejects.toThrow();
    expect(await eventTypes(view.reference)).toHaveLength(before);
  });

  it('concurrent whole-request rejections produce exactly one set of events', async () => {
    const category = await createCategory(prisma);
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const created = await createProduct(admin, productInput(category.id, { title: unique('RaceRej') }));
      ids.push(created.id);
    }
    const view = await createApprovalRequest(requester, {
      actionType: 'product.update_content',
      source: 'AGENT',
      items: ids.map((id, i) => ({ productId: id, title: `Race Reject ${i}` })),
    });

    const settled = await Promise.allSettled([
      rejectApprovalRequest(approver, { reference: view.reference }),
      rejectApprovalRequest(approver, { reference: view.reference }),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);

    const types = await eventTypes(view.reference);
    expect(types.filter((t) => t === 'ITEM_REJECTED')).toHaveLength(2);
    expect(types.filter((t) => t === 'BATCH_REJECTED')).toHaveLength(1);
    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items.every((i) => i.status === 'REJECTED')).toBe(true);
    expect(after.status).toBe('REJECTED');
  });
});

describe('execution recovery', () => {
  async function approvedItem(title = 'Recovered Title') {
    const productId = await createTestProduct();
    const view = await proposeContent(productId, title);
    await approveApprovalRequest(approver, { reference: view.reference });
    return { productId, view, itemId: view.items[0]!.id };
  }

  async function setStuck(itemId: string, overrides: { attempts?: number; leaseInMs?: number; token?: string } = {}) {
    const leaseInMs = overrides.leaseInMs ?? -1000;
    await prisma.approvalItem.update({
      where: { id: itemId },
      data: {
        status: 'APPLYING',
        appliedById: approver.id,
        executionAttemptToken: overrides.token ?? 'stuck-token',
        executionAttempts: overrides.attempts ?? 1,
        executionStartedAt: new Date(Date.now() - 60_000),
        executionLeaseExpiresAt: new Date(Date.now() + leaseInMs),
      },
    });
  }

  it('reclaims an interrupted attempt with an expired lease and applies cleanly', async () => {
    const { productId, view, itemId } = await approvedItem();
    await setStuck(itemId);

    const report = await recoverStaleExecutions(approver, {});
    expect(report.reclaimedItemIds).toContain(itemId);
    expect(report.uncertainItemIds).not.toContain(itemId);

    const mid = await getApprovalRequest(approver, view.reference);
    const midItem = mid.items[0]!;
    expect(midItem.status).toBe('APPROVED');
    expect(midItem.executionAttempts).toBe(1);

    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');
    expect((await productTitle(productId)).title).toBe('Recovered Title');
    expect(await eventTypes(view.reference)).toContain('EXECUTION_RECLAIMED');
  });

  it('auto-reclaims an expired lease when execution is requested again', async () => {
    const { productId, view, itemId } = await approvedItem('Auto Recovered');
    await setStuck(itemId);

    const outcome = await applyApprovedItem(approver, { reference: view.reference, itemId });
    expect(outcome.status).toBe('APPLIED');
    expect((await productTitle(productId)).title).toBe('Auto Recovered');
  });

  it('leaves a live-lease attempt alone and refuses concurrent execution', async () => {
    const { view, itemId } = await approvedItem();
    await setStuck(itemId, { leaseInMs: 600_000 });

    const report = await recoverStaleExecutions(approver, {});
    expect(report.reclaimedItemIds).not.toContain(itemId);
    expect(report.uncertainItemIds).not.toContain(itemId);
    await expect(applyApprovedItem(approver, { reference: view.reference, itemId })).rejects.toMatchObject({
      code: 'APPROVAL_ALREADY_USED',
    });
  });

  it('fencing: a superseded worker cannot finalize over a newer attempt', async () => {
    const { productId, view, itemId } = await approvedItem('Fenced Title');
    await setStuck(itemId, { token: 'old-token' });

    await recoverStaleExecutions(approver, {});
    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');

    const eventsBefore = (await eventTypes(view.reference)).length;
    const stale = await completeItemExecution({
      itemId,
      executionToken: 'old-token',
      status: 'FAILED',
      failureCode: 'STALE',
      failureReason: 'old worker woke up',
      actor: approver,
    });
    expect(stale.status).toBe('APPLIED');
    expect(stale.failureCode).toBeNull();
    expect((await eventTypes(view.reference)).length).toBe(eventsBefore);
    expect((await productTitle(productId)).title).toBe('Fenced Title');
  });

  it('flags EXECUTION_UNCERTAIN when the product changed during the interruption', async () => {
    const { productId, view, itemId } = await approvedItem('Never Applied');
    await setStuck(itemId);
    // Someone edited the product while the worker was "crashed".
    await prisma.product.update({
      where: { id: productId },
      data: { title: 'Someone Else Edited', version: { increment: 1 } },
    });

    const report = await recoverStaleExecutions(approver, {});
    expect(report.uncertainItemIds).toContain(itemId);
    expect(report.reclaimedItemIds).not.toContain(itemId);

    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items[0]?.status).toBe('FAILED');
    expect(after.items[0]?.failureCode).toBe('EXECUTION_UNCERTAIN');
    expect((await productTitle(productId)).title).toBe('Someone Else Edited');
    expect(await eventTypes(view.reference)).toContain('EXECUTION_UNCERTAIN');
  });

  it('flags EXECUTION_UNCERTAIN when the attempt budget is exhausted', async () => {
    const { view, itemId } = await approvedItem();
    await setStuck(itemId, { attempts: 3 });

    const report = await recoverStaleExecutions(approver, {});
    expect(report.uncertainItemIds).toContain(itemId);
    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items[0]?.failureCode).toBe('EXECUTION_UNCERTAIN');
  });

  it('flags EXECUTION_UNCERTAIN when the request expired during execution', async () => {
    const { view, itemId } = await approvedItem();
    await setStuck(itemId);
    await prisma.approvalRequest.update({
      where: { id: view.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const report = await recoverStaleExecutions(approver, {});
    expect(report.uncertainItemIds).toContain(itemId);
    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items[0]?.failureCode).toBe('EXECUTION_UNCERTAIN');
  });

  it('concurrent duplicate applies execute exactly once', async () => {
    const { productId, view } = await approvedItem('Applied Once');
    const settled = await Promise.allSettled([
      applyApprovalRequest(approver, { reference: view.reference }),
      applyApprovalRequest(approver, { reference: view.reference }),
    ]);
    const after = await getApprovalRequest(approver, view.reference);
    expect(after.items[0]?.status).toBe('APPLIED');
    expect((await productTitle(productId)).title).toBe('Applied Once');
    const types = await eventTypes(view.reference);
    expect(types.filter((t) => t === 'APPLICATION_SUCCEEDED')).toHaveLength(1);
    expect(types.filter((t) => t === 'APPLICATION_STARTED')).toHaveLength(1);
    // At least one caller observed the applied outcome.
    expect(settled.some((s) => s.status === 'fulfilled')).toBe(true);
  });

  it('recovery requires approvals.approve', async () => {
    await expect(recoverStaleExecutions(outsider, {})).rejects.toThrow(ForbiddenError);
  });
});
