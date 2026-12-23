import 'server-only';

import { randomBytes, randomUUID } from 'node:crypto';
import { prisma } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { enforceEcommerceRateLimit, ECOMMERCE_RATE_LIMITS } from '@/features/ecommerce/infrastructure/rate-limit';
import type { EcommerceCustomerIdentity } from './cart';

/**
 * Site-scoped wishlist (§6) for guests AND authenticated customers.
 *
 * - A guest wishlist is owned by an opaque random token (256-bit) whose
 *   SHA-256 hash alone is stored — an unguessable bearer token, like the
 *   guest cart. The API NEVER accepts an arbitrary customer id: an
 *   authenticated wishlist is always derived from the session identity.
 * - Adding is idempotent — a product can never appear twice (DB unique).
 * - Merging a guest wishlist into the account wishlist on login unions the
 *   products (duplicates impossible) and consumes the guest token.
 */

const GUEST_WISHLIST_TTL_DAYS = 180;

export type WishlistView = {
  id: string;
  items: Array<{ productId: string; title: string; imageUrl: string | null; addedAt: string }>;
};

async function wishlistItemsView(wishlistId: string): Promise<WishlistView['items']> {
  const items = await prisma.ecommerceWishlistItem.findMany({
    where: { wishlistId },
    orderBy: { createdAt: 'desc' },
    select: { productId: true, createdAt: true, product: { select: { title: true, primaryImage: true } } },
  });
  return items.map((item) => ({
    productId: item.productId,
    title: item.product.title,
    imageUrl: item.product.primaryImage ?? null,
    addedAt: item.createdAt.toISOString(),
  }));
}

function guestToken(): string {
  return `ec_wish_${randomBytes(32).toString('base64url')}`;
}

/** Resolves (or lazily creates) the caller's wishlist; never trusts client ids. */
async function resolveWishlist(
  context: EcommerceApiContext,
  identity: EcommerceCustomerIdentity | null,
  providedGuestToken: string | null,
  options: { create: boolean },
): Promise<{ id: string; newGuestToken: string | null } | null> {
  if (identity) {
    const existing = await prisma.ecommerceWishlist.findUnique({
      where: { siteId_customerAccountId: { siteId: context.siteId, customerAccountId: identity.accountId } },
      select: { id: true },
    });
    if (existing) return { id: existing.id, newGuestToken: null };
    if (!options.create) return null;
    const created = await prisma.ecommerceWishlist.create({
      data: { id: randomUUID(), siteId: context.siteId, customerAccountId: identity.accountId },
      select: { id: true },
    });
    return { id: created.id, newGuestToken: null };
  }
  if (providedGuestToken) {
    const existing = await prisma.ecommerceWishlist.findUnique({
      where: { guestTokenHash: sha256(providedGuestToken) },
      select: { id: true, siteId: true, expiresAt: true },
    });
    if (!existing || existing.siteId !== context.siteId) throw new NotFoundError('Wishlist');
    if (existing.expiresAt && existing.expiresAt <= new Date()) throw new ApiRequestError(410, 'WISHLIST_EXPIRED', 'This wishlist has expired.');
    return { id: existing.id, newGuestToken: null };
  }
  if (!options.create) return null;
  const token = guestToken();
  const created = await prisma.ecommerceWishlist.create({
    data: {
      id: randomUUID(),
      siteId: context.siteId,
      guestTokenHash: sha256(token),
      expiresAt: new Date(Date.now() + GUEST_WISHLIST_TTL_DAYS * 24 * 3600 * 1000),
    },
    select: { id: true },
  });
  return { id: created.id, newGuestToken: token };
}

export async function getEcommerceWishlist(
  context: EcommerceApiContext,
  identity: EcommerceCustomerIdentity | null,
  providedGuestToken: string | null,
): Promise<{ wishlist: WishlistView | null; guestToken: string | null }> {
  const resolved = await resolveWishlist(context, identity, providedGuestToken, { create: false });
  if (!resolved) return { wishlist: null, guestToken: null };
  const wishlist = await prisma.ecommerceWishlist.findUniqueOrThrow({ where: { id: resolved.id }, select: { id: true } });
  return { wishlist: { id: wishlist.id, items: await wishlistItemsView(wishlist.id) }, guestToken: null };
}

