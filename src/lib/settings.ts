import 'server-only';

import { cache } from 'react';
import { prisma } from '@/lib/db';

/**
 * Application settings live in AppSetting as JSON documents keyed by section.
 * Defaults are defined here so the app works before an administrator saves
 * anything. BDT and Asia/Dhaka are fixed by the business rules.
 */
export type GeneralSettings = {
  businessName: string;
  address: string;
  phone: string;
  email: string;
  logoUrl: string;
  dateFormat: 'DD MMM YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';
  timeFormat: '12h' | '24h';
  numberFormat: 'en-IN' | 'en-US';
};

export type InventorySettings = {
  lowStockThreshold: number;
  adjustmentReasons: string[];
};

export type FinanceSettings = {
  orderAttentionHours: number;
  refundMethods: string[];
  refundReasons: string[];
  defaultDeliveryCharge: string;
};

export type SettingsMap = {
  general: GeneralSettings;
  inventory: InventorySettings;
  finance: FinanceSettings;
};

export const DEFAULT_SETTINGS: SettingsMap = {
  general: {
    businessName: 'Shoes & Bags',
    address: '',
    phone: '',
    email: '',
    logoUrl: '',
    dateFormat: 'DD MMM YYYY',
    timeFormat: '12h',
    numberFormat: 'en-IN',
  },
  inventory: {
    lowStockThreshold: 5,
    adjustmentReasons: [
      'Stock count correction',
      'Lost',
      'Found',
      'Sample or gift',
      'Write-off damaged',
      'Other',
    ],
  },
  finance: {
    orderAttentionHours: 24,
    refundMethods: ['Cash', 'bKash', 'Nagad', 'Bank transfer', 'Other'],
    refundReasons: ['Returned item', 'Price adjustment', 'Exchange settlement', 'Other'],
    defaultDeliveryCharge: '0.00',
  },
};

export const getSettings = cache(async (): Promise<SettingsMap> => {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: Object.keys(DEFAULT_SETTINGS) } } });
  const result = { ...DEFAULT_SETTINGS } as SettingsMap;
  for (const row of rows) {
    if (row.key in result) {
      const defaults = DEFAULT_SETTINGS[row.key as keyof SettingsMap];
      Object.assign(result[row.key as keyof SettingsMap] as object, defaults, row.value as object);
    }
  }
  return result;
});

export async function saveSettings<K extends keyof SettingsMap>(key: K, value: SettingsMap[K]): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: value as object },
    update: { value: value as object },
  });
}
