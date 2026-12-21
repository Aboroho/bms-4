'use client';

import * as React from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { PriceTagSample } from './sample-data';

const fieldClass = 'h-8 text-xs';

function MiniField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="space-y-1 text-xs">
      <span className="block text-muted-foreground">{label}</span>
      <Input className={fieldClass} value={value} aria-label={label} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

/** Editable sample products for the price tag sheet. Preview-only. */
export function SamplePriceTagEditor({
  labels,
  onChange,
  onReset,
}: {
  labels: PriceTagSample[];
  onChange: (next: PriceTagSample[]) => void;
  onReset: () => void;
}) {
  const setLabel = (id: string, patch: Partial<PriceTagSample>) =>
    onChange(labels.map((label) => (label.id === id ? { ...label, ...patch } : label)));

  const addLabel = () => {
    const index = labels.length + 1;
    onChange([
      ...labels,
      {
        id: `tag-${Date.now()}`,
        productTitle: 'New sample product',
        variantLabel: 'Default',
        sku: `SKU-NEW-${String(index).padStart(2, '0')}`,
        barcode: '2000000000015',
        price: '1000.00',
        quantity: 1,
      },
    ]);
  };

  const totalLabels = labels.reduce((total, label) => total + Math.max(1, label.quantity), 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={addLabel}>
          <Plus className="size-4" /> Add sample label
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onReset}>
          <RotateCcw className="size-4" /> Reset sample data
        </Button>
        <span className="text-xs text-muted-foreground">
          {labels.length} product(s) · {totalLabels} label(s) · test data only, never saved.
        </span>
      </div>

      <div className="space-y-2">
        {labels.map((label, index) => (
          <div key={label.id} className="rounded-lg border p-3" data-testid={`sample-price-tag-${index}`}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium">Label {index + 1}</span>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove sample label ${index + 1}`}
                onClick={() => onChange(labels.filter((entry) => entry.id !== label.id))}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <MiniField label="Product name" value={label.productTitle} onChange={(value) => setLabel(label.id, { productTitle: value })} />
              <MiniField label="Variant" value={label.variantLabel ?? ''} onChange={(value) => setLabel(label.id, { variantLabel: value })} />
              <MiniField label="SKU" value={label.sku} onChange={(value) => setLabel(label.id, { sku: value })} />
              <MiniField label="EAN-13 barcode" value={label.barcode ?? ''} onChange={(value) => setLabel(label.id, { barcode: value })} />
              <MiniField label="Price" value={label.price} onChange={(value) => setLabel(label.id, { price: value })} />
              <MiniField
                label="Copies"
                value={String(label.quantity)}
                onChange={(value) => setLabel(label.id, { quantity: Math.max(1, Math.min(50, Number(value) || 1)) })}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
