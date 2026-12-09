type CatalogSkuAttribute = {
  id: string;
  values: { id: string; code: string }[];
};

const MAX_SKU_LENGTH = 30;

function hashSuffix(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(7, "0").slice(-7);
}

export function generatedVariantSku(baseSku: string, valueIds: readonly string[], attributes: readonly CatalogSkuAttribute[]) {
  const base = baseSku.toUpperCase().replace(/[^A-Z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!valueIds.length) return base.slice(0, MAX_SKU_LENGTH);

  const values = new Map(attributes.flatMap((attribute) => attribute.values.map((value) => [value.id, value] as const)));
  const codes = valueIds.map((id) => values.get(id)?.code || id);
  const rawSuffix = codes.join("-").toUpperCase();
  let suffix = rawSuffix.replace(/[^A-Z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  const missingSuffix = !suffix;
  if (missingSuffix) suffix = `V-${hashSuffix(valueIds.join("|"))}`;

  // Preserve uniqueness when normalization removes distinct code characters,
  // and keep room for a stable hash when attribute codes are long.
  if (!missingSuffix && (suffix !== rawSuffix || suffix.length > 23)) {
    const readable = suffix.slice(0, 15).replace(/-+$/g, "");
    suffix = `${readable}-${hashSuffix(rawSuffix || valueIds.join("|"))}`;
  }
  const baseLength = Math.max(1, MAX_SKU_LENGTH - suffix.length - 1);
  const prefix = base.slice(0, baseLength).replace(/-+$/g, "") || base.slice(0, 1);
  return [prefix, suffix].filter(Boolean).join("-").slice(0, MAX_SKU_LENGTH);
}
