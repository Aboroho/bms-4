import { ADJUSTMENT_PRESETS, type Bucket } from '@/features/inventory/buckets';

/**
 * Adjustment form vocabulary, pure data (safe in client components).
 *
 * An adjustment is one bucket pair plus a quantity, so the form offers the four
 * pairs the policy allows (found stock, removed stock, damaged, recovered) and a
 * plain-language reason. There is no free-form bucket picker: the ledger must
 * only ever see pairs `isAdjustmentPairAllowed` accepts.
 */

export type AdjustmentPresetKey = (typeof ADJUSTMENT_PRESETS)[number]['key'];

export const ADJUSTMENT_PRESET_OPTIONS = ADJUSTMENT_PRESETS.map((preset) => ({
  value: preset.key,
  label: preset.label,
  description: preset.note,
  from: preset.from,
  to: preset.to,
}));

export const ADJUSTMENT_REASON_OPTIONS = [
  { value: 'STOCK_COUNT', label: 'Stock count correction' },
  { value: 'LOST', label: 'Lost' },
  { value: 'FOUND', label: 'Found' },
  { value: 'SAMPLE_GIFT', label: 'Sample or gift' },
  { value: 'WRITE_OFF', label: 'Write-off' },
  { value: 'DAMAGE', label: 'Damage' },
  { value: 'OTHER', label: 'Other' },
] as const;

export type AdjustmentReason = (typeof ADJUSTMENT_REASON_OPTIONS)[number]['value'];

export const ADJUSTMENT_REASON_LABELS: Record<AdjustmentReason, string> = Object.fromEntries(
  ADJUSTMENT_REASON_OPTIONS.map((option) => [option.value, option.label]),
) as Record<AdjustmentReason, string>;

/** The bucket pairs the adjustment form offers, mirrored by the service check. */
export const ADJUSTABLE_PAIRS: ReadonlyArray<{ from: Bucket; to: Bucket }> = ADJUSTMENT_PRESETS.map(
  (preset) => ({ from: preset.from, to: preset.to }),
);

/**
 * Human label for the pair a stored line records. Unknown pairs (older rows)
 * fall back to the bucket names rather than hiding the difference.
 */
export function adjustmentPairLabel(from: Bucket | string, to: Bucket | string, labels: Record<string, string>): string {
  const preset = ADJUSTMENT_PRESETS.find((candidate) => candidate.from === from && candidate.to === to);
  if (preset) return preset.label;
  return `${labels[from] ?? from} → ${labels[to] ?? to}`;
}
