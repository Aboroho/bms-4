import { canonicalDistrict, DISTRICTS } from '@/lib/geo/bd-locations';
import { dec, type DecimalValue } from '@/lib/money';
import { DomainError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';

/**
 * Delivery-charge policy owned by a physical store.
 *
 * The store is the single source of truth: one default charge plus any number of
 * named district groups, each with its own amount and priority. Normal order
 * entry and Ecommerce checkout both call `calculateStoreDeliveryCharge`, so a
 * storefront can never quote a different amount than the counter would.
 *
 * This module is deliberately pure — no Prisma, no React and no I/O — so the
 * same rules run in a server transaction, an API route and a unit test.
 */

export type StoreDeliveryGroup = {
  id: string;
  name: string;
  /** Higher numbers win. Unique per store. */
  priority: number;
  /** Decimal string, two places. */
  deliveryCharge: string;
  /** Official district spellings assigned to this group. */
  districts: string[];
};

export type StoreDeliveryConfig = {
  storeId: string;
  storeName: string;
  /** Active stores can be quoted; an inactive one is a configuration problem. */
  isActive: boolean;
  defaultDeliveryCharge: string;
  groups: StoreDeliveryGroup[];
};

export type DeliveryChargeRateSource = 'GROUP' | 'DEFAULT';

export type StoreDeliveryQuote = {
  storeId: string;
  /** Canonical district the quote was resolved for, when one was supplied. */
  district: string | null;
  deliveryCharge: string;
  source: DeliveryChargeRateSource;
  groupId: string | null;
  groupName: string | null;
  groupPriority: number | null;
};

export type StoreDeliveryRate = {
  district: string;
  deliveryCharge: string;
  source: DeliveryChargeRateSource;
  groupName: string | null;
  groupPriority: number | null;
};

/** Highest amount a single delivery charge or store default may hold. */
export const MAX_DELIVERY_CHARGE = '999999.99';
/** Groups per store; a district can only ever be assigned once per store. */
export const MAX_DELIVERY_GROUPS = 100;
export const MAX_DELIVERY_GROUP_DISTRICTS = 64;
export const MIN_DELIVERY_PRIORITY = 1;
export const MAX_DELIVERY_PRIORITY = 10000;

/**
 * Why a delivery quote could not be produced. The Ecommerce API returns this as
 * a structured `DELIVERY_CONFIGURATION` error instead of quietly falling back to
 * another store's rates.
 */
export type DeliveryConfigurationReason =
  | 'NO_ORDER_STORE'
  | 'STORE_INACTIVE'
  | 'STORE_NOT_ASSOCIATED'
  | 'INVALID_CONFIGURATION';

export class DeliveryConfigurationError extends DomainError {
  constructor(message: string, reason: DeliveryConfigurationReason, details?: Record<string, unknown>) {
    super(message, 'DELIVERY_CONFIGURATION', { details: { reason, ...details } });
    this.name = 'DeliveryConfigurationError';
  }
}

/**
 * Matching key for a district: the official spelling, lower-cased. Assignments
 * and lookups both use it, so "dhaka", " Dhaka " and "Dhaka" are one district.
 */
export function storeDistrictKey(district: string): string {
  return canonicalDistrict(district).trim().toLowerCase();
}

function moneyString(value: DecimalValue | null | undefined, label: string): string {
  let amount;
  try {
    amount = dec(value);
  } catch {
    throw new DeliveryConfigurationError(`The ${label} is not a valid amount.`, 'INVALID_CONFIGURATION');
  }
  if (amount.isNegative()) throw new DeliveryConfigurationError(`The ${label} cannot be negative.`, 'INVALID_CONFIGURATION');
  if (amount.greaterThan(dec(MAX_DELIVERY_CHARGE))) {
    throw new DeliveryConfigurationError(`The ${label} is above the maximum of ${MAX_DELIVERY_CHARGE}.`, 'INVALID_CONFIGURATION');
  }
  return amount.toFixed(2);
}

/**
 * Normalise a stored configuration into the shape the calculator trusts.
 *
 * Invalid amounts throw a configuration error (never a silent zero), and groups
 * without a usable priority or name are dropped rather than guessed at: an
 * operator has to fix them in the store settings.
 */
export function normalizeStoreDeliveryConfig(config: StoreDeliveryConfig): StoreDeliveryConfig {
  if (!config.storeId) throw new DeliveryConfigurationError('The store has no identity.', 'INVALID_CONFIGURATION');
  const groups = (config.groups ?? [])
    .filter((group) => Boolean(group?.id) && Number.isInteger(group.priority) && group.priority >= 0)
    .map((group) => ({
      id: group.id,
      name: group.name || 'Delivery group',
      priority: group.priority,
      deliveryCharge: moneyString(group.deliveryCharge, `charge for "${group.name}"`),
      districts: (group.districts ?? []).filter((district) => typeof district === 'string' && district.trim().length > 0),
    }));
  return {
    ...config,
    defaultDeliveryCharge: moneyString(config.defaultDeliveryCharge, 'default delivery charge'),
    groups,
  };
}

/**
 * The winning group for a district.
 *
 * Ordering is explicit and total (priority, then name, then id), so two groups
 * that somehow share a priority still resolve to the same answer every time.
 * Storage prevents that state — priorities and district assignments are unique
 * per store — but the calculator never depends on the caller having done so.
 */
export function matchingStoreDeliveryGroup(
  config: StoreDeliveryConfig,
  district: string | null | undefined,
): StoreDeliveryGroup | null {
  const key = district ? storeDistrictKey(district) : '';
  if (!key) return null;
  const matches = config.groups.filter((group) =>
    group.districts.some((assigned) => storeDistrictKey(assigned) === key),
  );
  if (matches.length === 0) return null;
  return [...matches].sort((a, b) =>
    b.priority - a.priority || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  )[0];
}

/**
 * Resolve the delivery charge for a district.
 *
 * 1. Find the groups assigned to the district.
 * 2. Use the highest-priority match (unique per store; ties resolve by name/id).
 * 3. Fall back to the store default when nothing matches.
 */
export function calculateStoreDeliveryCharge(
  config: StoreDeliveryConfig,
  district?: string | null,
): StoreDeliveryQuote {
  const normalized = normalizeStoreDeliveryConfig(config);
  if (!normalized.isActive) {
    throw new DeliveryConfigurationError('The connected store is not active.', 'STORE_INACTIVE');
  }
  const canonical = district ? canonicalDistrict(district).trim() : '';
  const group = matchingStoreDeliveryGroup(normalized, canonical);
  if (group) {
    return {
      storeId: normalized.storeId,
      district: canonical || null,
      deliveryCharge: group.deliveryCharge,
      source: 'GROUP',
      groupId: group.id,
      groupName: group.name,
      groupPriority: group.priority,
    };
  }
  return {
    storeId: normalized.storeId,
    district: canonical || null,
    deliveryCharge: normalized.defaultDeliveryCharge,
    source: 'DEFAULT',
    groupId: null,
    groupName: null,
    groupPriority: null,
  };
}

/** Every Bangladesh district at this store's current rates, for admin previews. */
export function previewStoreDeliveryRates(config: StoreDeliveryConfig): StoreDeliveryRate[] {
  const normalized = normalizeStoreDeliveryConfig(config);
  return DISTRICTS.map(({ en }) => {
    const quote = calculateStoreDeliveryCharge(normalized, en);
    return {
      district: en,
      deliveryCharge: quote.deliveryCharge,
      source: quote.source,
      groupName: quote.groupName,
      groupPriority: quote.groupPriority,
    };
  });
}

/**
 * Districts an operator cannot assign to a group because another group of the
 * same store already owns them. Returns the owners so the message can name them.
 */
export function conflictingDistrictAssignments(
  groups: ReadonlyArray<{ id: string; name: string; districts: readonly string[] }>,
  districts: readonly string[],
  groupId?: string | null,
): Array<{ district: string; groupId: string; groupName: string }> {
  const wanted = new Set(districts.map(storeDistrictKey));
  const conflicts: Array<{ district: string; groupId: string; groupName: string }> = [];
  for (const group of groups) {
    if (groupId && group.id === groupId) continue;
    for (const district of group.districts) {
      if (wanted.has(storeDistrictKey(district))) {
        conflicts.push({ district: canonicalDistrict(district), groupId: group.id, groupName: group.name });
      }
    }
  }
  return conflicts;
}
