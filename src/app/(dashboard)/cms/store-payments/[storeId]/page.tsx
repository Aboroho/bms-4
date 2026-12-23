import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/shared/page-header';
import { StorePaymentSettingsForm } from '@/features/ecommerce/ui/cms/store-payment-form';
import { getStorePaymentSettings } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';
import { NotFoundError } from '@/lib/errors';

export const metadata: Metadata = { title: 'Store payment settings' };

type PageContext = { params: Promise<{ storeId: string }> };

/**
 * Store-owned payment configuration (§10/§15). This is the ONLY place payment
 * gateways are configured per store — sites inherit from their order-creation
 * store, so there is never a duplicate site-level gateway configuration.
 */
export default async function StorePaymentsPage({ params }: PageContext) {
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
  return <div className="space-y-5">
    <PageHeader
      title={`${settings.storeName} · Payment methods`}
      description="Store-owned checkout payments: COD, bKash and SSLCommerz. Ecommerce sites that create their orders in this store check out with exactly these methods."
      breadcrumbs={[{ label: 'Ecommerce CMS', href: '/cms' }, { label: 'Store payments' }, { label: settings.storeName }]}
    />
    <StorePaymentSettingsForm settings={settings} canManage={canManage} />
  </div>;
}
