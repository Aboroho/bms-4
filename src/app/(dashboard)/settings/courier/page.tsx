import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CourierSettings } from '@/features/courier/components/courier-settings';
import { DemoSimulator } from '@/features/courier/components/demo-simulator';
import { CourierEventList } from '@/features/courier/components/courier-event-list';
import { activeBookingsAwaitingEvent, getCourierSettingsView, recentCourierEvents } from '@/features/courier/settings-queries';

export const metadata: Metadata = { title: 'Courier settings' };

export default async function CourierSettingsPage() {
  await requirePermission('courier.settings.manage');
  const [settings, parcels, events] = await Promise.all([
    getCourierSettingsView(),
    activeBookingsAwaitingEvent(),
    recentCourierEvents(),
  ]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Courier settings"
        description="Configure the Steadfast credentials server-side and review the courier events that have arrived. Courier status is tracked separately from order status and never changes it."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Courier settings' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/settings/catalog', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/price-tags', label: 'Price tags' },
          { href: '/settings/invoice', label: 'Invoice' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />

      <CourierSettings
        providers={settings.providers}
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
        <CardContent>
          <CourierEventList
            events={events.map((event) => ({
              id: event.id,
              provider: event.provider,
              // The event log predates the current column names; map to what the
              // list renders, keeping the keys the courier actually sent.
              providerEventId: event.eventKey,
              eventType: event.eventType ?? 'unknown',
              normalizedStatus: event.normalizedStatus,
              processingResult: event.processingResult,
              processed: event.processedAt !== null,
              signatureValid: event.signatureValid,
              receivedAt: event.receivedAt.toISOString(),
              processedAt: event.processedAt?.toISOString() ?? null,
              order: event.order,
              payload: event.payload,
            }))}
          />
        </CardContent>
      </Card>
    </div>
  );
}
