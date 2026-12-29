import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  applyApprovalRequest,
  approveApprovalRequest,
  createApprovalRequest,
} from '@/features/approvals/server';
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
