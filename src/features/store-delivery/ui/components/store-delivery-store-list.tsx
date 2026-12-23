'use client';

import * as React from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { formatMoney } from '@/lib/money';

/** One store's delivery rules and the storefronts that inherit them. */
export type StoreDeliverySettingsView = {
  storeId: string;
  storeName: string;
  storeCode: string;
  storeType: 'STORE' | 'WAREHOUSE';
  isActive: boolean;
  defaultDeliveryCharge: string;
  groups: Array<{
    id: string;
    name: string;
    priority: number;
    deliveryCharge: string;
    districts: string[];
    districtCount: number;
  }>;
  ecommerceSites: Array<{ id: string; name: string; slug: string }>;
};

/**
 * Landing view for delivery charges: every store owns its own default rate and
 * district groups, so the operator first picks the store to configure.
 */
export function StoreDeliveryStoreList({ stores }: { stores: StoreDeliverySettingsView[] }) {
  if (stores.length === 0) {
    return <EmptyState title="No stores yet" description="Create a store before configuring delivery charges." />;
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {stores.map((store) => (
        <Card key={store.storeId} className="flex flex-col">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <CardTitle className="text-base">
                  <Link href={`/order/delivery_charge/${store.storeId}`} className="hover:underline">
                    {store.storeName}
                  </Link>
                </CardTitle>
                <CardDescription>
                  {store.storeCode} · {store.storeType === 'WAREHOUSE' ? 'Warehouse' : 'Store'}
                </CardDescription>
              </div>
              <Badge variant={store.isActive ? 'secondary' : 'outline'}>{store.isActive ? 'Active' : 'Inactive'}</Badge>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col justify-between gap-3">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Default charge</dt>
                <dd className="tabular-nums">{formatMoney(store.defaultDeliveryCharge)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">District groups</dt>
                <dd className="tabular-nums">{store.groups.length}</dd>
              </div>
            </dl>
            <p className="text-xs text-muted-foreground">
              {store.ecommerceSites.length === 0
                ? 'Not connected to a storefront.'
                : `Inherited by ${store.ecommerceSites.map((site) => site.name).join(', ')}.`}
            </p>
            <Link href={`/order/delivery_charge/${store.storeId}`} className="text-sm font-medium text-primary hover:underline">
              Manage delivery charges
            </Link>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
