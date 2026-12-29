import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/shared/page-header';
import { Pagination } from '@/components/shared/pagination';
import { Button } from '@/components/ui/button';
import { listPendingApprovals } from '@/features/approvals/server';
import { requirePermission } from '@/lib/auth/authorize';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Approvals' };

const PAGE_SIZE = 20;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const STATUS_STYLES: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-800',
  PARTIALLY_APPROVED: 'bg-sky-100 text-sky-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  REJECTED: 'bg-red-100 text-red-800',
  EXPIRED: 'bg-stone-200 text-stone-700',
  APPLYING: 'bg-sky-100 text-sky-800',
  APPLIED: 'bg-emerald-100 text-emerald-800',
  PARTIALLY_APPLIED: 'bg-amber-100 text-amber-800',
  FAILED: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-stone-200 text-stone-700',
};

export function approvalStatusClass(status: string): string {
  return cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[status] ?? 'bg-muted text-muted-foreground');
}

/**
 * Approval queue: pending agent/application proposals awaiting a human
 * decision. Filter by status/action; open a reference to preview exactly
 * what will change before deciding.
 */
export default async function ApprovalsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePermission('approvals.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const page = Math.max(1, Number(first('page') || 1));
  const status = first('status') || null;
  const actionType = first('actionType') || null;

  const STATUSES = ['PENDING', 'PARTIALLY_APPROVED', 'APPROVED', 'REJECTED', 'EXPIRED', 'APPLYING', 'APPLIED', 'PARTIALLY_APPLIED', 'FAILED', 'CANCELLED'] as const;
  const result = await listPendingApprovals(user, {
    status: (STATUSES as readonly string[]).includes(status ?? '') ? (status as (typeof STATUSES)[number]) : null,
    actionType,
    page,
    pageSize: PAGE_SIZE,
  });

  const makeHref = (targetPage: number) => {
    const query = new URLSearchParams();
    if (status) query.set('status', status);
    if (actionType) query.set('actionType', actionType);
    query.set('page', String(targetPage));
    return `/approvals?${query.toString()}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Approvals"
        description="Proposals from the AI agent and applications. Nothing here has changed the business until an item is approved and executed."
      />

      <form method="get" className="flex flex-wrap items-end gap-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Status</span>
          <select name="status" defaultValue={status ?? ''} className="block h-9 rounded-md border bg-background px-2">
            <option value="">Pending queue</option>
            <option value="PENDING">Pending</option>
            <option value="PARTIALLY_APPROVED">Partially approved</option>
            <option value="APPROVED">Approved</option>
            <option value="APPLIED">Applied</option>
            <option value="PARTIALLY_APPLIED">Partially applied</option>
            <option value="FAILED">Failed</option>
            <option value="REJECTED">Rejected</option>
            <option value="EXPIRED">Expired</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Action</span>
          <select name="actionType" defaultValue={actionType ?? ''} className="block h-9 rounded-md border bg-background px-2">
            <option value="">All actions</option>
            <option value="product.update_content">Product content</option>
            <option value="product.update_media">Product media</option>
          </select>
        </label>
        <Button type="submit" variant="outline">
          Filter
        </Button>
      </form>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b bg-muted/40">
              <th className="px-4 py-2 font-medium">Reference</th>
              <th className="px-4 py-2 font-medium">Action</th>
              <th className="px-4 py-2 font-medium">Source</th>
              <th className="px-4 py-2 font-medium">Requested by</th>
              <th className="px-4 py-2 font-medium">Items</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Expires</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row) => (
              <tr key={row.id} className="border-b last:border-0">
                <td className="px-4 py-2">
                  <Link href={`/approvals/${row.reference}`} className="font-mono font-medium text-primary hover:underline">
                    {row.reference}
                  </Link>
                </td>
                <td className="px-4 py-2">{row.actionType}</td>
                <td className="px-4 py-2">{row.source}</td>
                <td className="px-4 py-2">{row.requestedByLabel ?? row.requestedById}</td>
                <td className="px-4 py-2">
                  {row.itemCounts.total} total · {row.itemCounts.pending} pending · {row.itemCounts.approved} approved · {row.itemCounts.applied} applied
                </td>
                <td className="px-4 py-2">
                  <span className={approvalStatusClass(row.status)}>{row.status}</span>
                </td>
                <td className="px-4 py-2 text-muted-foreground">{new Date(row.expiresAt).toLocaleString()}</td>
              </tr>
            ))}
            {result.rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                  No approval requests match.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <Pagination page={result.page} pageSize={result.pageSize} total={result.total} makeHref={makeHref} />
    </div>
  );
}
