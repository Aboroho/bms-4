import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { getInvoiceSettings } from '@/features/pos/application/queries';
import { loadSingleCourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import { CourierInvoicePrintView } from '@/features/pos/ui/components//courier-invoice-label';

export const metadata: Metadata = { title: 'Print courier label' };

export default async function PrintCourierInvoiceLabelPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getSessionUser();
  if (!user) redirect('/login');
  if (!user.isAdministrator && (!user.permissions.has('orders.view') || !user.permissions.has('invoices.print'))) {
    redirect('/orders');
  }

  const { id } = await params;
  const sp = await searchParams;
  const autoPrint = sp.autoprint === '1';
  const settings = await getInvoiceSettings();
  const order = await loadSingleCourierInvoicePrintRow(id, user, settings.businessName);
  if (!order) notFound();

  return (
    <CourierInvoicePrintView
      order={order}
      settings={settings}
      autoPrint={autoPrint}
      returnTo={`/orders/${id}`}
    />
  );
}
