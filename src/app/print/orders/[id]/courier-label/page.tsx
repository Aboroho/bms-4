import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { getPrintDocumentSettings } from '@/features/pos/server';
import { loadSingleCourierInvoicePrintRow } from '@/features/pos/server';
import { CourierLabelPrintView } from '@/features/pos/ui/components/courier-label-print-view';
import { can } from '@/lib/auth/authorize';
import { getSessionUser } from '@/lib/auth/session';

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
  if (!user.isSuperAdmin && (!can(user, 'orders.view') || !can(user, 'invoices.print'))) {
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