export async function addEcommerceWishlistItem(
  context: EcommerceApiContext,
  identity: EcommerceCustomerIdentity | null,
  providedGuestToken: string | null,
  productId: string,
): Promise<{ wishlist: WishlistView; guestToken: string | null }> {
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.wishlistWrite, `${context.siteId}:${identity ? `acct:${identity.accountId}` : providedGuestToken ? sha256(providedGuestToken).slice(0, 32) : 'new-guest'}`);
  const published = await prisma.ecommerceSiteProduct.findUnique({
    where: { siteId_productId: { siteId: context.siteId, productId } },
    select: { isPublished: true },
  });
  if (!published?.isPublished) throw new NotFoundError('Product');

  const resolved = await resolveWishlist(context, identity, providedGuestToken, { create: true });
  if (!resolved) throw new NotFoundError('Wishlist');
  try {
    await prisma.ecommerceWishlistItem.create({ data: { id: randomUUID(), wishlistId: resolved.id, productId } });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error; // already in wishlist — idempotent
  }
  return { wishlist: { id: resolved.id, items: await wishlistItemsView(resolved.id) }, guestToken: resolved.newGuestToken };
}

export async function removeEcommerceWishlistItem(
  context: EcommerceApiContext,
  identity: EcommerceCustomerIdentity | null,
  providedGuestToken: string | null,
  productId: string,
): Promise<{ wishlist: WishlistView | null }> {
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.wishlistWrite, `${context.siteId}:${identity ? `acct:${identity.accountId}` : providedGuestToken ? sha256(providedGuestToken).slice(0, 32) : 'new-guest'}`);
  const resolved = await resolveWishlist(context, identity, providedGuestToken, { create: false });
  if (!resolved) return { wishlist: null };
  // deleteMany → idempotent, and only ever inside the caller's own wishlist.
  await prisma.ecommerceWishlistItem.deleteMany({ where: { wishlistId: resolved.id, productId } });
  return { wishlist: { id: resolved.id, items: await wishlistItemsView(resolved.id) } };
}

/**
 * Merges a guest wishlist into the authenticated account's wishlist (union,
 * no duplicates) and consumes the guest token. Called right after login.
 */
export async function mergeEcommerceGuestWishlist(
  context: EcommerceApiContext,
  identity: EcommerceCustomerIdentity,
  providedGuestToken: string,
): Promise<{ merged: boolean; wishlist: WishlistView }> {
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.wishlistWrite, `${context.siteId}:acct:${identity.accountId}`);
  const guest = await prisma.ecommerceWishlist.findUnique({
    where: { guestTokenHash: sha256(providedGuestToken) },
    select: { id: true, siteId: true, items: { select: { productId: true } } },
  });
  if (!guest || guest.siteId !== context.siteId) throw new NotFoundError('Wishlist');

  const account = await resolveWishlist(context, identity, null, { create: true });
  if (!account) throw new NotFoundError('Wishlist');
  await withTransaction(async (tx) => {
    for (const item of guest.items) {
      const published = await tx.ecommerceSiteProduct.findUnique({
        where: { siteId_productId: { siteId: context.siteId, productId: item.productId } },
        select: { isPublished: true },
      });
      if (!published?.isPublished) continue; // unpublished products are dropped silently
      try {
        await tx.ecommerceWishlistItem.create({ data: { id: randomUUID(), wishlistId: account.id, productId: item.productId } });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error; // duplicate → already saved
      }
    }
    // Consume the guest wishlist — the token stops working after the merge.
    await tx.ecommerceWishlist.delete({ where: { id: guest.id } });
  });
  return { merged: true, wishlist: { id: account.id, items: await wishlistItemsView(account.id) } };
}
