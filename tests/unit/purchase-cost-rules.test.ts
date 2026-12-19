import { describe, expect, it } from 'vitest';
import { applyBaseCost, applyVariantCost, type CostedVariant } from '@/features/purchases/domain/cost-rules';

const row = (unitCost: string, costLocked = false): CostedVariant => ({ unitCost, costLocked });

describe('purchase cost propagation', () => {
  it('keeps every typed digit of the base cost', () => {
    // Regression: the old rule only wrote into empty variant costs, so "5000"
    // reached the variants as "5" — the reported one-digit bug.
    let variants = [row(''), row('')];
    for (const typed of ['5', '50', '500', '5000']) {
      variants = applyBaseCost(variants, typed);
    }
    expect(variants.map((variant) => variant.unitCost)).toEqual(['5000', '5000']);
  });

  it('leaves a manually costed variant alone', () => {
    const manuallyCosted = applyVariantCost(row(''), '830');
    const variants = applyBaseCost([manuallyCosted, row('')], '1000');
    expect(variants[0]?.unitCost).toBe('830');
    expect(variants[1]?.unitCost).toBe('1000');
  });

  it('hands control back when a variant cost is cleared', () => {
    const cleared = applyVariantCost(applyVariantCost(row(''), '830'), '');
    expect(cleared.costLocked).toBe(false);
    expect(applyBaseCost([cleared], '1000')[0]?.unitCost).toBe('1000');
  });
});
