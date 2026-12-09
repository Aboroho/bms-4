'use client';

import * as React from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { RefreshCw } from 'lucide-react';
import { MAX_VARIANT_COMBINATIONS, DEFAULT_VARIANT_LABEL } from '@/features/catalogue/constants';

export type AttributeOption = { id: string; name: string; values: Array<{ id: string; value: string }> };
export type VariantRow = {
  key: string;
  id?: string;
  sku: string;
  label: string;
  attributeValueIds: Record<string, string>;
  sellingPrice: string;
  purchaseCost: string;
  isActive: boolean;
};

function cartesian(axes: AttributeOption[], selected: Record<string, string[]>): Array<Record<string, string>> {
  const active = axes.filter((axis) => (selected[axis.id] ?? []).length > 0);
  if (active.length === 0) return [];
  return active.reduce<Array<Record<string, string>>>(
    (acc, axis) => {
      const next: Array<Record<string, string>> = [];
      for (const combination of acc) {
        for (const valueId of selected[axis.id]) {
          next.push({ ...combination, [axis.id]: valueId });
        }
      }
      return next;
    },
    [{}],
  );
}

export function VariantMatrix({
  axes,
  baseSku,
  defaultPrice,
  showCosts,
  initialRows,
  onChange,
  error,
}: {
  axes: AttributeOption[];
  baseSku: string;
  defaultPrice: string;
  showCosts: boolean;
  initialRows: VariantRow[];
  onChange: (rows: VariantRow[]) => void;
  error?: string;
}) {
  const [selected, setSelected] = React.useState<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {};
    for (const row of initialRows) {
      for (const [attributeId, valueId] of Object.entries(row.attributeValueIds)) {
        map[attributeId] = Array.from(new Set([...(map[attributeId] ?? []), valueId]));
      }
    }
    return map;
  });
  const [rows, setRows] = React.useState<VariantRow[]>(initialRows);

  const toggleValue = (attributeId: string, valueId: string) => {
    setSelected((previous) => {
      const current = previous[attributeId] ?? [];
      const next = current.includes(valueId) ? current.filter((id) => id !== valueId) : [...current, valueId];
      return { ...previous, [attributeId]: next };
    });
  };

  const generate = () => {
    const combinations = cartesian(axes, selected);
    if (combinations.length > MAX_VARIANT_COMBINATIONS) {
      setRows([]);
      onChange([]);
      return;
    }
    const nextRows: VariantRow[] = combinations.map((combination) => {
      const signature = Object.entries(combination)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([attributeId, valueId]) => `${attributeId}:${valueId}`)
        .join('|');
      const existing = rows.find(
        (row) =>
          Object.entries(row.attributeValueIds)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([attributeId, valueId]) => `${attributeId}:${valueId}`)
            .join('|') === signature,
      );
      const label = Object.entries(combination)
        .map(([attributeId, valueId]) => axes.find((axis) => axis.id === attributeId)?.values.find((value) => value.id === valueId)?.value ?? '')
        .join(' / ');
      const suffix = label
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 24);
      return {
        key: signature,
        id: existing?.id,
        sku: existing?.sku ?? `${baseSku || 'SKU'}-${suffix || 'VAR'}`,
        label,
        attributeValueIds: combination,
        sellingPrice: existing?.sellingPrice ?? defaultPrice,
        purchaseCost: existing?.purchaseCost ?? '',
        isActive: existing?.isActive ?? true,
      };
    });
    setRows(nextRows);
    onChange(nextRows);
  };

  const updateRow = (key: string, patch: Partial<VariantRow>) => {
    const next = rows.map((row) => (row.key === key ? { ...row, ...patch } : row));
    setRows(next);
    onChange(next);
  };

  const applyAllPrice = (price: string) => {
    const next = rows.map((row) => ({ ...row, sellingPrice: price }));
    setRows(next);
    onChange(next);
  };

  const activeAxes = axes.filter((axis) => (selected[axis.id] ?? []).length > 0);
  const combinationCount = activeAxes.length > 0 ? cartesian(axes, selected).length : 0;

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-lg border p-3">
        <p className="text-sm font-medium">Variant options</p>
        {axes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No product attributes are configured. Create attributes (e.g. Colour, Size) in Catalog Settings to build variant combinations, or
            save the product with a single <Badge variant="outline">{DEFAULT_VARIANT_LABEL}</Badge> variant.
          </p>
        ) : (
          axes.map((axis) => (
            <div key={axis.id} className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">{axis.name}</p>
              <div className="flex flex-wrap gap-1.5">
                {axis.values.map((value) => {
                  const isSelected = (selected[axis.id] ?? []).includes(value.id);
                  return (
                    <button
                      key={value.id}
                      type="button"
                      onClick={() => toggleValue(axis.id, value.id)}
                      aria-pressed={isSelected}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                        isSelected ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-accent'
                      }`}
                    >
                      {value.value}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button type="button" size="sm" variant="outline" onClick={generate} disabled={activeAxes.length === 0}>
            <RefreshCw className="size-3.5" /> Generate variants
          </Button>
          <span className={`text-xs ${combinationCount > MAX_VARIANT_COMBINATIONS ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
            {combinationCount} combination(s) {combinationCount > MAX_VARIANT_COMBINATIONS ? `— max ${MAX_VARIANT_COMBINATIONS}` : ''}
          </span>
        </div>
      </div>

      {error ? (
        <p className="text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {rows.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Variant</th>
                <th className="px-3 py-2">SKU</th>
                <th className="px-3 py-2">Selling price</th>
                {showCosts ? <th className="px-3 py-2">Purchase cost</th> : null}
                <th className="px-3 py-2">Active</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.key}>
                  <td className="px-3 py-2 font-medium">{row.label || DEFAULT_VARIANT_LABEL}</td>
                  <td className="px-3 py-2">
                    <Input
                      value={row.sku}
                      onChange={(event) => updateRow(row.key, { sku: event.target.value.toUpperCase() })}
                      className="h-8 w-[190px] font-mono text-xs"
                      aria-label={`SKU for ${row.label}`}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <Input
                      value={row.sellingPrice}
                      onChange={(event) => updateRow(row.key, { sellingPrice: event.target.value })}
                      inputMode="decimal"
                      className="h-8 w-24 text-right tabular-nums"
                      aria-label={`Selling price for ${row.label}`}
                    />
                  </td>
                  {showCosts ? (
                    <td className="px-3 py-2">
                      <Input
                        value={row.purchaseCost}
                        onChange={(event) => updateRow(row.key, { purchaseCost: event.target.value })}
                        inputMode="decimal"
                        className="h-8 w-24 text-right tabular-nums"
                        aria-label={`Purchase cost for ${row.label}`}
                      />
                    </td>
                  ) : null}
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      checked={row.isActive}
                      onChange={(event) => updateRow(row.key, { isActive: event.target.checked })}
                      aria-label={`Active for ${row.label}`}
                      className="size-4 accent-primary"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-2 border-t bg-muted/20 px-3 py-2">
            <span className="text-xs text-muted-foreground">Set all selling prices:</span>
            <Input
              defaultValue={defaultPrice}
              onBlur={(event) => applyAllPrice(event.target.value)}
              inputMode="decimal"
              className="h-8 w-24 text-right tabular-nums"
              aria-label="Set all selling prices"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
