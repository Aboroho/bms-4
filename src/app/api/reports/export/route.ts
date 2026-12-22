import { NextResponse } from 'next/server';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';

import { defaultReportRange } from '@/lib/dates';
import { toActionResult } from '@/lib/errors';
import { reportBySlug } from '@/features/reports/shared';
import { runReport, type ReportFilters } from '@/features/reports/server';
import { contentTypeOf, exportBytes, needsBackgroundExport, reportFileName, type ExportFormat } from '@/features/reports/server';
import { enqueueExport, parseFilters } from '@/features/reports/server';
import { can } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';
import { requireAnyPermission } from '@/lib/auth/authorize';
import { REPORT_FAMILY_KEYS } from '@/lib/permissions';

/**
 * Report export (spec 3). Re-checks permissions here because route handlers
 * bypass the page guard, honours exactly the filters in the URL, and hands
 * anything over the row limit to the background queue instead of timing out a
 * request.
 */
async function getReportExport(request: Request) {
  try {
    const user = await requireAnyPermission(...REPORT_FAMILY_KEYS, 'reports.export');
    if (!user.isSuperAdmin && !can(user, 'reports.export')) {
      return NextResponse.json({ error: 'You do not have permission to export reports.' }, { status: 403 });
    }
    const url = new URL(request.url);
    const defaults = defaultReportRange();
    const isDate = (value: string | null): value is string => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
    const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from')! : defaults.from;
    const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to')! : defaults.to;
    const slug = url.searchParams.get('report') ?? 'sales-by-date';
    const definition = reportBySlug(slug);
    if (!definition) return NextResponse.json({ error: 'Unknown report.' }, { status: 404 });
    if (definition.needsProfit && !user.isSuperAdmin && !can(user, 'reports.profit')) {
      return NextResponse.json({ error: 'Profit and loss figures need the reports.profit permission.' }, { status: 403 });
    }
    const formatParam = url.searchParams.get('format');
    const format: ExportFormat = formatParam === 'xlsx' || formatParam === 'pdf' ? formatParam : 'csv';

    const context = await getStoreContext();
    const requestedStore = url.searchParams.get('store');
    const storeIds = requestedStore && (context.isAllStores || context.stores.some((store) => store.id === requestedStore)) ? [requestedStore] : context.isAllStores ? null : [context.activeStoreId];

    // Parse the same filter keys the UI sends, then pin the store scope the user
    // is actually allowed to see.
    const filters: ReportFilters = { ...parseFilters(url.searchParams.toString()), storeIds };

    const result = await runReport(user, slug, filters, { from, to });
    if (!result) return NextResponse.json({ error: 'That report is not available to you.' }, { status: 403 });

    if (needsBackgroundExport(result)) {
      // Too big to build inside a request: queue it, notify, and point the
      // browser at the download page.
      const queued = await enqueueExport(user, { slug, format, range: { from, to }, filters });
      return NextResponse.json(
        {
          queued: true,
          token: queued.token,
          message: 'This report is large, so it is being prepared in the background. You will be notified when it is ready.',
          downloadUrl: `/reports/exports`,
        },
        { status: 202 },
      );
    }

    const bytes = exportBytes(result, { from, to }, format);
    const body = typeof bytes === 'string' ? bytes : new Uint8Array(bytes);
    return new NextResponse(body as BodyInit, {
      headers: {
        'content-type': contentTypeOf(format),
        'content-disposition': `attachment; filename="${reportFileName(result, { from, to }, format)}"`,
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    const result = toActionResult(error);
    if (result.ok) return NextResponse.json({ error: 'Export failed' }, { status: 500 });
    return NextResponse.json({ error: result.error }, { status: result.code === 'FORBIDDEN' ? 403 : 400 });
  }
}

export const GET = withApiCors(getReportExport);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET']);
}

export const dynamic = 'force-dynamic';
