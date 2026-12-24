import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { dec } from '@/lib/money';
import { can } from '@/lib/auth/authorize';
import {
  calculateStoreDeliveryCharge,
  DeliveryConfigurationError,
  normalizeStoreDeliveryConfig,
  previewStoreDeliveryRates,
  type StoreDeliveryConfig,
  type StoreDeliveryQuote,
  type StoreDeliveryRate,
} from '@/features/store-delivery/domain/store-delivery.policy';

/** Anything that can read the two store tables inside or outside a transaction. */
export type StoreDeliveryDb = Pick<Tx, 'store'>;

export type StoreDeliveryGroupView = {
  id: string;
  name: string;
  priority: number;
  deliveryCharge: string;
  districts: string[];
  districtCount: number;
};

export type StoreDeliverySettingsView = {
  storeId: string;
  storeName: string;
  storeCode: string;
  storeType: 'STORE' | 'WAREHOUSE';
  isActive: boolean;
  defaultDeliveryCharge: string;
  groups: StoreDeliveryGroupView[];
  /** Storefronts that inherit these rates through EcommerceSiteConfig.orderStoreId. */
  ecommerceSites: Array<{ id: string; name: string; slug: string }>;
};

const configSelect = {
  id: true,
  name: true,
  isActive: true,
  defaultDeliveryCharge: true,
  deliveryChargeGroups: {
    orderBy: [{ priority: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      priority: true,
      deliveryCharge: true,
      districts: { orderBy: { district: 'asc' }, select: { district: true } },
    },
  },
} satisfies Prisma.StoreSelect;

type ConfigRow = {
  id: string;
  name: string;
  isActive: boolean;
  defaultDeliveryCharge: unknown;
  deliveryChargeGroups: Array<{
    id: string;
    name: string;
    priority: number;
    deliveryCharge: unknown;
    districts: Array<{ district: string }>;
  }>;
};

export function toStoreDeliveryConfig(row: ConfigRow): StoreDeliveryConfig {
  return {
    storeId: row.id,
    storeName: row.name,
    isActive: row.isActive,
    defaultDeliveryCharge: dec(String(row.defaultDeliveryCharge)).toFixed(2),
    groups: row.deliveryChargeGroups.map((group) => ({
      id: group.id,
      name: group.name,
      priority: group.priority,
      deliveryCharge: dec(String(group.deliveryCharge)).toFixed(2),
      districts: group.districts.map((entry) => entry.district),
    })),
  };
}

/**
 * The store's current delivery configuration, read fresh (never cached) so a
 * rate change immediately applies to the next quote or order.
 */
export async function loadStoreDeliveryConfig(
  db: StoreDeliveryDb,
  storeId: string,
): Promise<StoreDeliveryConfig | null> {
  const row = await db.store.findUnique({ where: { id: storeId }, select: configSelect });
  return row ? toStoreDeliveryConfig(row) : null;
}

/** Throws a structured configuration error when the store cannot quote rates. */
export function requireActiveStoreConfig(
  config: StoreDeliveryConfig | null,
  reasonIfMissing: 'NO_ORDER_STORE' | 'STORE_NOT_ASSOCIATED',
): StoreDeliveryConfig {
  if (!config) {
    throw new DeliveryConfigurationError('The store that owns these delivery charges no longer exists.', reasonIfMissing);
  }
  if (!config.isActive) {
    throw new DeliveryConfigurationError('The store that owns these delivery charges is not active.', 'STORE_INACTIVE');
  }
  return config;
}

/** Server-side delivery charge for a store and district. */
export async function quoteStoreDeliveryCharge(
  db: StoreDeliveryDb,
  storeId: string,
  district?: string | null,
): Promise<StoreDeliveryQuote> {
  const config = requireActiveStoreConfig(await loadStoreDeliveryConfig(db, storeId), 'NO_ORDER_STORE');
  return calculateStoreDeliveryCharge(config, district);
}

/**
 * Delivery rules for the stores an order form can sell from — one query for the
 * whole form, so switching stores never issues a request per keystroke.
 */
export async function listStoreDeliveryConfigs(storeIds?: readonly string[]): Promise<StoreDeliveryConfig[]> {
  const stores = await prisma.store.findMany({
    // Deleted stores keep their configuration rows but never appear in the
    // settings list or in any store-scoped delivery selector.
    where: { deletedAt: null, ...(storeIds ? { id: { in: [...storeIds] } } : {}) },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    select: configSelect,
  });
  return stores.map(toStoreDeliveryConfig);
}

/** Settings read model: every store with its rules and the sites that inherit them. */
export async function listStoreDeliverySettings(): Promise<StoreDeliverySettingsView[]> {
  const [stores, sites] = await Promise.all([
    prisma.store.findMany({ where: { deletedAt: null }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }], select: { ...configSelect, code: true, type: true } }),
    prisma.ecommerceSite.findMany({
      where: { configuration: { orderStoreId: { not: null } } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true, configuration: { select: { orderStoreId: true } } },
    }),
  ]);
  return stores.map((store) => ({
    storeId: store.id,
    storeName: store.name,
    storeCode: store.code,
    storeType: store.type,
    isActive: store.isActive,
    defaultDeliveryCharge: dec(String(store.defaultDeliveryCharge)).toFixed(2),
    groups: store.deliveryChargeGroups.map((group) => ({
      id: group.id,
      name: group.name,
      priority: group.priority,
      deliveryCharge: dec(String(group.deliveryCharge)).toFixed(2),
      districts: group.districts.map((entry) => entry.district),
      districtCount: group.districts.length,
    })),
    ecommerceSites: sites
      .filter((site) => site.configuration?.orderStoreId === store.id)
      .map((site) => ({ id: site.id, name: site.name, slug: site.slug })),
  }));
}

export async function getStoreDeliverySettings(storeId: string): Promise<StoreDeliverySettingsView | null> {
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { ...configSelect, code: true, type: true } });
  if (!store) return null;
  const sites = await prisma.ecommerceSite.findMany({
    where: { configuration: { orderStoreId: storeId } },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, slug: true },
  });
  return {
    storeId: store.id,
    storeName: store.name,
    storeCode: store.code,
    storeType: store.type,
    isActive: store.isActive,
    defaultDeliveryCharge: dec(String(store.defaultDeliveryCharge)).toFixed(2),
    groups: store.deliveryChargeGroups.map((group) => ({
      id: group.id,
      name: group.name,
      priority: group.priority,
      deliveryCharge: dec(String(group.deliveryCharge)).toFixed(2),
      districts: group.districts.map((entry) => entry.district),
      districtCount: group.districts.length,
    })),
    ecommerceSites: sites,
  };
}

/** Every supported district at this store's current rates, using the checkout calculator. */
export async function previewStoreDeliveryRatesForStore(storeId: string): Promise<{
  storeId: string;
  defaultDeliveryCharge: string;
  rates: StoreDeliveryRate[];
}> {
  const config = await loadStoreDeliveryConfig(prisma, storeId);
  if (!config) throw new DeliveryConfigurationError('Choose an existing store.', 'NO_ORDER_STORE');
  const normalized = normalizeStoreDeliveryConfig(config);
  return {
    storeId,
    defaultDeliveryCharge: normalized.defaultDeliveryCharge,
    rates: previewStoreDeliveryRates(normalized),
  };
}
