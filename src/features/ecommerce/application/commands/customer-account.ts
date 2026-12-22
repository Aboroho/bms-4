import 'server-only';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { updateCustomer } from '@/features/customers/server';
import type { CustomerInput } from '@/features/customers/shared';
import { changeOrderStatus } from '@/features/orders/server';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { getEcommerceCustomerProfile } from '../queries/customer-account';
import type { EcommerceCustomerIdentity } from './cart';
import { apiActor, getSafeOrder } from '../workflows/place-order';
import { associatedStoreIds } from '../queries/public-catalogue';
import { defaultAddressFirst } from './customer-auth';
import { can } from '@/lib/auth/authorize';

export async function updateEcommerceCustomerProfile(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, patch: {
  name?: string; phone?: string; altPhone?: string | null; email?: string | null;
  addresses?: Array<{ id?: string | null; label?: string | null; addressLine: string; district: string; upazila?: string | null; postCode?: string | null; isDefault: boolean }>;
}) {
  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { id: identity.accountId, siteId: context.siteId, isActive: true },
    select: { id: true, customerId: true, email: true, phone: true, customer: { select: { id: true, name: true, primaryPhone: true, altPhone: true, email: true, notes: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
  });
  if (!account) throw new NotFoundError('Customer account');
  const nextEmail = patch.email === undefined ? account.email : patch.email || null;
  const nextPhone = patch.phone ?? account.phone ?? '';
  if (!nextPhone) throw new ValidationError('A valid customer phone number is required.', { phone: ['Required'] });
  if (nextEmail || nextPhone) {
    const duplicate = await prisma.ecommerceCustomerAccount.findFirst({
      where: { siteId: context.siteId, id: { not: account.id }, OR: [ ...(nextEmail ? [{ email: nextEmail }] : []), ...(nextPhone ? [{ phone: nextPhone }] : []) ] },
      select: { id: true },
    });
    if (duplicate) throw new ConflictError('That email or phone is already linked to an account on this storefront.');
  }
  const addresses: CustomerInput['addresses'] = defaultAddressFirst((patch.addresses ?? account.customer.addresses).map((address) => ({
    id: address.id ?? null,
    label: address.label ?? null,
    addressLine: address.addressLine,
    district: address.district,
    upazila: address.upazila ?? null,
    postCode: address.postCode ?? null,
    isDefault: address.isDefault ?? false,
  })));
  const customerInput: CustomerInput & { id: string } = {
    id: account.customerId,
    name: patch.name ?? account.customer.name,
    primaryPhone: nextPhone,
    altPhone: patch.altPhone === undefined ? account.customer.altPhone : patch.altPhone,
    email: nextEmail,
    notes: account.customer.notes,
    addresses,
  };
  await withTransaction(async (tx) => {
    await updateCustomer(apiActor(context.site, associatedStoreIds(context), identity.accountId, customerInput.name), customerInput, tx);
    await tx.ecommerceCustomerAccount.update({ where: { id: account.id }, data: { email: nextEmail, phone: nextPhone } });
  });
  return getEcommerceCustomerProfile(context, identity);
}

export async function addEcommerceCustomerAddress(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, address: {
  label?: string | null; addressLine: string; district: string; upazila?: string | null; postCode?: string | null; isDefault: boolean;
}) {
  const profile = await prisma.ecommerceCustomerAccount.findFirst({ where: { id: identity.accountId, siteId: context.siteId, isActive: true }, select: { customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true, notes: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: { createdAt: 'asc' } } } } } });
  if (!profile) throw new NotFoundError('Customer account');
  if (profile.customer.addresses.length >= 10) throw new ValidationError('A customer can save up to 10 addresses.');
  const addresses = [
    ...profile.customer.addresses.map((entry) => ({ ...entry, isDefault: address.isDefault ? false : entry.isDefault })),
    { ...address, id: null, isDefault: address.isDefault || profile.customer.addresses.length === 0 },
  ];
  return updateEcommerceCustomerProfile(context, identity, { addresses });
}

export async function deleteEcommerceCustomerAddress(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, addressId: string) {
  const profile = await getEcommerceCustomerProfile(context, identity);
  if (!profile.addresses?.some((address) => address.id === addressId)) throw new NotFoundError('Customer address');
  return updateEcommerceCustomerProfile(context, identity, { addresses: profile.addresses.filter((address) => address.id !== addressId) });
}

export async function cancelEcommerceCustomerOrder(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string, reason: string) {
  const owned = await prisma.ecommerceOrder.findFirst({
    where: { orderId, siteId: context.siteId, customerAccountId: identity.accountId },
    select: { orderId: true, order: { select: { storeId: true } } },
  });
  if (!owned) throw new NotFoundError('Order');
  // Store bindings may have changed since placement. The order itself is site- and
  // account-scoped, so authorize the existing-order transition in its own store.
  const actor = apiActor(context.site, [owned.order.storeId], identity.accountId, identity.name);
  await changeOrderStatus(actor, { orderId, status: 'CANCELLED', reason });
  return getSafeOrder(orderId, context.siteId, identity.accountId);
}
