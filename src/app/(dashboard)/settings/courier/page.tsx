import type { Metadata } from 'next';
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CourierSettings } from '@/features/courier/components/courier-settings';
import { DemoSimulator } from '@/features/courier/components/demo-simulator';
import { demoParcelsAwaitingEvent, getCourierSettings, recentCourierEvents } from '@/features/courier/service';
import { formatDateTime } from '@/lib/dates';

export const metadata: Metadata = { title: 'Courier settings' };

export default async function CourierSettingsPage() {
  const user = await requirePermission('settings.manage');
  if (!user.isAdministrator) await requirePermission('settings.manage');
  const [settings, parcels, events] = await Promise.all([getCourierSettings(user), demoParcelsAwaitingEvent(), recentCourierEvents()]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Courier settings"
        description="API credentials per courier. Until a live courier is active, development builds simulate the whole booking and tracking journey."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Courier settings' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/settings/catalog', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />

      <CourierSettings
        providers={settings.providers.map((entry) => ({ provider: entry.provider, account: entry.account, configured: entry.configured, effective: entry.effective }))}
        effective={settings.effective}
        demoAllowed={settings.demoAllowed}
        webhookPath={settings.webhookPath}
        demoWebhookSecret={settings.demoWebhookSecret}
      />

            {settings.demoAllowed ? (
        <DemoSimulator
          parcels={parcels
            .filter((parcel): parcel is typeof parcel & { trackingCode: string } => Boolean(parcel.trackingCode))
            .map((parcel) => ({
              orderId: parcel.orderId,
              code: parcel.order.code,
              trackingCode: parcel.trackingCode,
              submittedAt: parcel.submittedAt.toISOString(),
              status: parcel.status,
              courierStatus: parcel.order.courierStatus,
            }))}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent courier events</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1.5">
          {events.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">No webhook events received yet.</p>
          ) : (
            events.map((event) => (
              <div key={event.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{event.provider}</Badge>
                  {event.order ? (
                    <Link href={`/orders/${event.order.id}`} className="font-mono underline-offset-2 hover:underline">
                      {event.order.code}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">unmatched parcel</span>
                  )}
                  {event.normalizedStatus ? <Badge variant="muted">{event.normalizedStatus}</Badge> : null}
                  {event.processed ? null : <Badge variant="warning">unprocessed</Badge>}
                </div>
                <span className="text-muted-foreground">{formatDateTime(event.receivedAt)}</span>
                <span className="w-full text-muted-foreground sm:w-auto">{event.processingResult}</span>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
