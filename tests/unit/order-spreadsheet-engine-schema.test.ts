import { describe, expect, it } from 'vitest';

import {
  normalizeRowGenerationInput,
  rowGenerationSchema,
} from '@/features/order-spreadsheet-sync/schemas/order-spreadsheet-sync.schema';

/**
 * The server-action boundary accepts BOTH row-generation shapes: the
 * canonical `source` object the UI editor emits end to end (editor → save →
 * DB → view → editor), and the original wire shape (`sourceKind` +
 * `collectionPath`). Both normalize to the same canonical config — a save
 * or preview must never fail just because of the shape a caller uses.
 */

const canonical = {
  mode: 'ITEMS' as const,
  templates: [
    {
      id: 'tplA',
      label: 'One row per item',
      source: { kind: 'collection' as const, path: 'order.items' },
      unitExpression: null,
      mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
    },
  ],
};

const wire = {
  mode: 'ITEMS' as const,
  templates: [
    {
      id: 'tplA',
      label: 'One row per item',
      sourceKind: 'collection' as const,
      collectionPath: 'order.items',
      mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
    },
  ],
};

describe('row-generation wire boundary', () => {
  it('accepts the canonical shape the UI editor emits', () => {
    const parsed = rowGenerationSchema.safeParse(canonical);
    expect(parsed.success).toBe(true);
    expect(normalizeRowGenerationInput(rowGenerationSchema.parse(canonical))).toEqual({
      mode: 'ITEMS',
      templates: [
        {
          id: 'tplA',
          label: 'One row per item',
          source: { kind: 'collection', path: 'order.items' },
          unitExpression: null,
          mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
        },
      ],
    });
  });

  it('still accepts the legacy wire shape and normalizes it identically', () => {
    const parsed = rowGenerationSchema.safeParse(wire);
    expect(parsed.success).toBe(true);
    expect(normalizeRowGenerationInput(rowGenerationSchema.parse(wire))).toEqual(
      normalizeRowGenerationInput(rowGenerationSchema.parse(canonical)),
    );
  });

  it('rejects a template with no source in either shape', () => {
    expect(
      rowGenerationSchema.safeParse({ mode: 'ITEMS', templates: [{ id: 'tplA', label: 'A', mappings: [] }] }).success,
    ).toBe(false);
  });

  it('canonical record sources pass through untouched', () => {
    const record = {
      mode: 'RECORD' as const,
      templates: [{ ...canonical.templates[0], source: { kind: 'record' as const }, id: 'tLegacy' }],
    };
    const normalized = normalizeRowGenerationInput(rowGenerationSchema.parse(record));
    expect(normalized.templates[0]!.source).toEqual({ kind: 'record' });
  });
});
