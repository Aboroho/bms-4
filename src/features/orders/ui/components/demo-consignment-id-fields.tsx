'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export type DemoCourierOrder = { id: string; code: string };

/** Per-order consignment IDs required by the development demo courier. */
export function DemoConsignmentIdFields({
  orders,
  values,
  onValueChange,
  disabled = false,
}: {
  orders: DemoCourierOrder[];
  values: Record<string, string>;
  onValueChange: (orderId: string, value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2" role="group" aria-label="Demo courier consignment IDs">
      <p className="text-xs text-muted-foreground">Enter the courier consignment ID for each order.</p>
      <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-2">
        {orders.map((order) => {
          const inputId = `demo-consignment-${order.id}`;
          return (
            <div key={order.id} className="grid min-w-0 gap-2 rounded-md bg-muted/30 p-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] sm:items-end">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-muted-foreground">Order ID</p>
                <p className="truncate font-mono text-sm font-medium" title={order.code}>{order.code}</p>
              </div>
              <div className="min-w-0 space-y-1">
                <Label htmlFor={inputId} className="text-[11px]">Courier consignment ID</Label>
                <Input
                  id={inputId}
                  aria-label={`Courier consignment ID for ${order.code}`}
                  value={values[order.id] ?? ''}
                  onChange={(event) => onValueChange(order.id, event.target.value)}
                  placeholder="Enter consignment ID"
                  maxLength={80}
                  autoComplete="off"
                  required
                  disabled={disabled}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
