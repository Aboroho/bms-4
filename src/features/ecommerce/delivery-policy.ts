import { canonicalDistrict, DISTRICTS } from '@/lib/geo/bd-locations';
import { dec, type DecimalValue } from '@/lib/money';

type ShippingRules = {
  defaultCharge?: string | number;
  districtCharges: Record<string, string | number>;
  freeShippingThreshold?: string | number | null;
};

export type EcommerceShippingConfig = {
  defaultDeliveryCharge: DecimalValue;
  freeShippingThreshold: DecimalValue | null;
  shippingRules: unknown;
};

export type EcommerceDistrictDeliveryRate = {
  district: string;
  deliveryCharge: string;
  rateSource: 'FREE_SHIPPING_THRESHOLD' | 'DISTRICT_RATE' | 'DEFAULT_RATE';
};

export function parseEcommerceShippingRules(value: unknown): ShippingRules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { districtCharges: {} };
  const raw = value as { defaultCharge?: unknown; districtCharges?: unknown; freeShippingThreshold?: unknown };
  const districtCharges: Record<string, string | number> = {};
  if (raw.districtCharges && typeof raw.districtCharges === 'object' && !Array.isArray(raw.districtCharges)) {
    for (const [district, amount] of Object.entries(raw.districtCharges)) {
      if ((typeof amount === 'string' || typeof amount === 'number') && Number.isFinite(Number(amount)) && Number(amount) >= 0) {
        districtCharges[canonicalDistrict(district)] = amount;
      }
    }
  }
  return {
    ...(typeof raw.defaultCharge === 'string' || typeof raw.defaultCharge === 'number' ? { defaultCharge: raw.defaultCharge } : {}),
    districtCharges,
    ...(typeof raw.freeShippingThreshold === 'string' || typeof raw.freeShippingThreshold === 'number' || raw.freeShippingThreshold === null
      ? { freeShippingThreshold: raw.freeShippingThreshold as string | number | null }
      : {}),
  };
}

function matchingDistrictCharge(rules: ShippingRules, district?: string | null) {
  const canonical = district ? canonicalDistrict(district) : '';
  if (!canonical) return undefined;
  return Object.entries(rules.districtCharges).find(([name]) => name.toLowerCase() === canonical.toLowerCase())?.[1];
}

function chargeForParsedRules(
  config: EcommerceShippingConfig,
  rules: ShippingRules,
  subtotal: DecimalValue,
  district?: string | null,
) {
  const districtCharge = matchingDistrictCharge(rules, district);
  const configuredCharge = districtCharge ?? rules.defaultCharge ?? String(config.defaultDeliveryCharge ?? '0');
  const freeThreshold = rules.freeShippingThreshold ?? config.freeShippingThreshold;
  if (freeThreshold !== null && freeThreshold !== undefined && dec(subtotal).greaterThanOrEqualTo(dec(String(freeThreshold)))) {
    return { deliveryCharge: '0.00', rateSource: 'FREE_SHIPPING_THRESHOLD' as const };
  }
  return {
    deliveryCharge: dec(String(configuredCharge)).toFixed(2),
    rateSource: districtCharge === undefined ? 'DEFAULT_RATE' as const : 'DISTRICT_RATE' as const,
  };
}

/** Shared authoritative district/default/threshold calculation used by quotes and admin previews. */
export function calculateEcommerceDeliveryCharge(config: EcommerceShippingConfig, subtotal: DecimalValue, district?: string | null): string {
  const rules = parseEcommerceShippingRules(config.shippingRules);
  return chargeForParsedRules(config, rules, subtotal, district).deliveryCharge;
}

/** Preview all official Bangladesh district rates using the exact calculation used by checkout. */
export function previewEcommerceDistrictDeliveryRates(config: EcommerceShippingConfig, subtotal: DecimalValue): EcommerceDistrictDeliveryRate[] {
  const rules = parseEcommerceShippingRules(config.shippingRules);
  return DISTRICTS.map(({ en }) => ({ district: en, ...chargeForParsedRules(config, rules, subtotal, en) }));
}
