import { canonicalDistrict, DISTRICTS, isKnownDistrict } from '@/lib/geo/bd-locations';
import { dec, type DecimalValue } from '@/lib/money';

export type EcommerceDeliveryChargeTemplate = {
  name: string;
  priority: number;
  districts: string[];
  deliveryCharge: string | number;
};

type ShippingRules = {
  defaultCharge?: string | number;
  districtCharges: Record<string, string | number>;
  deliveryChargeTemplates?: EcommerceDeliveryChargeTemplate[];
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
  rateSource: 'FREE_SHIPPING_THRESHOLD' | 'TEMPLATE_RATE' | 'DISTRICT_RATE' | 'DEFAULT_RATE';
  templateName?: string;
  templatePriority?: number;
};

export function parseEcommerceShippingRules(value: unknown): ShippingRules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { districtCharges: {} };
  const raw = value as {
    defaultCharge?: unknown;
    districtCharges?: unknown;
    deliveryChargeTemplates?: unknown;
    freeShippingThreshold?: unknown;
  };
  const districtCharges: Record<string, string | number> = {};
  if (raw.districtCharges && typeof raw.districtCharges === 'object' && !Array.isArray(raw.districtCharges)) {
    for (const [district, amount] of Object.entries(raw.districtCharges)) {
      if ((typeof amount === 'string' || typeof amount === 'number') && Number.isFinite(Number(amount)) && Number(amount) >= 0) {
        districtCharges[canonicalDistrict(district)] = amount;
      }
    }
  }

  const deliveryChargeTemplates: EcommerceDeliveryChargeTemplate[] = [];
  if (Array.isArray(raw.deliveryChargeTemplates)) {
    for (const candidate of raw.deliveryChargeTemplates) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      const template = candidate as { name?: unknown; priority?: unknown; districts?: unknown; deliveryCharge?: unknown };
      if (typeof template.name !== 'string' || !template.name.trim() || template.name.trim().length > 80) continue;
      if (typeof template.priority !== 'number' || !Number.isInteger(template.priority) || template.priority < 1 || template.priority > 10000) continue;
      if ((typeof template.deliveryCharge !== 'string' && typeof template.deliveryCharge !== 'number') || !Number.isFinite(Number(template.deliveryCharge)) || Number(template.deliveryCharge) < 0) continue;
      if (!Array.isArray(template.districts) || template.districts.length < 1 || template.districts.length > 64) continue;
      const districts = template.districts.map((district) => typeof district === 'string' ? district : '');
      if (districts.some((district) => !district || !isKnownDistrict(district))) continue;
      const canonicalDistricts = districts.map(canonicalDistrict);
      if (new Set(canonicalDistricts.map((district) => district.toLowerCase())).size !== canonicalDistricts.length) continue;
      deliveryChargeTemplates.push({
        name: template.name.trim(),
        priority: template.priority,
        districts: canonicalDistricts,
        deliveryCharge: template.deliveryCharge,
      });
    }
  }

  return {
    ...(typeof raw.defaultCharge === 'string' || typeof raw.defaultCharge === 'number' ? { defaultCharge: raw.defaultCharge } : {}),
    districtCharges,
    ...(deliveryChargeTemplates.length ? { deliveryChargeTemplates } : {}),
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
  const canonical = district ? canonicalDistrict(district) : '';
  const templates = rules.deliveryChargeTemplates ?? [];
  const matchedTemplate = templates.length
    ? [...templates].sort((a, b) => b.priority - a.priority).find((template) => template.districts.some((name) => name.toLowerCase() === canonical.toLowerCase()))
    : undefined;
  const legacyDistrictCharge = templates.length ? undefined : matchingDistrictCharge(rules, district);
  const configuredCharge = matchedTemplate?.deliveryCharge
    ?? legacyDistrictCharge
    ?? rules.defaultCharge
    ?? String(config.defaultDeliveryCharge ?? '0');
  const freeThreshold = rules.freeShippingThreshold ?? config.freeShippingThreshold;
  if (freeThreshold !== null && freeThreshold !== undefined && dec(subtotal).greaterThanOrEqualTo(dec(String(freeThreshold)))) {
    return { deliveryCharge: '0.00', rateSource: 'FREE_SHIPPING_THRESHOLD' as const };
  }
  return {
    deliveryCharge: dec(String(configuredCharge)).toFixed(2),
    rateSource: matchedTemplate ? 'TEMPLATE_RATE' as const : legacyDistrictCharge === undefined ? 'DEFAULT_RATE' as const : 'DISTRICT_RATE' as const,
    ...(matchedTemplate ? { templateName: matchedTemplate.name, templatePriority: matchedTemplate.priority } : {}),
  };
}

/** Shared authoritative template/district/default/threshold calculation used by quotes and admin previews. */
export function calculateEcommerceDeliveryCharge(config: EcommerceShippingConfig, subtotal: DecimalValue, district?: string | null): string {
  const rules = parseEcommerceShippingRules(config.shippingRules);
  return chargeForParsedRules(config, rules, subtotal, district).deliveryCharge;
}

/** Preview all official Bangladesh district rates using the exact calculation used by checkout. */
export function previewEcommerceDistrictDeliveryRates(config: EcommerceShippingConfig, subtotal: DecimalValue): EcommerceDistrictDeliveryRate[] {
  const rules = parseEcommerceShippingRules(config.shippingRules);
  return DISTRICTS.map(({ en }) => ({ district: en, ...chargeForParsedRules(config, rules, subtotal, en) }));
}
