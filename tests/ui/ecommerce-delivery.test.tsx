import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  previewRates: vi.fn(),
  updateSite: vi.fn(),
  router: { push: vi.fn(), refresh: vi.fn() },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/ecommerce/server/actions', () => ({
  correctEcommerceOrderSiteAttributionAction: vi.fn(),
  createEcommerceSiteAction: vi.fn(),
  issueEcommerceCredentialAction: vi.fn(),
  issueEcommerceFeedTokenAction: vi.fn(),
  issueEcommercePublicTrackingTokenAction: vi.fn(),
  previewEcommerceDeliveryRatesAction: mocks.previewRates,
  previewEcommerceTrackingMappingAction: vi.fn(),
  retryEcommerceTrackingAction: vi.fn(),
  retryEcommerceTrackingEventAction: vi.fn(),
  revokeEcommerceCredentialAction: vi.fn(),
  testEcommerceBkashCredentialsAction: vi.fn(),
  testEcommerceTrackingProviderAction: vi.fn(),
  updateEcommercePaymentSettingsAction: vi.fn(),
  updateEcommerceTrackingSettingsAction: vi.fn(),
  updateEcommerceProductsAction: vi.fn(),
  updateEcommerceSiteAction: mocks.updateSite,
  updateEcommerceStoresAction: vi.fn(),
}));

import { EcommerceDeliverySettingsForm } from '@/features/ecommerce/ui/components//site-settings-forms';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.previewRates.mockReset();
  mocks.updateSite.mockReset();
});

const site = {
  id: 'site-1', name: 'Main shop', slug: 'main-shop', publicBaseUrl: null, isActive: true,
  configuration: {
    orderStoreId: null, allowLowStockOrders: true, currency: 'BDT', codEnabled: true,
    guestCheckoutEnabled: true, defaultDeliveryCharge: '100.00', freeShippingThreshold: '500.00',
    shippingRules: { defaultCharge: '90.00', districtCharges: { Dhaka: '70.00' }, freeShippingThreshold: '500.00' },
    catalogMode: 'ALL_ACTIVE' as const, metaFeedEnabled: false, metaFeedTitle: null, metaFeedDescription: null,
    trackingWebhookUrl: null, trackingWebhookSecretConfigured: false, metaFeedTokenConfigured: false,
  },
  stores: [], credentials: [], counts: { orders: 0, products: 0, trackingLogs: 0 },
};

describe('Ecommerce delivery-rate preview', () => {
  it('shows server-calculated effective rates for the chosen subtotal', async () => {
    const user = userEvent.setup();
    mocks.previewRates.mockResolvedValue({ ok: true, data: {
      subtotal: '1000.00', currency: 'BDT', rates: [
        { district: 'Dhaka', deliveryCharge: '70.00', rateSource: 'DISTRICT_RATE' },
        { district: 'Rangpur', deliveryCharge: '90.00', rateSource: 'DEFAULT_RATE' },
      ],
    } });
    render(<EcommerceDeliverySettingsForm site={site} />);

    await user.click(screen.getByRole('button', { name: 'Preview all district rates' }));

    await waitFor(() => expect(mocks.previewRates).toHaveBeenCalledWith({
      defaultDeliveryCharge: '90.00',
      freeShippingThreshold: '500.00',
      shippingRules: { defaultCharge: '90.00', districtCharges: { Dhaka: '70.00' }, deliveryChargeTemplates: [], freeShippingThreshold: '500.00' },
      subtotal: '1000.00',
    }));
    expect(await screen.findByText('Effective charges at a BDT 1000.00 subtotal. This is a preview only; checkout recalculates from the saved server settings.')).toBeInTheDocument();
    expect(screen.getByText('Dhaka')).toBeInTheDocument();
    expect(screen.getByText('Rangpur')).toBeInTheDocument();
    expect(screen.getByText('Legacy district rate')).toBeInTheDocument();
  });

  it('sends priority templates to the preview action and identifies the winning rule', async () => {
    const user = userEvent.setup();
    const templateSite = {
      ...site,
      configuration: {
        ...site.configuration,
        shippingRules: {
          ...site.configuration.shippingRules,
          deliveryChargeTemplates: [{ name: 'Dhaka Metro', priority: 100, districts: ['Dhaka', 'Gazipur'], deliveryCharge: '60.00' }],
        },
      },
    };
    mocks.previewRates.mockResolvedValue({ ok: true, data: {
      subtotal: '1000.00', currency: 'BDT', rates: [
        { district: 'Dhaka', deliveryCharge: '60.00', rateSource: 'TEMPLATE_RATE', templateName: 'Dhaka Metro', templatePriority: 100 },
        { district: 'Rangpur', deliveryCharge: '90.00', rateSource: 'DEFAULT_RATE' },
      ],
    } });
    render(<EcommerceDeliverySettingsForm site={templateSite} />);

    await user.click(screen.getByRole('button', { name: 'Preview all district rates' }));

    await waitFor(() => expect(mocks.previewRates).toHaveBeenCalledWith(expect.objectContaining({
      shippingRules: expect.objectContaining({
        deliveryChargeTemplates: [{ name: 'Dhaka Metro', priority: 100, districts: ['Dhaka', 'Gazipur'], deliveryCharge: '60.00' }],
      }),
    })));
    expect(await screen.findByText('Template: Dhaka Metro (priority 100)')).toBeInTheDocument();
    expect(screen.getByText('Default rate')).toBeInTheDocument();
  });
});
