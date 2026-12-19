import 'server-only';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { getPurchasableItems, quoteEcommerceCart } from '../queries/public-offers';
import { getEcommerceCustomerIdentity } from './customer-auth';

export async function createEcommerceCart(context: EcommerceApiContext, request: Request) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const token = randomBytes(32).toString('base64url');
  const cart = await prisma.ecommerceCart.create({ data: {
    siteId: context.siteId,
    customerAccountId: customer?.accountId ?? null,
    tokenHash: sha256(token),
    items: [] as Prisma.InputJsonArray,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
  } });
  return { ...ecommerceCartShape(cart), cartToken: token };
}

export async function getEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const cart = await getOwnedEcommerceCart(context, request, cartId, customer);
  const items = cartItemsFromJson(cart.items);
  const quote = items.length ? await quoteEcommerceCart(context, { items, ...(cart.couponCode ? { couponCode: cart.couponCode } : {}) }) : null;
  return { ...ecommerceCartShape(cart), quote };
}

export async function updateEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string, input: { items?: Array<{ stockItemId: string; quantity: number }>; couponCode?: string | null }) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const cart = await getOwnedEcommerceCart(context, request, cartId, customer);
  const nextItems = input.items ?? cartItemsFromJson(cart.items);
  if (nextItems.length) await getPurchasableItems(prisma, context, nextItems);
  const updated = await prisma.ecommerceCart.update({ where: { id: cart.id }, data: {
    ...(input.items ? { items: input.items as Prisma.InputJsonArray } : {}),
    ...(input.couponCode !== undefined ? { couponCode: input.couponCode || null } : {}),
  } });
  return ecommerceCartShape(updated);
}

export async function deleteEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string) {
  const customer = await getEcommerceCustomerIdentity(context, request, false);
  const cart = await getOwnedEcommerceCart(context, request, cartId, customer);
  await prisma.ecommerceCart.delete({ where: { id: cart.id } });
  return { deleted: true };
}

export async function mergeEcommerceCart(context: EcommerceApiContext, request: Request, targetCartId: string, sourceCartId: string, sourceCartToken: string) {
  const customer = await getEcommerceCustomerIdentity(context, request);
  const target = await getOwnedEcommerceCart(context, request, targetCartId, customer);
  const source = await prisma.ecommerceCart.findFirst({ where: { id: sourceCartId, siteId: context.siteId, tokenHash: sha256(sourceCartToken), expiresAt: { gt: new Date() } } });
  if (!source) throw new NotFoundError('Source cart');
  if (source.customerAccountId && source.customerAccountId !== customer?.accountId) throw new ApiRequestError(403, 'FORBIDDEN', 'The source cart is not available to this customer.');
  if (source.id === target.id) return { ...ecommerceCartShape(target), merged: false };
  const quantities = new Map<string, number>();
  for (const item of [...cartItemsFromJson(target.items), ...cartItemsFromJson(source.items)]) {
    quantities.set(item.stockItemId, (quantities.get(item.stockItemId) ?? 0) + item.quantity);
  }
  const items = [...quantities].map(([stockItemId, quantity]) => ({ stockItemId, quantity }));
  if (items.length > 50 || items.some((item) => item.quantity > 999)) throw new ValidationError('The merged cart exceeds the supported item limits.');
  await getPurchasableItems(prisma, context, items);
  const merged = await prisma.ecommerceCart.update({ where: { id: target.id }, data: { items: items as Prisma.InputJsonArray, customerAccountId: customer!.accountId, couponCode: target.couponCode ?? source.couponCode } });
  await prisma.ecommerceCart.delete({ where: { id: source.id } });
  return { ...ecommerceCartShape(merged), merged: true };
}

export async function validateEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string) {
  const cart = await getEcommerceCart(context, request, cartId);
  if (!cart.items.length) throw new ValidationError('Add at least one item before validating the cart.');
  return cart.quote;
}

export type EcommerceCustomerIdentity = {
  sessionId: string;
  accountId: string;
  siteId: string;
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
};

function readCartToken(request: Request): string {
  const token = request.headers.get('x-ecommerce-cart-token')?.trim();
  if (!token || token.length < 20 || token.length > 200) throw new ApiRequestError(401, 'CART_TOKEN_REQUIRED', 'A valid X-Ecommerce-Cart-Token is required.');
  return token;
}

async function getOwnedEcommerceCart(context: EcommerceApiContext, request: Request, cartId: string, identity?: EcommerceCustomerIdentity | null) {
  const tokenHash = sha256(readCartToken(request));
  const cart = await prisma.ecommerceCart.findFirst({ where: { id: cartId, siteId: context.siteId, tokenHash, expiresAt: { gt: new Date() } } });
  if (!cart) throw new NotFoundError('Cart');
  if (cart.customerAccountId && cart.customerAccountId !== identity?.accountId) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Sign in to the customer account that owns this cart.');
  }
  return cart;
}

function cartItemsFromJson(value: Prisma.JsonValue): Array<{ stockItemId: string; quantity: number }> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is { stockItemId: string; quantity: number } => Boolean(item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { stockItemId?: unknown }).stockItemId === 'string' && Number.isInteger((item as { quantity?: unknown }).quantity) && Number((item as { quantity: number }).quantity) > 0));
}

function ecommerceCartShape(cart: { id: string; items: Prisma.JsonValue; couponCode: string | null; expiresAt: Date }) {
  return { id: cart.id, items: cartItemsFromJson(cart.items), couponCode: cart.couponCode, expiresAt: cart.expiresAt.toISOString() };
}
