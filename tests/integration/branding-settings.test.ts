import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createUserContext, resetDatabase } from '../helpers/factories';
import { getDashboardBranding, getSettings, DEFAULT_SETTINGS } from '@/lib/settings';
import { FALLBACK_BUSINESS_NAME } from '@/lib/branding';
import { saveGeneralSettings } from '@/features/settings/application/commands';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;

beforeAll(async () => {
  prisma = createTestClient();
  admin = await createUserContext(prisma, { isSuperAdmin: true });
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

describe('dashboard branding settings persistence', () => {
  it('resolves the neutral fallback when no settings exist', async () => {
    expect(DEFAULT_SETTINGS.general.businessName).toBe('');
    const branding = await getDashboardBranding();
    expect(branding.name).toBe(FALLBACK_BUSINESS_NAME);
    expect(branding.logoUrl).toBe('');
    expect(branding.iconUrl).toBe('');
    expect(branding.subtitle).toBe('');
  });

  it('loads a legacy general row that predates the icon/subtitle fields', async () => {
    await prisma.appSetting.create({
      data: {
        key: 'general',
        value: {
          businessName: 'Legacy Traders',
          address: 'Old Road',
          phone: '',
          email: '',
          logoUrl: '/api/uploads/legacy-logo.png',
          dateFormat: 'DD MMM YYYY',
          timeFormat: '12h',
          numberFormat: 'en-IN',
        },
      },
    });

    const settings = await getSettings();
    expect(settings.general.businessName).toBe('Legacy Traders');
    expect(settings.general.logoUrl).toBe('/api/uploads/legacy-logo.png');
    expect(settings.general.dashboardIconUrl).toBe('');
    expect(settings.general.dashboardSubtitle).toBe('');

    const branding = await getDashboardBranding();
    expect(branding.name).toBe('Legacy Traders');
    expect(branding.iconUrl).toBe('');
  });

  it('persists a saved identity through the settings command', async () => {
    const base = DEFAULT_SETTINGS.general;
    await saveGeneralSettings(admin, {
      general: {
        ...base,
        businessName: 'Tasnim Traders',
        logoUrl: '/api/uploads/logo.png',
        dashboardIconUrl: '/api/uploads/icon.png',
        dashboardSubtitle: 'Wholesale',
      },
      inventory: DEFAULT_SETTINGS.inventory,
      finance: DEFAULT_SETTINGS.finance,
    });

    const branding = await getDashboardBranding();
    expect(branding).toEqual({
      name: 'Tasnim Traders',
      subtitle: 'Wholesale',
      logoUrl: '/api/uploads/logo.png',
      iconUrl: '/api/uploads/icon.png',
    });
  });

  it('clearing the logo restores the neutral fallback identity', async () => {
    const base = DEFAULT_SETTINGS.general;
    await saveGeneralSettings(admin, {
      general: { ...base, businessName: 'Tasnim Traders', logoUrl: '/api/uploads/logo.png' },
      inventory: DEFAULT_SETTINGS.inventory,
      finance: DEFAULT_SETTINGS.finance,
    });
    await saveGeneralSettings(admin, {
      general: { ...base, businessName: 'Tasnim Traders', logoUrl: '', dashboardIconUrl: '' },
      inventory: DEFAULT_SETTINGS.inventory,
      finance: DEFAULT_SETTINGS.finance,
    });

    const branding = await getDashboardBranding();
    expect(branding.logoUrl).toBe('');
    expect(branding.iconUrl).toBe('');
    expect(branding.name).toBe('Tasnim Traders');
  });
});
