import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { getPrintDocumentSettings } from '@/features/pos/server';
import { loadSingleCourierInvoicePrintRow } from '@/features/pos/server';
import { CourierLabelPrintView } from '@/features/pos/ui/components/courier-label-print-view';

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
  const settings = await getPrintDocumentSettings('courier-label');
  const order = await loadSingleCourierInvoicePrintRow(id, user, settings.brandName);
  if (!order) notFound();

  return (
    <CourierLabelPrintView
      order={order}
      settings={settings}
      autoPrint={autoPrint}
      returnTo={`/orders/${id}`}
    />
  );
}
