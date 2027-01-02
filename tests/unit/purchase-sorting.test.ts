import { describe, expect, it } from 'vitest';

import {
  compareNaturalIgnoreCase,
  purchaseAttributePrecedence,
  sortPurchaseDraft,
  sortPurchaseLines,
  sortPurchaseProducts,
  sortPurchaseVariants,
} from '@/features/purchases/domain/purchase-sorting';

/**
 * The ONE purchase ordering rule, pinned: base products by base SKU
 * (case-insensitive, numeric-aware), variants by their attribute values in
 * the same precedence the variant generator used (first attribute dominates
 * every later attribute), full SKU as the deterministic final tie-break.
 */

const COLOUR = 'attr-colour';
const SIZE = 'attr-size';

/** A variant product with colour-first, size-second axes (generation order). */
function product(baseSku: string, variants: Array<{ sku: string; colour?: string; size?: string }>) {
  return {
    productId: `p-${baseSku}`,
    title: `Product ${baseSku}`,
    baseSku,
    imageUrl: null,
    categoryName: 'Bags',
    brandName: null,
    baseCost: '',
    attributes: [
      { attributeId: COLOUR, imagePriority: 0 },
      { attributeId: SIZE, imagePriority: 1 },
    ],
    variants: variants.map((variant) => ({
      stockItemId: `s-${variant.sku}`,
      sku: variant.sku,
      label: [variant.colour, variant.size].filter(Boolean).join(' / ') || 'Default',
      chips: [variant.colour, variant.size].filter(Boolean),
      attributes: [
        ...(variant.colour ? [{ attributeId: COLOUR, value: variant.colour }] : []),
        ...(variant.size ? [{ attributeId: SIZE, value: variant.size }] : []),
      ],
      imageUrl: null,
      defaultUnitCost: null,
      quantity: '',
      unitCost: '',
    })),
  };
}

describe('natural, case-insensitive comparison', () => {
  it('orders embedded numbers numerically: 2 before 10', () => {
    expect(compareNaturalIgnoreCase('TS-2', 'TS-10')).toBeLessThan(0);
    expect(compareNaturalIgnoreCase('TS-10', 'TS-2')).toBeGreaterThan(0);
  });

  it('ignores case', () => {
    expect(compareNaturalIgnoreCase('bag', 'BAG')).toBe(0);
    expect(compareNaturalIgnoreCase('Apple', 'banana')).toBeLessThan(0);
  });

  it('is a total order (same value with different padding is stable)', () => {
    // Equal numeric values with different padding: the shorter form first.
    expect(compareNaturalIgnoreCase('A-3', 'A-03')).toBeLessThan(0);
    expect(compareNaturalIgnoreCase('A-03', 'A-3')).toBeGreaterThan(0);
    expect(compareNaturalIgnoreCase('A-3', 'A-3')).toBe(0);
  });
});

describe('product ordering (base SKU)', () => {
  it('sorts by base SKU case-insensitively, with a stable id tie-break', () => {
    const ordered = sortPurchaseProducts([
      { baseSku: 'bag-b', id: '2' },
      { baseSku: 'BAG-A', id: '1' },
      { baseSku: 'BAG-A', id: '0' },
      { baseSku: 'BAG-C10', id: '3' },
      { baseSku: 'BAG-C2', id: '4' },
    ]);
    expect(ordered.map((product) => product.id)).toEqual(['0', '1', '2', '4', '3']);
  });

  it('does not mutate the input array', () => {
    const input = [{ baseSku: 'B', id: 'b' }, { baseSku: 'A', id: 'a' }];
    const snapshot = [...input];
    sortPurchaseProducts(input);
    expect(input).toEqual(snapshot);
  });
});

