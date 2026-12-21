import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { buildOrderInvoiceViewModel, getPrintingSettings } from '@/features/pos/server';
import { InvoicePrintView } from '@/features/pos/ui/components//invoice-print-view';

export const metadata: Metadata = { title: 'Print invoice' };

export default async function PrintOrderInvoicePage({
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
  const format = sp.format === 'normal' ? 'normal' : 'thermal';
  const autoPrint = sp.autoprint === '1';
  const returnTo = typeof sp.returnTo === 'string' && sp.returnTo.startsWith('/') ? sp.returnTo : null;

  const [invoice, settings] = await Promise.all([buildOrderInvoiceViewModel(id), getPrintingSettings()]);
  if (!invoice) notFound();

  return (
    <InvoicePrintView
      invoice={invoice}
      settings={{ thermal: settings.thermalInvoice, normal: settings.normalInvoice }}
      format={format}
      autoPrint={autoPrint}
      returnTo={returnTo}
    />
  );
}
