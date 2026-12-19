import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CourierSettings } from '@/features/courier/ui/components//courier-settings';
import { DemoSimulator } from '@/features/courier/ui/components//demo-simulator';
import { CourierEventList } from '@/features/courier/ui/components//courier-event-list';
import { demoParcelsAwaitingEvent, getCourierSettings, recentCourierEvents } from '@/features/courier/service';

export const metadata: Metadata = { title: 'Courier settings' };

export default async function CourierSettingsPage() {
  const user = await requirePermission('settings.manage');
  if (!user.isAdministrator) await requirePermission('settings.manage');
  const [settings, parcels, events] = await Promise.all([getCourierSettings(user), demoParcelsAwaitingEvent(), recentCourierEvents()]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Courier settings"
        description="Configure registered courier integrations, test their connections, review authenticated webhook events, and reconcile statements through Payments."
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
        providers={settings.providers.map((entry) => ({ provider: entry.provider, account: entry.account, configured: entry.configured, effective: entry.effective, isActive: entry.isActive, isDefault: entry.isDefault, webhookConfigured: entry.webhookConfigured, supportsPayments: entry.supportsPayments }))}
        effective={settings.effective}
        demoAllowed={settings.demoAllowed}
        webhookPath={settings.webhookPath}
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
              ...event,
              receivedAt: event.receivedAt.toISOString(),
              processedAt: event.processedAt?.toISOString() ?? null,
            }))}
          />
        </CardContent>
      </Card>
    </div>
  );
}