describe('variant ordering (generation attribute precedence)', () => {
  const precedence = [COLOUR, SIZE];

  it('the FIRST attribute dominates every later attribute: Black 34/35/36 before Red 34', () => {
    const ordered = sortPurchaseVariants(
      [
        { sku: 'P-RED-34', attributes: [{ attributeId: COLOUR, value: 'Red' }, { attributeId: SIZE, value: '34' }] },
        { sku: 'P-BLACK-36', attributes: [{ attributeId: COLOUR, value: 'Black' }, { attributeId: SIZE, value: '36' }] },
        { sku: 'P-BLACK-34', attributes: [{ attributeId: COLOUR, value: 'Black' }, { attributeId: SIZE, value: '34' }] },
        { sku: 'P-BLACK-35', attributes: [{ attributeId: COLOUR, value: 'Black' }, { attributeId: SIZE, value: '35' }] },
      ],
      precedence,
    );
    expect(ordered.map((variant) => variant.sku)).toEqual([
      'P-BLACK-34',
      'P-BLACK-35',
      'P-BLACK-36',
      'P-RED-34',
    ]);
  });

  it('compares values case-insensitively and numerically', () => {
    const ordered = sortPurchaseVariants(
      [
        { sku: 'P-A-10', attributes: [{ attributeId: SIZE, value: '10' }] },
        { sku: 'P-A-2', attributes: [{ attributeId: SIZE, value: '2' }] },
        { sku: 'P-A-red', attributes: [{ attributeId: SIZE, value: 'red' }] },
        { sku: 'P-A-Red', attributes: [{ attributeId: SIZE, value: 'Red' }] },
      ],
      [SIZE],
    );
    expect(ordered.map((variant) => variant.sku)).toEqual(['P-A-2', 'P-A-10', 'P-A-red', 'P-A-Red']);
  });

  it('the full SKU is the final tie-break for identical attribute values', () => {
    const ordered = sortPurchaseVariants(
      [
        { sku: 'P-BLK-B', attributes: [{ attributeId: COLOUR, value: 'Black' }] },
        { sku: 'P-BLK-A', attributes: [{ attributeId: COLOUR, value: 'Black' }] },
      ],
      precedence,
    );
    expect(ordered.map((variant) => variant.sku)).toEqual(['P-BLK-A', 'P-BLK-B']);
  });

  it('attribute input order is irrelevant — values are projected onto the precedence', () => {
    const ordered = sortPurchaseVariants(
      [
        { sku: 'P-RED-34', attributes: [{ attributeId: SIZE, value: '34' }, { attributeId: COLOUR, value: 'Red' }] },
        { sku: 'P-BLACK-99', attributes: [{ attributeId: SIZE, value: '99' }, { attributeId: COLOUR, value: 'Black' }] },
      ],
      precedence,
    );
    expect(ordered.map((variant) => variant.sku)).toEqual(['P-BLACK-99', 'P-RED-34']);
  });

  it('a missing attribute value falls back to the empty string (worst rank) for that axis', () => {
    const ordered = sortPurchaseVariants(
      [
        { sku: 'P-BLACK', attributes: [{ attributeId: COLOUR, value: 'Black' }] },
        { sku: 'P-NO-VALUE', attributes: [] },
      ],
      precedence,
    );
    expect(ordered.map((variant) => variant.sku)).toEqual(['P-BLACK', 'P-NO-VALUE']);
  });

  it('without a precedence the comparison degrades to the SKU alone', () => {
    const ordered = sortPurchaseVariants([
      { sku: 'P-RED-34' },
      { sku: 'P-BLACK-36' },
    ]);
    expect(ordered.map((variant) => variant.sku)).toEqual(['P-BLACK-36', 'P-RED-34']);
  });
});

describe('attribute precedence (the rule the SKU generator uses)', () => {
  it('orders axes by imagePriority asc, attributeId asc', () => {
    expect(
      purchaseAttributePrecedence([
        { attributeId: 'b', imagePriority: 2 },
        { attributeId: 'a', imagePriority: 2 },
        { attributeId: 'c', imagePriority: 1 },
      ]),
    ).toEqual(['c', 'a', 'b']);
  });
});

