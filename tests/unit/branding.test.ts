import { describe, expect, it } from 'vitest';

import {
  FALLBACK_BUSINESS_NAME,
  brandingImageSrc,
  brandingInitials,
  brandingMonogramSvg,
  dashboardMetadata,
  resolveBranding,
} from '@/lib/branding';
import { generalSettingsSchema } from '@/features/settings/schemas/settings.schema';

describe('resolveBranding', () => {
  it('uses the configured business name, logo, icon and subtitle', () => {
    expect(
      resolveBranding({
        businessName: '  Tasnim Traders ',
        logoUrl: '/api/uploads/logo.png',
        dashboardIconUrl: '/api/uploads/icon.png',
        dashboardSubtitle: '  Store operations ',
      }),
    ).toEqual({
      name: 'Tasnim Traders',
      subtitle: 'Store operations',
      logoUrl: '/api/uploads/logo.png',
      iconUrl: '/api/uploads/icon.png',
    });
  });

  it('falls back to the neutral name when nothing is configured', () => {
    expect(resolveBranding({}).name).toBe(FALLBACK_BUSINESS_NAME);
    expect(resolveBranding({ businessName: '   ' }).name).toBe(FALLBACK_BUSINESS_NAME);
    expect(FALLBACK_BUSINESS_NAME).not.toContain('BMS');
  });

  it('loads older settings documents that lack the icon/subtitle fields', () => {
    const legacy = resolveBranding({ businessName: 'Tasnim', logoUrl: 'https://example.com/logo.png' });
    expect(legacy).toEqual({
      name: 'Tasnim',
      subtitle: '',
      logoUrl: 'https://example.com/logo.png',
      iconUrl: '',
    });
  });
});

describe('branding helpers', () => {
  it('derives monogram initials from the configured name only', () => {
    expect(brandingInitials({ name: 'Tasnim Traders' })).toBe('TT');
    expect(brandingInitials({ name: 'Tasnim' })).toBe('T');
    expect(brandingInitials({ name: FALLBACK_BUSINESS_NAME })).toBe('BD');
  });

  it('routes uploaded files through the public endpoint and leaves external URLs direct', () => {
    expect(brandingImageSrc('/api/uploads/logo.png', 'logo')).toBe('/api/branding/logo');
    expect(brandingImageSrc('/api/uploads/icon.png', 'icon')).toBe('/api/branding/icon');
    expect(brandingImageSrc('https://example.com/logo.png', 'logo')).toBe('https://example.com/logo.png');
  });

  it('builds dashboard metadata from the configured name', () => {
    const metadata = dashboardMetadata(resolveBranding({ businessName: 'Tasnim' }));
    expect(metadata.title).toEqual({ default: 'Tasnim', template: '%s · Tasnim' });
    expect(metadata.applicationName).toBe('Tasnim');
    expect(metadata.icons).toEqual({ icon: '/api/branding/icon' });
  });

  it('generates an escaped neutral monogram SVG', () => {
    const svg = brandingMonogramSvg({ name: 'A & B Traders' });
    expect(svg).toContain('<svg');
    expect(svg).toContain('A&amp;'); // initials are escaped, never raw markup
    expect(svg).not.toContain('BMS');
  });
});

describe('general settings branding fields', () => {
  const basePayload = {
    businessName: 'Tasnim Traders',
    dateFormat: 'DD MMM YYYY',
    timeFormat: '12h',
    numberFormat: 'en-IN',
    lowStockThreshold: 5,
    orderAttentionHours: 24,
    defaultDeliveryCharge: '0.00',
  };

  it('defaults the new optional fields for older saved payloads', () => {
    const parsed = generalSettingsSchema.parse(basePayload);
    expect(parsed.logoUrl).toBe('');
    expect(parsed.dashboardIconUrl).toBe('');
    expect(parsed.dashboardSubtitle).toBe('');
  });

  it('accepts uploaded-image paths and http(s) logo URLs', () => {
    const parsed = generalSettingsSchema.parse({
      ...basePayload,
      logoUrl: '/api/uploads/1717-ab12cd.png',
      dashboardIconUrl: 'https://example.com/icon.png',
      dashboardSubtitle: 'Store operations',
    });
    expect(parsed.logoUrl).toBe('/api/uploads/1717-ab12cd.png');
    expect(parsed.dashboardIconUrl).toBe('https://example.com/icon.png');
    expect(parsed.dashboardSubtitle).toBe('Store operations');
  });

  it.each([
    'javascript:alert(1)',
    'data:image/png;base64,iVBORw0KGgo=',
    '//evil.example.com/logo.png',
    '/uploads/logo.png',
    '/api/uploads/../secret.png',
    'ftp://example.com/logo.png',
  ])('rejects unsafe branding URL %s', (logoUrl) => {
    const result = generalSettingsSchema.safeParse({ ...basePayload, logoUrl });
    expect(result.success).toBe(false);
  });

  it('rejects unsafe compact-icon URLs too', () => {
    const result = generalSettingsSchema.safeParse({ ...basePayload, dashboardIconUrl: 'javascript:alert(1)' });
    expect(result.success).toBe(false);
  });
});
