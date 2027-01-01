'use client';

import * as React from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { TextRowSample } from './sample-data';

/**
 * Editable sample text rows for the text-row label documents. Preview-only:
 * the samples exist so formatting can be judged before a real print, and they
 * are never persisted.
 */
export function SampleTextRowEditor({
  samples,
  rowsPerLabel,
  onChange,
  onReset,
}: {
  samples: TextRowSample[];
  rowsPerLabel: 1 | 2;
  onChange: (next: TextRowSample[]) => void;
  onReset: () => void;
}) {
  const setRow = (id: string, rowIndex: number, value: string) =>
    onChange(samples.map((sample) => (sample.id === id ? { ...sample, rows: sample.rows.map((row, index) => (index === rowIndex ? value : row)) } : sample)));

  const setQuantity = (id: string, quantity: number) =>
    onChange(samples.map((sample) => (sample.id === id ? { ...sample, quantity: Math.max(1, Math.min(50, Math.floor(quantity) || 1)) } : sample)));

  const addSample = () => {
    onChange([
      ...samples,
      {
        id: `text-row-${Date.now()}`,
        rows: Array.from({ length: rowsPerLabel }, (_, row) => `Sample row ${row + 1}`),
        quantity: 1,
      },
    ]);
  };

  const totalLabels = samples.reduce((total, sample) => total + Math.max(1, sample.quantity), 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={addSample}>
          <Plus className="size-4" /> Add sample label
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onReset}>
          <RotateCcw className="size-4" /> Reset sample data
        </Button>
        <span className="text-xs text-muted-foreground">
          {samples.length} label(s) · {totalLabels} printed · test data only, never saved.
        </span>
      </div>

      <div className="space-y-2">
        {samples.map((sample, index) => (
          <div key={sample.id} className="rounded-lg border p-3" data-testid={`sample-text-row-${index}`}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium">Label {index + 1}</span>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove sample label ${index + 1}`}
                onClick={() => onChange(samples.filter((entry) => entry.id !== sample.id))}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {sample.rows.map((row, rowIndex) => (
                <label key={rowIndex} className="space-y-1 text-xs">
                  <span className="block text-muted-foreground">Row {rowIndex + 1}</span>
                  <Input
                    className="h-8 text-xs"
                    value={row}
                    aria-label={`Label ${index + 1} row ${rowIndex + 1}`}
                    onChange={(event) => setRow(sample.id, rowIndex, event.target.value)}
                  />
                </label>
              ))}
              <label className="space-y-1 text-xs">
                <span className="block text-muted-foreground">Copies</span>
                <Input
                  className="h-8 tabular-nums"
                  type="number"
                  min={1}
                  max={50}
                  value={sample.quantity}
                  aria-label={`Label ${index + 1} copies`}
                  onChange={(event) => setQuantity(sample.id, Number(event.target.value))}
                />
              </label>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
