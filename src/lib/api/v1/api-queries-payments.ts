import 'server-only';


import { getCourierPayment, listCourierPayments, paymentProviders, paymentQuickCounts } from '@/features/payments/server';
import { requireApiPermission } from '@/lib/api/http';
import { PAYMENT_STATUSES, dateText, enumText, pageParams, text } from './api-query-shared';
import { type SessionUser } from '@/lib/auth/session';
export async function paymentsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'payments.view');
  const id = text(url, 'id');
  if (id) return getCourierPayment(id);
  const paging = pageParams(url, 20);
  const [result, providers, quickCounts] = await Promise.all([
    listCourierPayments({
      q: text(url, 'q'),
      provider: text(url, 'provider'),
      status: enumText(url, 'status', PAYMENT_STATUSES),
      method: text(url, 'method'),
      matching: enumText(url, 'matching', ['unmatched', 'matched'] as const),
      discrepancy: enumText(url, 'discrepancy', ['any'] as const),
      quick: enumText(url, 'quick', ['UNVERIFIED', 'UNPAID', 'PAID', 'WARNINGS'] as const, { any: true }),
      createdFrom: dateText(url, 'createdFrom'),
      createdTo: dateText(url, 'createdTo'),
      paidFrom: dateText(url, 'paidFrom'),
      paidTo: dateText(url, 'paidTo'),
      ...paging,
    }),
    paymentProviders(),
    paymentQuickCounts(),
  ]);
  return { ...result, ...paging, providers, quickCounts };
}
