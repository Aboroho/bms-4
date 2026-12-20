import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const navigation = readFileSync('src/features/auth/ui/navigation.ts', 'utf8');
const appShell = readFileSync('src/components/layout/app-shell.tsx', 'utf8');
const overview = readFileSync('src/app/(dashboard)/overview/page.tsx', 'utf8');
const actions = readFileSync('src/features/payments/server/actions.ts', 'utf8');
const apiActions = readFileSync('src/lib/api/v1/actions.ts', 'utf8');
const listPage = readFileSync('src/app/(dashboard)/courier-payment/page.tsx', 'utf8');
const detailPage = readFileSync('src/app/(dashboard)/courier-payment/[id]/page.tsx', 'utf8');
const orderFinancialTab = readFileSync('src/features/orders/ui/components/order-detail-financial-tab.tsx', 'utf8');
const recordPaymentDialog = readFileSync('src/features/payments/ui/components/record-payment-dialog.tsx', 'utf8');
const batchActions = readFileSync('src/features/payment-batches/server/actions.ts', 'utf8');
const nextConfig = readFileSync('next.config.ts', 'utf8');

describe('courier payment route', () => {
  it('mounts at /courier-payment and no longer at /payments', () => {
    expect(existsSync('src/app/(dashboard)/courier-payment/page.tsx')).toBe(true);
    expect(existsSync('src/app/(dashboard)/courier-payment/[id]/page.tsx')).toBe(true);
    expect(existsSync('src/app/(dashboard)/payments')).toBe(false);
  });

  it('names the navigation entry Courier Payments and keeps the payments.view permission', () => {
    expect(navigation).toContain("{ label: 'Courier Payments', href: '/courier-payment', icon: 'Wallet', permission: 'payments.view' }");
    expect(appShell).toContain("{ href: '/courier-payment', label: 'Payments' }");
    expect(overview).toContain("{ href: '/courier-payment', label: 'Reconcile payments', permission: 'payments.view' }");
  });

  it('uses the new route for breadcrumbs, links, filters and redirects', () => {
    expect(detailPage).toContain("{ label: 'Courier Payment', href: '/courier-payment' }");
    expect(listPage).toContain("const clearHref = quick ? `/courier-payment?quick=${encodeURIComponent(quick)}` : '/courier-payment'");
    expect(listPage).toContain('action="/courier-payment"');
    expect(orderFinancialTab).toContain('href={`/courier-payment/${association.courierPayment.id}`}');
    expect(recordPaymentDialog).toContain("router.push(`/courier-payment/${result.data.id}`)");
  });

  it('revalidates the courier payment route after every money action', () => {
    expect(actions).toContain("revalidatePath('/courier-payment')");
    expect(actions).toContain('revalidatePath(`/courier-payment/${paymentId}`)');
    expect(actions).not.toContain("revalidatePath('/payments')");
    expect(batchActions).toContain("revalidatePath('/courier-payment')");
    expect(batchActions).not.toContain("revalidatePath('/payments')");
  });

  it('keeps the internal payments module name and exposes the new commands', () => {
    expect(apiActions).toContain("import * as Payments from '@/features/payments/server'");
    expect(apiActions).toContain("'payments/add-delivery-charge': Payments.addDeliveryChargeAction");
    expect(apiActions).toContain("'payments/remove-order': Payments.removePaymentOrderAction");
  });

  it('forwards old /payments links to the canonical route', () => {
    expect(nextConfig).toContain('source: "/payments", destination: "/courier-payment"');
    expect(nextConfig).toContain('source: "/payments/:id", destination: "/courier-payment/:id"');
  });

  it('keeps payment batches on their own route', () => {
    expect(existsSync('src/app/(dashboard)/payment-batches/page.tsx')).toBe(true);
    expect(navigation).toContain("{ label: 'Payment Batches', href: '/payment-batches', icon: 'CreditCard', permission: 'payments.batches.view' }");
  });
});
