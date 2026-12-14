import 'server-only';

import { prisma } from '@/lib/db';
import { courierConfigurationSummary, isCourierDemoAllowed } from '@/integrations/courier';

/**
 * Read model for the courier settings screen.
 *
 * Credentials are never sent to the browser: only whether a value exists, which
 * provider is effective, and the webhook path. The values themselves stay in the
 * database and are read server-side when a request is made.
 */
export type CourierProviderView = {
  provider: {
    id: string;
    name: string;
    docsUrl: string | null;
    description: string;
    credentialFields: Array<{ key: 'apiKey' | 'secretKey' | 'baseUrl'; label: string; hint?: string; secret?: boolean }>;
  };
  account: {
    provider: string;
    isActive: boolean;
    isDefault: boolean;
    apiKey: string | null;
    secretKey: string | null;
    baseUrl: string | null;
    webhookUrl: string | null;
    webhookSecret: string | null;
  } | null;
  configured: boolean;
  effective: boolean;
  isActive: boolean;
  isDefault: boolean;
  webhookConfigured: boolean;
};

export async function getCourierSettingsView(): Promise<{
  providers: CourierProviderView[];
  effective: { provider: string; name: string; source: string } | null;
  demoAllowed: boolean;
  webhookPath: string;
  demoWebhookSecret: string | null;
}> {
  const summary = await courierConfigurationSummary();
  const effective = summary.find((entry) => entry.effective) ?? null;

  return {
    providers: summary.map((entry) => ({
      provider: entry.provider,
      // Secrets are masked to a boolean-ish marker; the inputs stay blank and
      // are only written when staff types a new value.
      account: entry.account
        ? {
            provider: entry.account.provider,
            isActive: entry.account.isActive,
            isDefault: entry.account.isDefault,
            apiKey: entry.account.apiKey ? '••••••••' : null,
            secretKey: entry.account.secretKey ? '••••••••' : null,
            baseUrl: entry.account.baseUrl ?? null,
            webhookUrl: entry.account.webhookSecret ? '/api/courier/webhook/steadfast' : null,
            webhookSecret: entry.account.webhookSecret ? '••••••••' : null,
          }
        : null,
      configured: entry.configured,
      effective: entry.effective,
      isActive: entry.isActive,
      isDefault: entry.isDefault,
      webhookConfigured: entry.webhookConfigured,
    })),
    effective: effective
      ? { provider: effective.provider.id, name: effective.provider.name, source: 'settings' }
      : null,
    demoAllowed: isCourierDemoAllowed(),
    webhookPath: '/api/courier/webhook/steadfast',
    demoWebhookSecret: null,
  };
}

/** Bookings still waiting for the courier to move the parcel, for the demo console. */
export async function activeBookingsAwaitingEvent() {
  return prisma.courierBooking.findMany({
    where: {
      cancelledAt: null,
      trackingCode: { not: null },
      status: { in: ['BOOKED', 'IN_TRANSIT'] },
    },
    orderBy: { submittedAt: 'desc' },
    take: 25,
    select: {
      orderId: true,
      trackingCode: true,
      submittedAt: true,
      status: true,
      order: { select: { code: true, courierStatus: true } },
    },
  });
}

export async function recentCourierEvents(limit = 20) {
  return prisma.courierStatusEvent.findMany({
    orderBy: { receivedAt: 'desc' },
    take: limit,
    include: { order: { select: { id: true, code: true } } },
  });
}
