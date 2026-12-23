'use client';

import * as React from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Variant attribute filtering shared by the Stock and Inventory product lists.
 *
 * OR within one attribute, AND across attributes — never one value per
 * attribute. Both surfaces keep their own data sources; only this selection
 * behaviour and its chip UI are shared.
 */
export type AttributeSelections = Record<string, string[]>;

type VariantLike = { attributeValueIds: string[] };

export function matchesAttributeSelections(variant: VariantLike, selections: AttributeSelections): boolean {
  return Object.values(selections).every((valueIds) => {
    if (valueIds.length === 0) return true;
    return valueIds.some((valueId) => variant.attributeValueIds.includes(valueId));
  });
}

export function toggleAttributeValue(current: string[], valueId: string): string[] {
  return current.includes(valueId) ? current.filter((id) => id !== valueId) : [...current, valueId];
}

type FilterAxis = { attributeId: string; name: string; values: Array<{ id: string; value: string }> };

export function VariantAttributeFilters({
  axes,
  selections,
  onChange,
}: {
  axes: FilterAxis[];
  selections: AttributeSelections;
  onChange: (next: AttributeSelections) => void;
}) {
  const activeCount = Object.values(selections).reduce((total, ids) => total + ids.length, 0);
  if (axes.length === 0) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Filter variants</p>
        {activeCount > 0 ? (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onChange({})}>
            <X className="size-3" /> Clear all
          </Button>
        ) : null}
      </div>
      <div className="space-y-1.5">
        {axes.map((axis) => (
          <div key={axis.attributeId} className="flex flex-wrap items-center gap-1.5">
            <span className="w-16 shrink-0 text-xs font-medium text-muted-foreground">{axis.name}</span>
            <div className="flex flex-wrap gap-1">
              {axis.values.map((value) => {
                const selected = (selections[axis.attributeId] ?? []).includes(value.id);
                return (
                  <button
                    key={value.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      onChange({
                        ...selections,
                        [axis.attributeId]: toggleAttributeValue(selections[axis.attributeId] ?? [], value.id),
                      })
                    }
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                      selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:bg-muted',
                    )}
                  >
                    {value.value}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