describe('whole-draft sorting (the shared entry point)', () => {
  it('sorts products by base SKU and variants by generation precedence', () => {
    const ordered = sortPurchaseDraft([
      product('SKU-B', [
        { sku: 'SKU-B-RED-38', colour: 'Red', size: '38' },
        { sku: 'SKU-B-BLACK-34', colour: 'Black', size: '34' },
        { sku: 'SKU-B-BLACK-36', colour: 'Black', size: '36' },
      ]),
      product('SKU-A', [
        { sku: 'SKU-A-RED-34', colour: 'Red', size: '34' },
        { sku: 'SKU-A-BLACK-40', colour: 'Black', size: '40' },
      ]),
    ]);
    expect(ordered.map((entry) => entry.baseSku)).toEqual(['SKU-A', 'SKU-B']);
    expect(ordered[0]!.variants.map((variant) => variant.sku)).toEqual(['SKU-A-BLACK-40', 'SKU-A-RED-34']);
    expect(ordered[1]!.variants.map((variant) => variant.sku)).toEqual([
      'SKU-B-BLACK-34',
      'SKU-B-BLACK-36',
      'SKU-B-RED-38',
    ]);
  });

  it('click order never changes list order', () => {
    const single = () => [product('SKU-MID', [{ sku: 'SKU-MID-BLACK', colour: 'Black' }, { sku: 'SKU-MID-RED', colour: 'Red' }])];
    const first = sortPurchaseDraft([...single(), product('SKU-AAA', [{ sku: 'SKU-AAA-BLACK', colour: 'Black' }])]);
    const second = sortPurchaseDraft([product('SKU-AAA', [{ sku: 'SKU-AAA-BLACK', colour: 'Black' }]), ...single()]);
    expect(first.map((entry) => entry.baseSku)).toEqual(second.map((entry) => entry.baseSku));
  });

  it('a product without attribute axes still sorts its variants by SKU (default variants)', () => {
    const ordered = sortPurchaseDraft([
      {
        productId: 'p-1',
        title: 'Plain',
        baseSku: 'PLAIN-2',
        imageUrl: null,
        categoryName: '',
        brandName: null,
        baseCost: '',
        variants: [
          { sku: 'PLAIN-2-B', attributes: [] },
          { sku: 'PLAIN-2-A', attributes: [] },
        ],
      },
    ]);
    expect(ordered[0]!.variants.map((variant) => variant.sku)).toEqual(['PLAIN-2-A', 'PLAIN-2-B']);
  });
});

describe('flat purchase-line sorting (receipt editors, extra-received list)', () => {
  it('the line id never decides the order — only SKU and attribute values do', () => {
    // Deliberately adversarial ids: insertion order would give RED first.
    const ordered = sortPurchaseLines([
      {
        id: 'zzz-line-1',
        baseSku: 'SKU-A',
        sku: 'SKU-A-RED',
        attributes: [{ attributeId: COLOUR, value: 'Red' }],
        productAttributes: [{ attributeId: COLOUR, imagePriority: 0 }],
      },
      {
        id: 'aaa-line-2',
        baseSku: 'SKU-A',
        sku: 'SKU-A-BLACK',
        attributes: [{ attributeId: COLOUR, value: 'Black' }],
        productAttributes: [{ attributeId: COLOUR, imagePriority: 0 }],
      },
    ]);
    expect(ordered.map((line) => line.sku)).toEqual(['SKU-A-BLACK', 'SKU-A-RED']);
  });

  it('orders by product first, then variant placement', () => {
    const ordered = sortPurchaseLines([
      {
        id: 'l-3',
        baseSku: 'SKU-B',
        sku: 'SKU-B-RED-34',
        attributes: [{ attributeId: COLOUR, value: 'Red' }],
        productAttributes: [{ attributeId: COLOUR, imagePriority: 0 }],
      },
      {
        id: 'l-1',
        baseSku: 'SKU-A',
        sku: 'SKU-A-ZZ',
        attributes: [],
        productAttributes: [],
      },
      {
        id: 'l-2',
        baseSku: 'SKU-B',
        sku: 'SKU-B-BLACK-34',
        attributes: [{ attributeId: COLOUR, value: 'Black' }],
        productAttributes: [{ attributeId: COLOUR, imagePriority: 0 }],
      },
    ]);
    expect(ordered.map((line) => line.id)).toEqual(['l-1', 'l-2', 'l-3']);
  });
});
