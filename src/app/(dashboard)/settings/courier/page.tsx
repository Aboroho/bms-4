import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CourierSettings } from '@/features/courier/ui/components//courier-settings';
import { DemoSimulator } from '@/features/courier/ui/components//demo-simulator';
import { CourierWebhookHistory } from '@/features/courier/ui/components//courier-webhook-history';
import { requireActiveStorePermission, requirePermission } from '@/lib/auth/authorize';
import {
  canRevealCourierWebhookRaw,
  courierWebhookFilterOptions,
  demoParcelsAwaitingEvent,
  getCourierSettings,
  listCourierWebhookHistory,
} from '@/features/courier/server';

export const metadata: Metadata = { title: 'Courier settings' };

export default async function CourierSettingsPage() {
  const user = await requirePermission('courier.settings.view');
  const { storeId } = requireActiveStorePermission(user, 'courier.settings.view');
  const [settings, parcels, history, filterOptions] = await Promise.all([
    getCourierSettings(user, storeId),
    demoParcelsAwaitingEvent(),
    listCourierWebhookHistory({
      filters: { provider: null, result: null, authentication: null, eventType: null, query: null },
    }),
    courierWebhookFilterOptions(),
  ]);
  // Raw request material is a separate grant from ordinary settings access.
  const canRevealRaw = canRevealCourierWebhookRaw(user);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Courier settings"
        description="Configure registered courier integrations, copy the webhook address each provider should call, review every authenticated or rejected delivery, and reconcile statements through Payments."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Courier settings' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/order/delivery_charge', label: 'Delivery' },
          { href: '/catalogue/setting', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/printing', label: 'Printing' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />

      <CourierSettings
        providers={settings.providers.map((entry) => ({ provider: entry.provider, account: entry.account, configured: entry.configured, effective: entry.effective, isActive: entry.isActive, isDefault: entry.isDefault, webhookConfigured: entry.webhookConfigured, supportsPayments: entry.supportsPayments }))}
        effective={settings.effective}
        demoAllowed={settings.demoAllowed}
        webhook={settings.webhookEndpoint}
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
          <CardTitle className="text-base">Webhook delivery history</CardTitle>
          <CardDescription>
            Every request that reached the webhook endpoint, newest first — accepted, duplicated, unmatched,
            rejected or failed. One row per HTTP attempt; the logical event is linked inside.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CourierWebhookHistory
            initialRows={history.rows.map((row) => ({ ...row, receivedAt: row.receivedAt.toISOString() }))}
            initialCursor={history.nextCursor}
            canRevealRaw={canRevealRaw}
            options={filterOptions}
          />
        </CardContent>
      </Card>
    </div>
  );
}
