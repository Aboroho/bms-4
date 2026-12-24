import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { StorePaymentSettingsForm } from '@/features/ecommerce/ui/cms/store-payment-form';
import { getStorePaymentSettings } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';
import { NotFoundError } from '@/lib/errors';

export const metadata: Metadata = { title: 'Store payment settings' };

/**
 * Store-owned payment configuration, reached from the site dashboard's Payments
 * page. This is the ONLY place payment gateways are configured per store —
 * sites inherit from their order-creation store, so there is never a duplicate
 * site-level gateway configuration.
 *
 * The page lives in the Ecommerce site route group rather than in the BMS
 * dashboard because it is only ever reached from a site's Payments page, and it
 * keeps the store as the single editable source of truth.
 */
export default async function StorePaymentsPage({ params }: { params: Promise<{ storeId: string }> }) {
  const user = await requirePermission('store.payments.manage');
  const { storeId } = await params;
  let settings: Awaited<ReturnType<typeof getStorePaymentSettings>>;
  try {
    settings = await getStorePaymentSettings(user, storeId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const canManage = user.isSuperAdmin || can(user, 'store.payments.manage');

  return <div className="mx-auto max-w-4xl px-4 py-6">
    <Link href="/ecommerce" className="mb-4 inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted"><ArrowLeft className="size-4" /> Site directory</Link>
    <div className="mb-5">
      <h1 className="text-xl font-semibold tracking-tight">{settings.storeName} · Payment methods</h1>
      <p className="mt-1 text-sm text-muted-foreground">Store-owned checkout payments: COD, bKash and SSLCommerz. Ecommerce sites that create their orders in this store check out with exactly these methods — there is no separate site-level gateway configuration to keep in sync.</p>
    </div>
    <StorePaymentSettingsForm settings={settings} canManage={canManage} />
  </div>;
}
