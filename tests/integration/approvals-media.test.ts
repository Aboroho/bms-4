import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  applyApprovalRequest,
  approveApprovalRequest,
  createApprovalRequest,
  recoverStaleExecutions,
} from '@/features/approvals/server';
import { classifyProductMediaUrl } from '@/features/approvals/infrastructure/handlers/media-url';
import { ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type { CreateProductInput } from '@/features/catalogue/shared';

/**
 * Product media proposals through the approval engine. The media library
 * import for external URLs is stubbed at the media feature boundary (the
 * SSRF-safe importer itself is covered by media tests); everything else —
 * validation, fingerprints, deferred import timing, and the real catalogue
 * media command — runs for real, so these tests prove the handler contract:
 * nothing changes before approval, order/alt/source survive, and dangerous
 * URL shapes or library-management fields never validate.
 */

const importCalls = vi.hoisted(() => [] as Array<{ url: string; filename?: string }>);

vi.mock('next/cache', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/cache')>();
  return { ...original, revalidatePath: () => undefined, revalidateTag: () => undefined };
});

vi.mock('@/features/media/server', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/media/server')>();
  return {
    ...original,
    importAssetFromUrl: async (_user: unknown, _context: unknown, input: { url: string; filename?: string }) => {
      importCalls.push(input);
      const now = new Date();
      return {
        id: `imported-${importCalls.length}`,
        folderId: null,
        filename: input.filename ?? 'remote-image.jpg',
        originalFilename: input.filename ?? 'remote-image.jpg',
        storageKey: `imports/remote-${importCalls.length}.jpg`,
        extension: 'jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1234,
        altText: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
    },
  };
});

let prisma: PrismaClient;
let admin: SessionUser;
let requester: SessionUser;
let approver: SessionUser;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  importCalls.length = 0;
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  requester = await createUserContext(prisma, {
    globalPermissions: ['products.view', 'products.content.edit', 'products.media.manage', 'approvals.view'],
  });
  approver = await createUserContext(prisma, {
    globalPermissions: ['products.view', 'products.media.manage', 'approvals.view', 'approvals.approve'],
  });
});

async function createTestProduct(overrides: Partial<CreateProductInput> = {}) {
  const category = await createCategory(prisma);
  const input = {
    title: unique('Product'),
    baseSku: unique('SKU').toUpperCase(),
    productType: 'REGULAR',
    brandId: null,
    description: 'Copy',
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
    categoryId: category.id,
    ...overrides,
  } as CreateProductInput;
  const { id } = await createProduct(admin, input);
  return id;
}

function proposeMedia(productId: string, payload: Record<string, unknown>) {
  return createApprovalRequest(requester, {
    actionType: 'product.update_media',
    source: 'AGENT',
    items: [{ productId, ...payload }],
  });
}

