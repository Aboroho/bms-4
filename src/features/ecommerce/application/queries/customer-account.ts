import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { EcommerceCustomerIdentity } from '../commands/cart';
import { getSafeOrder, publicOrderShape } from '../workflows/place-order';
import { customerPublicShape } from '../commands/customer-auth';

export async function getEcommerceCustomerProfile(context: EcommerceApiContext, identity: EcommerceCustomerIdentity) {
  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { id: identity.accountId, siteId: context.siteId, isActive: true },
    select: { id: true, customerId: true, email: true, phone: true, customer: { select: { name: true, altPhone: true, addresses: { select: { id: true, label: true, addressLine: true, district: true, upazila: true, postCode: true, isDefault: true }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] } } } },
  });
  if (!account) throw new NotFoundError('Customer account');
  return customerPublicShape({ id: account.customerId, name: account.customer.name, email: account.email, phone: account.phone, altPhone: account.customer.altPhone, addresses: account.customer.addresses });
}

export async function listEcommerceCustomerOrders(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, page: number, pageSize: number) {
  const where = { ecommerceOrder: { siteId: context.siteId, customerAccountId: identity.accountId } } satisfies Prisma.OrderWhereInput;
  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, code: true, status: true, courierStatus: true, collectable: { select: { amount: true } }, deliveryCharge: true, createdAt: true, lines: { select: { id: true, productTitle: true, variantLabel: true, sku: true, quantity: true, unitPrice: true, lineTotal: true, status: true }, orderBy: { position: 'asc' } }, consignment: { select: { provider: true, trackingCode: true, trackingUrl: true } }, ecommerceOrder: { select: { paymentMethod: true, paymentStatus: true } } },
    }),
    prisma.order.count({ where }),
  ]);
  return { items: orders.map((order) => publicOrderShape(order)), page, pageSize, total, pageCount: Math.ceil(total / pageSize) };
}

export async function getEcommerceCustomerOrder(context: EcommerceApiContext, identity: EcommerceCustomerIdentity, orderId: string) {
  return getSafeOrder(orderId, context.siteId, identity.accountId);
}
