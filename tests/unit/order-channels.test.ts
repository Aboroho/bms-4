import { describe, expect, it } from 'vitest';
import { ORDER_CHANNELS, ORDER_CHANNEL_PERMISSIONS, preferredOrderChannel } from '@/features/orders/domain/channels';
import { dependencyRequirementsFor, permissionDefinition } from '@/lib/permissions';

/*
 * The channel-capability mapping is the one place the form, the page and the
 * create command agree on. These tests pin it: every supported channel has
 * exactly one STORE capability, and each capability requires `orders.create`
 * in the same store (the catalogue dependency that makes the grant effective
 * only alongside order creation).
 */
describe('order channel permissions', () => {
  it('covers exactly the four supported channels', () => {
    expect([...ORDER_CHANNELS].sort()).toEqual(['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE']);
    expect(Object.keys(ORDER_CHANNEL_PERMISSIONS).sort()).toEqual([...ORDER_CHANNELS].sort());
  });

  it('maps each channel to a distinct STORE permission grouped under Orders', () => {
    const keys = ORDER_CHANNELS.map((channel) => ORDER_CHANNEL_PERMISSIONS[channel]);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      const definition = permissionDefinition(key);
      expect(definition, key).toBeDefined();
      expect(definition!.scope).toBe('STORE');
      expect(definition!.group).toBe('Orders');
    }
  });

  it('requires orders.create in the same store for every channel capability', () => {
    for (const channel of ORDER_CHANNELS) {
      const key = ORDER_CHANNEL_PERMISSIONS[channel];
      const sameStorePrereqs = dependencyRequirementsFor(key).filter((requirement) => requirement.scope === 'SAME_STORE');
      expect(sameStorePrereqs.map((requirement) => requirement.key), key).toContain('orders.create');
    }
  });
});

describe('preferredOrderChannel', () => {
  it('returns null when nothing is authorised', () => {
    expect(preferredOrderChannel([])).toBeNull();
  });

  it('prefers Facebook when authorised (the historical form default)', () => {
    expect(preferredOrderChannel(['IN_STORE', 'FACEBOOK'])).toBe('FACEBOOK');
    expect(preferredOrderChannel(['FACEBOOK'])).toBe('FACEBOOK');
  });

  it('falls back to the first authorised channel otherwise', () => {
    expect(preferredOrderChannel(['OTHER', 'IN_STORE'])).toBe('OTHER');
    expect(preferredOrderChannel(['WEBSITE'])).toBe('WEBSITE');
  });
});
