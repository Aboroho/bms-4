import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import { priceTagSettingsSchema, PRICE_TAG_SETTINGS_KEY } from '@/features/pos/schemas/price-tag-settings.schema';
import { invoiceSettingsSchema, INVOICE_SETTINGS_KEY } from '@/features/pos/schemas/invoice-settings.schema';

type PriceTagSettings = z.infer<typeof priceTagSettingsSchema>;
type InvoiceSettings = z.infer<typeof invoiceSettingsSchema>;

/** Persists price-tag print settings and records the settings audit entry. */
export async function savePriceTagSettings(user: SessionUser, input: PriceTagSettings): Promise<{ saved: true }> {
  await prisma.appSetting.upsert({
    where: { key: PRICE_TAG_SETTINGS_KEY },
    create: { key: PRICE_TAG_SETTINGS_KEY, value: input },
    update: { value: input },
  });
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'PRICE_TAG_SETTINGS_UPDATED',
    entityType: 'AppSetting',
    entityRef: PRICE_TAG_SETTINGS_KEY,
    afterData: input as object,
  });
  return { saved: true };
}

/** Persists invoice layout settings and records the settings audit entry. */
export async function saveInvoiceSettings(user: SessionUser, input: InvoiceSettings): Promise<{ saved: true }> {
  await prisma.appSetting.upsert({
    where: { key: INVOICE_SETTINGS_KEY },
    create: { key: INVOICE_SETTINGS_KEY, value: input },
    update: { value: input },
  });
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'INVOICE_SETTINGS_UPDATED',
    entityType: 'AppSetting',
    entityRef: INVOICE_SETTINGS_KEY,
    afterData: {
      businessName: input.businessName,
      thermalPaperWidthMm: input.thermalPaperWidthMm,
      normalPaperSize: input.normalPaperSize,
      courierLabelWidthMm: input.courierLabelWidthMm,
      courierLabelHeightMm: input.courierLabelHeightMm,
    },
  });
  return { saved: true };
}
