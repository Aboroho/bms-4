import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/*
 * The Channel select on the create-order form is fed by the server with the
 * channels the current user may actually use at the selected store
 * (`authorizedChannelsByStore`). These tests render the real form with that
 * prop in its four shapes — one channel, several (with and without the
 * historical Facebook default), none — plus the legacy no-prop list, and
 * assert on what a person would see. Enforcement itself is server-side and
 * covered by the integration suite; this is about honest offering.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => '/orders/new',
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() }),
}));

vi.mock('@/features/orders/server/actions', () => ({
  createOrderAction: vi.fn(async () => ({ ok: true, data: { id: 'o1', code: 'ORD-1' } })),
  updateOrderAction: vi.fn(async () => ({ ok: true, data: { id: 'o1' } })),
}));

vi.mock('@/features/orders/server/picker.actions', () => ({
  orderPickerStockScopesAction: vi.fn(async () => ({ ok: true, data: {} })),
  orderCatalogueFilterOptionsAction: vi.fn(async () => ({ ok: true, data: { categories: [], brands: [] } })),
}));

vi.mock('@/features/customers/server/actions', () => ({
  pendingOrdersAction: async () => ({ ok: true, data: [] }),
  lookupCustomersAction: async () => ({ ok: true, data: [] }),
  searchCustomersAction: async () => ({ ok: true, data: [] }),
}));

vi.mock('@/features/returns/server/actions', () => ({
  createExchangeOrderAction: vi.fn(async () => ({ ok: true, data: { id: 'o1' } })),
}));

vi.mock('@/features/orders/ui/components//order-product-picker', () => ({
  OrderProductPicker: () => null,
}));

import { OrderForm } from '@/features/orders/ui/components//order-form';

const stores = [{ id: 'store-1', name: 'Main Store' }];

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  localStorage.clear();
});

function channelTrigger() {
  return screen.getByRole('combobox', { name: /channel/i });
}

describe('channel selection from server-authorised channels', () => {
  it('auto-selects and locks the only authorised channel', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" authorizedChannelsByStore={{ 'store-1': ['IN_STORE'] }} />);
    const trigger = channelTrigger();
    expect(trigger).toHaveTextContent(/in store/i);
    expect(trigger).toBeDisabled();
  });

  it('defaults to Facebook when it is authorised, and offers only authorised channels', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" authorizedChannelsByStore={{ 'store-1': ['FACEBOOK', 'OTHER'] }} />);
    const trigger = channelTrigger();
    expect(trigger).toHaveTextContent(/facebook/i);
    expect(trigger).not.toBeDisabled();
    await user.click(trigger);
    expect(await screen.findByRole('option', { name: /facebook/i })).toBeTruthy();
    expect(screen.getByRole('option', { name: /other/i })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /in store/i })).toBeNull();
    expect(screen.queryByRole('option', { name: /website/i })).toBeNull();
  });

  it('without Facebook, defaults to the first authorised channel and can switch to the rest', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" authorizedChannelsByStore={{ 'store-1': ['IN_STORE', 'OTHER', 'WEBSITE'] }} />);
    const trigger = channelTrigger();
    expect(trigger).toHaveTextContent(/in store/i);
    await user.click(trigger);
    expect(await screen.findByRole('option', { name: /website/i })).toBeTruthy();
    await user.click(screen.getByRole('option', { name: /other/i }));
    expect(trigger).toHaveTextContent(/other/i);
  });

  it('explains itself when no channel is authorised at the store', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" authorizedChannelsByStore={{ 'store-1': [] }} />);
    expect(screen.getByText(/no order channel enabled at this store/i)).toBeTruthy();
    expect(channelTrigger()).toHaveTextContent(/no channel available/i);
  });

  it('keeps the legacy manual list (no Website) when the server sends no channel map', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const trigger = channelTrigger();
    expect(trigger).toHaveTextContent(/facebook/i);
    await user.click(trigger);
    expect(await screen.findByRole('option', { name: /facebook/i })).toBeTruthy();
    expect(screen.getByRole('option', { name: /in store/i })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /website/i })).toBeNull();
  });
});