describe('media proposals', () => {
  it('applies an internal gallery only after approval, preserving order and alt text', async () => {
    const productId = await createTestProduct();
    const view = await proposeMedia(productId, {
      primaryImage: '/media/b.jpg',
      images: [
        { url: '/media/b.jpg', alt: 'Second angle' },
        { url: '/media/a.jpg', alt: 'Front' },
      ],
    });

    expect(view.items[0]?.status).toBe('PENDING');
    const before = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { primaryImage: true, images: true } });
    expect(before.primaryImage).toBeNull();
    expect(before.images).toHaveLength(0);
    expect(importCalls).toHaveLength(0);

    await approveApprovalRequest(approver, { reference: view.reference });
    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');

    const after = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { primaryImage: true, images: { orderBy: { position: 'asc' } } },
    });
    expect(after.primaryImage).toBe('/media/b.jpg');
    expect(after.images.map((i) => i.url)).toEqual(['/media/b.jpg', '/media/a.jpg']);
    expect(after.images.map((i) => i.alt)).toEqual(['Second angle', 'Front']);
  });

  it('defers external imports until execution and applies the imported asset URL', async () => {
    const productId = await createTestProduct();
    const view = await proposeMedia(productId, {
      images: [
        {
          url: 'https://images.example.test/shoe.jpg',
          alt: 'Remote shoe',
          source: { url: 'https://images.example.test/shoe.jpg', provider: 'test', filename: 'shoe.jpg' },
        },
      ],
    });

    expect(importCalls).toHaveLength(0);
    await approveApprovalRequest(approver, { reference: view.reference });
    expect(importCalls).toHaveLength(0);

    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');
    expect(importCalls).toEqual([{ url: 'https://images.example.test/shoe.jpg', folderId: null, filename: 'shoe.jpg' }]);

    const after = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { images: { orderBy: { position: 'asc' } } },
    });
    expect(after.images).toHaveLength(1);
    expect(after.images[0]?.url).toContain('remote-1.jpg');
    expect(after.images[0]?.alt).toBe('Remote shoe');
  });

  it('rejects dangerous URL schemes and library-management fields at proposal time', async () => {
    const productId = await createTestProduct();

    await expect(proposeMedia(productId, { images: [{ url: 'javascript:alert(1)' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: 'ftp://example.test/x.jpg' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: 'data:image/png;base64,AAAA' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: '//evil.example/x.jpg' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { primaryImage: '//evil.example/x.jpg' })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { deleteFolderId: 'folder-1' })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: '/media/a.jpg', deleteAssetId: 'x' }] })).rejects.toThrow(ValidationError);
    await expect(
      proposeMedia(productId, {
        images: Array.from({ length: 13 }, (_, i) => ({ url: `/media/${i}.jpg` })),
      }),
    ).rejects.toThrow(ValidationError);

    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('conflicts (never overwrites) when media changed after the proposal', async () => {
    const productId = await createTestProduct();
    const view = await proposeMedia(productId, { primaryImage: '/media/new.jpg' });

    const { updateProductMedia } = await import('@/features/catalogue/server');
    await updateProductMedia(admin, { productId, primaryImage: '/media/other.jpg', images: [{ url: '/media/other.jpg' }] });

    await approveApprovalRequest(approver, { reference: view.reference });
    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes[0]?.status).toBe('CONFLICTED');

    const after = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { primaryImage: true } });
    expect(after.primaryImage).toBe('/media/other.jpg');
  });
});

