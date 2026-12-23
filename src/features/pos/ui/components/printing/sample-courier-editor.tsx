'use client';

import * as React from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import type { CourierSampleData, CourierSampleOrder } from './sample-data';
import { courierSampleItem, courierSampleLineTotal } from './sample-data';

const fieldClass = 'h-8 text-xs';

function MiniField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="space-y-1 text-xs">
      <span className="block text-muted-foreground">{label}</span>
      <Input className={fieldClass} value={value} aria-label={label} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

/** Editable sample orders for the courier label. Preview-only. */
export function SampleCourierEditor({
  sample,
  onChange,
  onReset,
}: {
  sample: CourierSampleData;
  onChange: (next: CourierSampleData) => void;
  onReset: () => void;
}) {
  const setOrder = (id: string, patch: Partial<CourierSampleOrder>) =>
    onChange({ orders: sample.orders.map((order) => (order.id === id ? { ...order, ...patch } : order)) });

  const addOrder = () => {
    const index = sample.orders.length + 1;
    onChange({
      orders: [
        ...sample.orders,
        {
          id: `sample-courier-${Date.now()}`,
          code: `ORD-20261219-${String(index).padStart(4, '0')}`,
          customerName: 'New sample customer',
          customerPhone: '01700000000',
          customerAddress: 'Sample delivery address, Bogura',
          courierName: 'Steadfast',
          consignmentId: `SF-${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
          codAmount: '1000.00',
          bookedAt: new Date().toISOString(),
          items: [courierSampleItem()],
        },
      ],
    });
  };

  const removeOrder = (id: string) => onChange({ orders: sample.orders.filter((order) => order.id !== id) });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={addOrder}>
          <Plus className="size-4" /> Add sample order
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onReset}>
          <RotateCcw className="size-4" /> Reset sample data
        </Button>
        <span className="text-xs text-muted-foreground">
          {sample.orders.length} sample order(s) · test data only, never saved.
        </span>
      </div>

      <Accordion type="multiple" defaultValue={sample.orders.slice(0, 1).map((order) => order.id)} className="space-y-2">
        {sample.orders.map((order, index) => (
          <AccordionItem key={order.id} value={order.id} className="rounded-lg border px-3" data-testid={`sample-courier-order-${index}`}>
            <AccordionTrigger className="text-xs font-semibold hover:no-underline">
              <span className="min-w-0 truncate">
                {index + 1}. {order.code} · {order.customerName}
              </span>
            </AccordionTrigger>
            <AccordionContent className="space-y-3">
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove sample order ${index + 1}`}
                  onClick={() => removeOrder(order.id)}
                >
                  <Trash2 className="size-4" /> Remove order
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <MiniField label="Order number" value={order.code} onChange={(value) => setOrder(order.id, { code: value })} />
                <MiniField label="Customer name" value={order.customerName} onChange={(value) => setOrder(order.id, { customerName: value })} />
                <MiniField label="Phone" value={order.customerPhone} onChange={(value) => setOrder(order.id, { customerPhone: value })} />
                <MiniField label="Courier name" value={order.courierName} onChange={(value) => setOrder(order.id, { courierName: value })} />
                <MiniField label="Consignment ID" value={order.consignmentId} onChange={(value) => setOrder(order.id, { consignmentId: value })} />
                <MiniField label="COD amount" value={order.codAmount} onChange={(value) => setOrder(order.id, { codAmount: value })} />
                <MiniField
                  label="Booking date (ISO)"
                  value={order.bookedAt ?? ''}
                  onChange={(value) => setOrder(order.id, { bookedAt: value.trim() ? value : null })}
                />
                <div className="sm:col-span-2">
                  <MiniField label="Address" value={order.customerAddress} onChange={(value) => setOrder(order.id, { customerAddress: value })} />
                </div>
              </div>

              <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                <p className="text-xs font-medium">Sample items ({order.items.length})</p>
                {order.items.map((item, itemIndex) => (
                  <div key={`${order.id}-item-${itemIndex}`} className="grid grid-cols-[1fr_70px_90px_32px] items-end gap-2">
                    <MiniField
                      label={`SKU ${itemIndex + 1}`}
                      value={item.sku}
                      onChange={(value) =>
                        setOrder(order.id, {
                          items: order.items.map((entry, entryIndex) => (entryIndex === itemIndex ? { ...entry, sku: value } : entry)),
                        })
                      }
                    />
                    <MiniField
                      label="Qty"
                      value={String(item.quantity)}
                      onChange={(value) =>
                        setOrder(order.id, {
                          items: order.items.map((entry, entryIndex) =>
                            entryIndex === itemIndex
                              ? {
                                  ...entry,
                                  quantity: Math.max(1, Number(value) || 1),
                                  lineTotal: courierSampleLineTotal(entry.unitPrice, Math.max(1, Number(value) || 1)),
                                }
                              : entry,
                          ),
                        })
                      }
                    />
                    <MiniField
                      label="Unit price"
                      value={item.unitPrice}
                      onChange={(value) =>
                        setOrder(order.id, {
                          items: order.items.map((entry, entryIndex) =>
                            entryIndex === itemIndex
                              ? { ...entry, unitPrice: value, lineTotal: courierSampleLineTotal(value, entry.quantity) }
                              : entry,
                          ),
                        })
                      }
                    />
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove item ${itemIndex + 1} from order ${index + 1}`}
                      onClick={() =>
                        setOrder(order.id, { items: order.items.filter((_, entryIndex) => entryIndex !== itemIndex) })
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setOrder(order.id, { items: [...order.items, courierSampleItem()] })}
                >
                  <Plus className="size-4" /> Add item
                </Button>
              </div>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  );
}
