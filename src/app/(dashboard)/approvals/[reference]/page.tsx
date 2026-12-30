import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { getApprovalHistory, getApprovalRequest } from '@/features/approvals/server';
import { ApprovalActions } from '@/features/approvals/ui/components/approval-actions';
import { ApprovalItemPreview } from '@/features/approvals/ui/components/approval-preview';
import { requirePermission } from '@/lib/auth/authorize';
import { approvalStatusClass } from '../page';

export const metadata: Metadata = { title: 'Approval request' };

type Params = Promise<{ reference: string }>;

/**
 * One approval request: exact current-vs-proposed previews per item, the
 * decision/execution controls the current user may use, and the append-only
 * audit history. Decisions are bound to the immutable proposal hash — any
 * change to the underlying product after proposal fails safely at execution.
 */
export default async function ApprovalDetailPage({ params }: { params: Params }) {
  const user = await requirePermission('approvals.view');
  const { reference } = await params;

  let view;
  try {
    view = await getApprovalRequest(user, reference);
  } catch {
    notFound();
  }
  const history = await getApprovalHistory(user, view.reference);

  return (
    <div className="space-y-6">
      <PageHeader
        title={view.reference}
        description="Review the exact proposal, then decide. Approving does not change the business until items are executed."
        breadcrumbs={[{ label: 'Approvals', href: '/approvals' }, { label: view.reference }]}
      />

      <div className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-3">
        <p>
          <span className="text-muted-foreground">Status: </span>
          <span className={approvalStatusClass(view.status)}>{view.status}</span>
        </p>
        <p>
          <span className="text-muted-foreground">Action: </span>
          {view.actionType} <span className="text-muted-foreground">({view.feature} · {view.source})</span>
        </p>
        <p>
          <span className="text-muted-foreground">Requested by: </span>
          {view.requestedByLabel ?? view.requestedById}
        </p>
        <p>
          <span className="text-muted-foreground">Created: </span>
          {new Date(view.createdAt).toLocaleString()}
        </p>
        <p>
          <span className="text-muted-foreground">Expires: </span>
          {new Date(view.expiresAt).toLocaleString()}
        </p>
        <p>
          <span className="text-muted-foreground">Items: </span>
          {view.itemCounts.total} total · {view.itemCounts.pending} pending · {view.itemCounts.approved} approved · {view.itemCounts.applied} applied
        </p>
      </div>

      <section className="space-y-4">
        <h2 className="text-base font-semibold">Proposed changes</h2>
        {view.items.map((item) => (
          <article key={item.id} className="space-y-3 rounded-lg border p-4">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{item.title ?? item.actionType}</h3>
              <span className={approvalStatusClass(item.status)}>{item.status}</span>
            </header>
            <ApprovalItemPreview item={item} />
            {item.failureCode ? (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
                {item.failureCode}: {item.failureReason ?? 'Execution failed.'}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Expected product version {item.expectedVersion ?? '—'}
              {item.decidedAt ? ` · decided ${new Date(item.decidedAt).toLocaleString()}` : ''}
              {item.appliedAt ? ` · applied ${new Date(item.appliedAt).toLocaleString()}` : ''}
            </p>
            {item.status === 'APPLYING' ? (
              item.executionLeaseExpiresAt && new Date(item.executionLeaseExpiresAt).getTime() <= Date.now() ? (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  Execution attempt {item.executionAttempts} was interrupted and its lease has expired. Applying again
                  recovers it safely when the product is provably untouched; otherwise it is flagged
                  EXECUTION_UNCERTAIN for your verification. You can also run recovery from the approvals queue.
                </p>
              ) : (
                <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800">
                  Execution attempt {item.executionAttempts} is in progress.
                </p>
              )
            ) : null}
          </article>
        ))}
      </section>

      <section>
        <ApprovalActions view={view} />
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold">History</h2>
        <ol className="space-y-1 rounded-lg border p-4 text-sm">
          {history.events.map((event) => (
            <li key={event.id} className="flex flex-wrap gap-x-3 gap-y-0.5">
              <span className="text-muted-foreground">{new Date(event.createdAt).toLocaleString()}</span>
              <span className="font-medium">{event.type}</span>
              <span className="text-muted-foreground">
                {event.actorType}
                {event.actorId ? ` · ${event.actorId.slice(0, 8)}…` : ''}
              </span>
            </li>
          ))}
          {history.events.length === 0 ? <li className="text-muted-foreground">No events recorded.</li> : null}
        </ol>
      </section>
    </div>
  );
}
