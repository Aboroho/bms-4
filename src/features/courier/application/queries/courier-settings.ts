import 'server-only';
import type { CourierAccount } from '@prisma/client';
import { prisma } from '@/lib/db';
import { courierConfigurationSummary, resolveCourierForOrder } from '@/integrations/courier';
import { isCourierDemoAllowed } from '@/integrations/courier/demo';

import { COURIER_WEBHOOK_ENDPOINT_PREFIX } from '@/features/courier/application/workflows/courier-webhook-requests';
import { courierWebhookEndpointView } from '@/features/courier/infrastructure/webhook-endpoint';
import { type SessionUser } from '@/lib/auth/session';

export type CourierSettingsView = Awaited<ReturnType<typeof courierConfigurationSummary>>;

export async function getCourierSettings(user: SessionUser, storeId: string) {
  const summary = await courierConfigurationSummary(storeId);
  const resolved = await resolveCourierForOrder(undefined, storeId);
  return {
    paymentSupport: Object.fromEntries(summary.map((entry) => [entry.provider.id, entry.supportsPayments])),
    providers: summary.map((entry) => ({
      ...entry,
      account: entry.account
        ? {
            provider: entry.account.provider,
            isActive: entry.account.isActive,
            isDefault: entry.account.isDefault,
            apiKey: entry.account.apiKey ? '••••••••' : null,
            secretKey: entry.account.secretKey ? '••••••••' : null,
            baseUrl: entry.provider.credentialFields.some((field) => field.key === 'baseUrl' && field.secret)
              ? (entry.account.baseUrl ? '••••••••' : null)
              : entry.account.baseUrl,
            webhookUrl: entry.account.webhookUrl,
            webhookSecret: entry.account.webhookSecret ? '••••••••' : null,
            fields: Object.fromEntries(entry.provider.credentialFields.map((field) => {
              const value = storedCourierField(entry.account, field.key);
              return [field.key, field.secret || LEGACY_SECRET_FIELDS.has(field.key) ? (value ? '••••••••' : null) : value];
            })),
          }
        : null,
    })),
    demoAllowed: isCourierDemoAllowed(),
    effective: resolved ? { provider: resolved.provider.info.id, name: resolved.provider.info.name, source: resolved.source } : null,
    webhookPath: COURIER_WEBHOOK_ENDPOINT_PREFIX,
    webhookEndpoint: courierWebhookEndpointView(summary.map((entry) => entry.provider.id)),
    canManage: user.isSuperAdmin,
  };
}

export async function courierAccountsRaw(storeId?: string | null): Promise<CourierAccount[]> {
  return prisma.courierAccount.findMany({ where: storeId ? { storeId } : {}, orderBy: { provider: 'asc' } });
}

export const LEGACY_SECRET_FIELDS = new Set(['apiKey', 'secretKey', 'webhookSecret']);

export function storedCourierField(row: Partial<CourierAccount> | null | undefined, key: string): string | null {
  if (!row) return null;
  if (key === 'apiKey' || key === 'secretKey' || key === 'baseUrl' || key === 'webhookSecret' || key === 'paymentApiPath') {
    return row[key] ?? null;
  }
  const value = row.providerFields;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : null;
}
