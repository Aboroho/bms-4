import { describe, expect, it } from 'vitest';
import {
  resolveSelectionAfterChange,
  type VariantSelectionInput,
} from '@/features/catalogue/domain/variant-selection';

/*
 * Repair-on-change resolution for editing an existing line's attributes.
 * Fixture product: Color × Size, deliberately asymmetric —
 *   Black: 38, 40      (no 42)
 *   Red:   38, 42      (no 40)
 *   Blue:  42 only
 * plus a retired variant (Green 38) that must never resolve, and a third axis
 * (Material) present on one combination only to prove unrelated axes keep
 * their current value whenever they still can.
 */
const colorValues = [
  { id: 'black', value: 'Black' },
  { id: 'red', value: 'Red' },
  { id: 'blue', value: 'Blue' },
  { id: 'green', value: 'Green' },
];
const sizeValues = [
  { id: '38', value: '38' },
  { id: '40', value: '40' },
  { id: '42', value: '42' },
];
const materialValues = [
  { id: 'leather', value: 'Leather' },
  { id: 'canvas', value: 'Canvas' },
];

const input: VariantSelectionInput = {
  productImageUrl: null,
  axes: [
    { attributeId: 'color', values: colorValues },
    { attributeId: 'size', values: sizeValues },
  ],
  variants: [
    { id: 'black-38', attributeValueIds: ['black', '38'] },
    { id: 'black-40', attributeValueIds: ['black', '40'] },
    { id: 'red-38', attributeValueIds: ['red', '38'] },
    { id: 'red-42', attributeValueIds: ['red', '42'] },
    { id: 'blue-42', attributeValueIds: ['blue', '42'] },
    { id: 'green-38', attributeValueIds: ['green', '38'], isActive: false },
  ],
};

const threeAxisInput: VariantSelectionInput = {
  productImageUrl: null,
  axes: [
    { attributeId: 'color', values: colorValues },
    { attributeId: 'size', values: sizeValues },
    { attributeId: 'material', values: materialValues },
  ],
  variants: [
    { id: 'black-38-leather', attributeValueIds: ['black', '38', 'leather'] },
    { id: 'black-38-canvas', attributeValueIds: ['black', '38', 'canvas'] },
    { id: 'red-38-leather', attributeValueIds: ['red', '38', 'leather'] },
  ],
};

describe('resolveSelectionAfterChange', () => {
  it('keeps the other axes when the new combination exists as-is', () => {
    const result = resolveSelectionAfterChange(input, { color: 'black', size: '38' }, 'color', 'red');
    expect(result?.variant.id).toBe('red-38');
    expect(result?.selection).toEqual({ color: 'red', size: '38' });
  });

  it('moves a dependent axis to the first value that still resolves', () => {
    // Red has no 40: changing Size 38 -> 40 while Black is fine, but from
    // Red/38 the size must move back to a Red size (38 is first in axis order).
    const sizeChange = resolveSelectionAfterChange(input, { color: 'red', size: '38' }, 'size', '40');
    // size 40 exists only on Black, so color is repaired to Black.
    expect(sizeChange?.variant.id).toBe('black-40');
    expect(sizeChange?.selection).toEqual({ color: 'black', size: '40' });

    // Blue exists only at 42: from Black/38, choosing Blue repairs Size to 42.
    const colorChange = resolveSelectionAfterChange(input, { color: 'black', size: '38' }, 'color', 'blue');
    expect(colorChange?.variant.id).toBe('blue-42');
    expect(colorChange?.selection).toEqual({ color: 'blue', size: '42' });
  });

  it('returns null for a value no active variant carries', () => {
    // Green exists only as a retired variant: never silently resolve to it.
    expect(resolveSelectionAfterChange(input, { color: 'black', size: '38' }, 'color', 'green')).toBeNull();
    // Unknown axis / unknown value are likewise refused.
    expect(resolveSelectionAfterChange(input, { color: 'black', size: '38' }, 'material', 'leather')).toBeNull();
    expect(resolveSelectionAfterChange(input, { color: 'black', size: '38' }, 'color', 'purple')).toBeNull();
  });

  it('repairs from an incomplete current selection by taking reachable values', () => {
    const result = resolveSelectionAfterChange(input, { color: 'black' }, 'color', 'red');
    expect(result?.variant.id).toBe('red-38');
    expect(result?.selection).toEqual({ color: 'red', size: '38' });
  });

  it('preserves a third axis whenever it still can', () => {
    const kept = resolveSelectionAfterChange(
      threeAxisInput,
      { color: 'black', size: '38', material: 'canvas' },
      'color',
      'red',
    );
    // Red exists only in Leather here, so Material must move — deterministically.
    expect(kept?.variant.id).toBe('red-38-leather');
    expect(kept?.selection).toEqual({ color: 'red', size: '38', material: 'leather' });

    const untouched = resolveSelectionAfterChange(
      threeAxisInput,
      { color: 'black', size: '38', material: 'leather' },
      'material',
      'canvas',
    );
    expect(untouched?.variant.id).toBe('black-38-canvas');
  });

  it('resolves the changed axis itself rather than a lookalike with extra values', () => {
    const result = resolveSelectionAfterChange(input, { color: 'black', size: '40' }, 'size', '38');
    expect(result?.variant.id).toBe('black-38');
    expect(result?.variant.attributeValueIds).toEqual(['black', '38']);
  });
});