describe('media URL classification (parsed origin + path boundaries)', () => {
  const ABS_BASE = 'https://media.example.com/assets';
  const PATH_BASE = '/media';
  const kind = (url: string, base: string) => classifyProductMediaUrl(url, base).kind;

  it('classifies valid configured media URLs and library paths as internal', () => {
    expect(classifyProductMediaUrl('https://media.example.com/assets/shoes/a.jpg', ABS_BASE)).toEqual({
      kind: 'internal',
      storageKey: 'shoes/a.jpg',
    });
    expect(classifyProductMediaUrl('/media/a.jpg', PATH_BASE)).toEqual({ kind: 'internal', storageKey: 'a.jpg' });
    expect(classifyProductMediaUrl('/api/uploads/legacy.jpg', PATH_BASE)).toEqual({ kind: 'internal', storageKey: 'legacy.jpg' });
    // Root-relative path under an absolute base's path is still a library path.
    expect(classifyProductMediaUrl('/assets/a.jpg', ABS_BASE)).toEqual({ kind: 'internal', storageKey: 'a.jpg' });
  });

  it('classifies ordinary external HTTPS URLs as external', () => {
    expect(kind('https://images.example.test/shoe.jpg', ABS_BASE)).toBe('external');
    expect(kind('https://images.example.test/shoe.jpg', PATH_BASE)).toBe('external');
    // Path-only configured base: an absolute URL can never be proven ours,
    // even when the host looks like a media host.
    expect(kind('https://media.example.com/media/a.jpg', PATH_BASE)).toBe('external');
  });

  it('never lets deceptive hosts or ports pass as internal', () => {
    // Configured hostname as a string prefix of an attacker hostname.
    expect(kind('https://media.example.com.attacker.example/assets/a.jpg', ABS_BASE)).toBe('external');
    // Same hostname, different port -> different origin.
    expect(kind('https://media.example.com:8443/assets/a.jpg', ABS_BASE)).toBe('external');
    // Same origin, misleading sibling path (no path-boundary match).
    expect(kind('https://media.example.com/assets-evil/a.jpg', ABS_BASE)).toBe('external');
    expect(kind('https://media.example.com/assets.evil/a.jpg', ABS_BASE)).toBe('external');
  });

  it('rejects dangerous or malformed URL shapes', () => {
    const invalid = [
      '//media.example.com/assets/a.jpg', // protocol-relative
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'blob:https://example.test/1234',
      'ftp://example.test/a.jpg',
      'https://user:pass@media.example.com/assets/a.jpg', // embedded credentials
      'https://exa mple.com/a.jpg', // whitespace
      'not a url',
      'http://[::1',
      '/images/cat.jpg', // arbitrary root-relative path is not a library path
      '/media/../secret.jpg', // traversal
      '/media\\evil.jpg', // backslash trick
      'relative/path.jpg',
      '',
    ];
    for (const url of invalid) {
      expect(kind(url, ABS_BASE), url).toBe('invalid');
      expect(kind(url, PATH_BASE), url).toBe('invalid');
    }
  });

  it('rejects credential-bearing and non-library URLs at proposal time', async () => {
    const productId = await createTestProduct();
    await expect(proposeMedia(productId, { images: [{ url: 'blob:https://example.test/x' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: 'https://user:pass@example.test/x.jpg' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: 'https://exa mple.com/x.jpg' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: '/images/cat.jpg' }] })).rejects.toThrow(ValidationError);
    await expect(proposeMedia(productId, { images: [{ url: '/media/../secret.jpg' }] })).rejects.toThrow(ValidationError);
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('accepts legacy and canonical library paths at proposal time', async () => {
    const productId = await createTestProduct();
    const view = await proposeMedia(productId, {
      images: [
        { url: '/media/a.jpg', alt: 'canonical' },
        { url: '/api/uploads/b.jpg', alt: 'legacy' },
      ],
    });
    expect(view.status).toBe('PENDING');
    const preview = view.items[0]?.preview as { proposedGallery: Array<{ kind: string }> };
    expect(preview.proposedGallery.map((g) => g.kind)).toEqual(['internal', 'internal']);
  });
});

describe('execution recovery with recorded media imports', () => {
  it('reuses the recorded import after an interrupted attempt instead of duplicating the asset', async () => {
    const productId = await createTestProduct();
    const externalUrl = 'https://images.example.test/shoe.jpg';
    const view = await proposeMedia(productId, {
      primaryImage: externalUrl,
      images: [{ url: externalUrl, alt: 'Front' }],
    });
    await approveApprovalRequest(approver, { reference: view.reference });
    const item = view.items[0]!;

    // Simulate attempt 1: claimed the item, imported the image (recorded on
    // the item), then the process died before the catalogue update.
    await prisma.approvalItem.update({
      where: { id: item.id },
      data: {
        status: 'APPLYING',
        appliedById: approver.id,
        executionAttemptToken: 'attempt-1-token',
        executionAttempts: 1,
        executionStartedAt: new Date(Date.now() - 60_000),
        executionLeaseExpiresAt: new Date(Date.now() - 1_000),
        metadata: {
          importedAssets: {
            [externalUrl]: { assetId: 'imported-1', url: '/media/imports/remote-1.jpg' },
          },
        },
      },
    });

    const report = await recoverStaleExecutions(approver, {});
    expect(report.reclaimedItemIds).toContain(item.id);

    const applied = await applyApprovalRequest(approver, { reference: view.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');
    // The retry reused the recorded import: the importer was never called again.
    expect(importCalls).toHaveLength(0);
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { primaryImage: true },
    });
    expect(product.primaryImage).toBe('/media/imports/remote-1.jpg');
    expect(await eventTypesFor(view.reference)).toContain('EXECUTION_RECLAIMED');
  });
});

async function eventTypesFor(reference: string) {
  const request = await prisma.approvalRequest.findFirstOrThrow({ where: { reference }, select: { id: true } });
  const events = await prisma.approvalEvent.findMany({ where: { requestId: request.id }, orderBy: { createdAt: 'asc' } });
  return events.map((e) => e.type);
}
