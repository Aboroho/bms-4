import { NextResponse } from 'next/server';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { salesSummary, topProducts } from '@/features/reports/service';
import { defaultReportRange } from '@/lib/dates';
import { toActionResult } from '@/lib/errors';

/**
 * CSV export of the order book for a date window. Streamed as a plain text
 * response so it works without JavaScript; the permission is re-checked here
 * because route handlers bypass the page guard.
 */
export async function GET(request: Request) {
  try {
    const user = await requirePermission('reports.view');
    if (!user.isAdministrator && !user.permissions.has('reports.export')) {
      return NextResponse.json({ error: 'You do not have permission to export reports.' }, { status: 403 });
    }
    const url = new URL(request.url);
    const defaults = defaultReportRange();
    const isDate = (value: string | null): value is string => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
    const fromParam = url.searchParams.get('from');
    const toParam = url.searchParams.get('to');
    const from = isDate(fromParam) ? fromParam : defaults.from;
    const to = isDate(toParam) ? toParam : defaults.to;

    const context = await getStoreContext();
    const storeIds = context.isAllStores ? null : [context.activeStoreId];
    const [sales, top] = await Promise.all([salesSummary(storeIds, { from, to }), topProducts(storeIds, { from, to }, 50)]);

    const lines: string[] = [];
    const cell = (value: string | number) => {
      const text = String(value);
      return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    lines.push(['Section', 'Label', 'Count', 'Value'].join(','));
    lines.push(['Summary', 'Orders placed', sales.orders, sales.collectable.toFixed(2)].map(cell).join(','));
    lines.push(['Summary', 'Collected', '', sales.collected.toFixed(2)].map(cell).join(','));
    lines.push(['Summary', 'Refunded', '', sales.refunded.toFixed(2)].map(cell).join(','));
    lines.push(['Summary', 'Delivery charges', '', sales.delivery.toFixed(2)].map(cell).join(','));
    lines.push(['Summary', 'Discounts', '', sales.discounts.toFixed(2)].map(cell).join(','));
    lines.push('');
    lines.push(['Day', 'Orders', 'Customer pays'].join(','));
    for (const day of sales.daily) lines.push([day.day, day.orders, day.collectable.toFixed(2)].map(cell).join(','));
    lines.push('');
    lines.push(['Top product', 'SKU', 'Units', 'Value'].join(','));
    for (const product of top) lines.push([product.title, product.sku, product.units, product.value.toFixed(2)].map(cell).join(','));

    return new NextResponse(lines.join('\n'), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="sales-${from}-to-${to}.csv"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    const result = toActionResult(error);
    if (result.ok) return NextResponse.json({ error: 'Export failed' }, { status: 500 });
    return NextResponse.json({ error: result.error }, { status: result.code === 'FORBIDDEN' ? 403 : 400 });
  }
}

export const dynamic = 'force-dynamic';
