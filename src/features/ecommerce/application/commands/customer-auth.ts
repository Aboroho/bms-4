import 'server-only';
import { randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { normalizePhone } from '@/lib/validation/phone';
import { createCustomer } from '@/features/customers/server';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { enforceEcommerceRateLimit, ECOMMERCE_RATE_LIMITS } from '@/features/ecommerce/infrastructure/rate-limit';
import type { EcommerceRegisterInput } from '@/features/ecommerce/schemas/ecommerce.schema';
import type { EcommerceCustomerIdentity } from './cart';
import { apiActor } from '../workflows/place-order';

export async function registerEcommerceCustomer(context: EcommerceApiContext, input: EcommerceRegisterInput) {
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.register, `${context.siteId}:${sha256(input.email).slice(0, 32)}`);
  const existing = await prisma.ecommerceCustomerAccount.findFirst({ where: { siteId: context.siteId, OR: [{ email: input.email }, { phone: input.phone }] }, select: { id: true } });
  if (existing) throw new ConflictError('An account with that email or phone already exists for this storefront.');
  const passwordHash = await hashPassword(input.password);
  const actor = apiActor(context.site, []);
  const addresses = defaultAddressFirst(input.addresses);
  const account = await withTransaction(async (tx) => {
    const customer = await createCustomer(actor, {
      name: input.name,
      primaryPhone: input.phone,
      altPhone: null,
      email: input.email,
      notes: null,
      addresses,
    }, tx);
    return tx.ecommerceCustomerAccount.create({
      data: { siteId: context.siteId, customerId: customer.id, email: input.email, phone: input.phone, passwordHash },
      select: { id: true, siteId: true, customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
    });
  });
  const session = await createCustomerSession(account.id, account.siteId);
  return { customer: customerPublicShape({ id: account.customerId, name: account.customer.name, email: account.email, phone: account.phone, altPhone: account.customer.altPhone, addresses: account.customer.addresses }), customerToken: session.token, expiresAt: session.expiresAt };
}

export async function loginEcommerceCustomer(context: EcommerceApiContext, input: { login: string; password: string }) {
  const login = input.login.trim();
  const normalizedPhone = normalizePhone(login) ?? login.replace(/[\s()-]/g, '');
  // Rate limited per site + login identifier (hashed, never logged) to blunt
  // credential stuffing without revealing whether the account exists.
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.login, `${context.siteId}:${sha256(login.toLowerCase()).slice(0, 32)}`);
  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { siteId: context.siteId, isActive: true, OR: [{ email: login.toLowerCase() }, { phone: normalizedPhone }] },
    select: { id: true, siteId: true, customerId: true, email: true, phone: true, passwordHash: true, customer: { select: { name: true, altPhone: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
  });
  const valid = account ? await verifyPassword({ hash: account.passwordHash, password: input.password }).catch(() => false) : false;
  if (!account || !valid) throw new ApiRequestError(401, 'INVALID_CREDENTIALS', 'The email/phone or password is incorrect.');
  const session = await createCustomerSession(account.id, account.siteId);
  return { customer: customerPublicShape({ id: account.customerId, name: account.customer.name, email: account.email, phone: account.phone, altPhone: account.customer.altPhone, addresses: account.customer.addresses }), customerToken: session.token, expiresAt: session.expiresAt };
}

export async function changeEcommerceCustomerPassword(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, input: { currentPassword: string; newPassword: string }) {
  const account = await prisma.ecommerceCustomerAccount.findFirst({ where: { id: identity.accountId, siteId: context.siteId, isActive: true }, select: { id: true, passwordHash: true } });
  const valid = account ? await verifyPassword({ hash: account.passwordHash, password: input.currentPassword }).catch(() => false) : false;
  if (!account || !valid) throw new ApiRequestError(401, 'INVALID_CREDENTIALS', 'The current password is incorrect.');
  const passwordHash = await hashPassword(input.newPassword);
  await withTransaction(async (tx) => {
    await tx.ecommerceCustomerAccount.update({ where: { id: account.id }, data: { passwordHash } });
    await tx.ecommerceCustomerSession.updateMany({ where: { siteId: context.siteId, accountId: account.id, id: { not: identity.sessionId }, revokedAt: null }, data: { revokedAt: new Date() } });
  });
  return { passwordUpdated: true, otherSessionsRevoked: true };
}

export async function getEcommerceCustomerIdentity(context: EcommerceApiContext, request: Request, required = true): Promise<EcommerceCustomerIdentity | null> {
  const token = request.headers.get('x-ecommerce-customer-token')?.trim();
  if (!token) {
    if (required) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Sign in to a customer account to access this resource.');
    return null;
  }
  if (token.length < 20 || token.length > 200) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Customer session is invalid or expired.');
  const session = await prisma.ecommerceCustomerSession.findFirst({
    where: { siteId: context.siteId, tokenHash: sha256(token), revokedAt: null, expiresAt: { gt: new Date() }, account: { isActive: true } },
    select: { id: true, siteId: true, account: { select: { id: true, customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true } } } } },
  });
  if (!session) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Customer session is invalid or expired.');
  await prisma.ecommerceCustomerSession.updateMany({ where: { id: session.id, siteId: context.siteId, revokedAt: null }, data: { lastUsedAt: new Date() } });
  return {
    sessionId: session.id,
    accountId: session.account.id,
    siteId: session.siteId,
    customerId: session.account.customerId,
    name: session.account.customer.name,
    email: session.account.email,
    phone: session.account.phone,
    altPhone: session.account.customer.altPhone,
  };
}

export async function logoutEcommerceCustomer(context: EcommerceApiContext, request: Request) {
  const token = request.headers.get('x-ecommerce-customer-token')?.trim();
  if (!token) return { loggedOut: true };
  await prisma.ecommerceCustomerSession.updateMany({ where: { siteId: context.siteId, tokenHash: sha256(token), revokedAt: null }, data: { revokedAt: new Date() } });
  return { loggedOut: true };
}

const CUSTOMER_SESSION_DAYS = 30;

async function createCustomerSession(accountId: string, siteId: string) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_DAYS * 24 * 60 * 60_000);
  await prisma.ecommerceCustomerSession.create({ data: { siteId, accountId, tokenHash: sha256(token), expiresAt } });
  return { token, expiresAt: expiresAt.toISOString() };
}

export function defaultAddressFirst<T extends { isDefault: boolean }>(addresses: T[]): T[] {
  const ordered = [...addresses];
  const selectedDefault = ordered.findIndex((address) => address.isDefault);
  if (selectedDefault > 0) ordered.unshift(ordered.splice(selectedDefault, 1)[0]);
  return ordered.map((address, index) => ({ ...address, isDefault: index === 0 }));
}

export function customerPublicShape(identity: { id: string; name: string; email: string | null; phone: string | null; altPhone: string | null; addresses?: Array<{ id: string; label: string | null; addressLine: string; district: string; upazila: string | null; postCode: string | null; isDefault: boolean }> }) {
  return {
    id: identity.id,
    name: identity.name,
    email: identity.email,
    phone: identity.phone,
    altPhone: identity.altPhone,
    ...(identity.addresses ? { addresses: identity.addresses.map((address) => ({ ...address })) } : {}),
  };
}
