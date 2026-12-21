'use client';

import { AlertTriangle, BookOpen } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { CopyButton } from '@/components/shared/copy-button';
import {
  SHARED_WEBHOOK_GUIDE_SECTIONS,
  webhookGuideFor,
} from '@/features/courier/ui/webhook-guide-content';

/**
 * Provider-specific webhook documentation.
 *
 * This documents what the application actually implements for the provider:
 * the headers it checks, the payload shapes its adapter parses, what each
 * notification changes, and the status table used for normalisation.
 */
export function CourierWebhookGuide({
  open,
  onOpenChange,
  providerId,
  providerName,
  endpointUrl,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerId: string;
  providerName: string;
  endpointUrl: string | null;
}) {
  const guide = webhookGuideFor(providerId);
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={<span className="flex items-center gap-2"><BookOpen className="size-4 shrink-0" aria-hidden /> {guide?.title ?? `${providerName} webhook guide`}</span>}
      description={guide?.summary ?? 'Generic webhook behaviour for this provider.'}
      maxWidth="max-w-3xl"
      mobileDefaultHeight={0.85}
    >
      <div className="space-y-5 pb-4 text-sm">
        <section className="space-y-1.5 rounded-lg border bg-muted/30 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Endpoint</p>
          {endpointUrl ? (
            <p className="flex flex-wrap items-center gap-2 break-all font-mono text-xs">
              <span className="min-w-0 break-all">{endpointUrl}</span>
              <CopyButton value={endpointUrl} label="Webhook endpoint" />
            </p>
          ) : (
            <p className="flex items-start gap-2 text-xs text-warning-foreground">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              No public base URL is configured, so this provider cannot be given a working address yet.
            </p>
          )}
        </section>

        {guide ? (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Request headers</h3>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[32rem] text-left text-xs">
                  <thead className="bg-muted/50">
                    <tr>
                      <th scope="col" className="px-2 py-1.5 font-medium">Header</th>
                      <th scope="col" className="px-2 py-1.5 font-medium">Required</th>
                      <th scope="col" className="px-2 py-1.5 font-medium">What the app does</th>
                    </tr>
                  </thead>
                  <tbody>
                    {guide.headers.map((header) => (
                      <tr key={header.header} className="border-t align-top">
                        <td className="px-2 py-1.5 break-all font-mono">{header.header}</td>
                        <td className="px-2 py-1.5">{header.required ? <Badge variant="warning">Required</Badge> : <Badge variant="muted">Optional</Badge>}</td>
                        <td className="px-2 py-1.5">{header.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="space-y-1.5">
              <h3 className="text-sm font-semibold">Acknowledgement and retries</h3>
              <ul className="list-disc space-y-1 pl-5 text-xs">
                {guide.acknowledgement.map((line) => <li key={line}>{line}</li>)}
              </ul>
            </section>

            {guide.notifications.map((notification) => (
              <section key={notification.type} className="space-y-2">
                <h3 className="text-sm font-semibold">Notification: <span className="font-mono text-xs">{notification.type}</span></h3>
                <div className="grid gap-1 text-xs sm:grid-cols-2">
                  <p><span className="font-medium">Required:</span> <span className="font-mono">{notification.required.join(', ')}</span></p>
                  <p><span className="font-medium">Optional:</span> <span className="font-mono">{notification.optional.join(', ') || '—'}</span></p>
                </div>
                <p className="text-xs text-muted-foreground">{notification.effect}</p>
                <pre className="max-h-64 overflow-auto rounded-lg bg-muted/50 p-2 text-[11px] leading-relaxed">{notification.example}</pre>
              </section>
            ))}

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Status reference</h3>
              <p className="text-xs text-muted-foreground">
                Approval-pending, hold, exceptional, lost, damaged and unrecognised statuses are never read as a
                confirmed delivery, cancellation or return. The raw status is always kept.
              </p>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[36rem] text-left text-xs">
                  <thead className="bg-muted/50">
                    <tr>
                      <th scope="col" className="px-2 py-1.5 font-medium">Provider status</th>
                      <th scope="col" className="px-2 py-1.5 font-medium">Normalised</th>
                      <th scope="col" className="px-2 py-1.5 font-medium">Effect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {guide.statuses.map((row) => (
                      <tr key={row.raw} className="border-t align-top">
                        <td className="px-2 py-1.5 break-all font-mono">{row.raw}</td>
                        <td className="px-2 py-1.5 whitespace-nowrap">
                          <span className="font-mono">{row.normalized}</span>
                          <span className="block text-[11px] text-muted-foreground">{row.courierStatus}</span>
                        </td>
                        <td className="px-2 py-1.5">{row.effect}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {guide.limitations.length > 0 ? (
              <section className="space-y-1.5">
                <h3 className="text-sm font-semibold">Known limitations</h3>
                <ul className="list-disc space-y-1 pl-5 text-xs">
                  {guide.limitations.map((line) => <li key={line}>{line}</li>)}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}

        {SHARED_WEBHOOK_GUIDE_SECTIONS.map((section) => (
          <section key={section.title} className="space-y-1.5">
            <h3 className="text-sm font-semibold">{section.title}</h3>
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {section.bullets.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </ResponsiveDialog>
  );
}
