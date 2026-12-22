'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { FieldError } from '@/components/shared/form-field';
import { useFieldErrors } from '@/lib/forms/field-errors';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { saveGeneralSettingsAction } from '@/features/settings/server/actions';
import type { SettingsMap } from '@/lib/settings';
import { can } from '@/lib/auth/authorize';

/**
 * Business identity and formatting defaults. BDT and the Asia/Dhaka timezone are
 * deliberately not configurable: every stored amount and date assumes them.
 */
export function GeneralSettingsForm({ settings, canManage }: { settings: SettingsMap; canManage: boolean }) {
  const router = useRouter();
  const [general, setGeneral] = React.useState(settings.general);
  const [inventory, setInventory] = React.useState(settings.inventory);
  const [finance, setFinance] = React.useState(settings.finance);
  const fieldErrors = useFieldErrors();
  const [pending, startTransition] = React.useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveGeneralSettingsAction({
        businessName: general.businessName,
        address: general.address,
        phone: general.phone,
        email: general.email,
        logoUrl: general.logoUrl,
        dateFormat: general.dateFormat,
        timeFormat: general.timeFormat,
        numberFormat: general.numberFormat,
        lowStockThreshold: inventory.lowStockThreshold,
        orderAttentionHours: finance.orderAttentionHours,
        defaultDeliveryCharge: finance.defaultDeliveryCharge,
      });
      if (result.ok) {
        toast.success('Settings saved.');
        router.refresh();
      } else {
        if (!fieldErrors.setFromServer(result.fieldErrors)) toast.error(result.error);
      }
    });
  };

  const disabled = !canManage || pending;

  return (
    <form onSubmit={submit} className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Business identity</CardTitle>
          <CardDescription>Shown in the sidebar, page titles and printed documents.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="businessName">Business name</Label>
            <Input id="businessName" value={general.businessName} onChange={(event) => { fieldErrors.clear('businessName'); setGeneral({ ...general, businessName: event.target.value }); }} disabled={disabled} maxLength={100} />
            <FieldError id="businessName" message={fieldErrors.errors.businessName} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="address">Address</Label>
            <Input id="address" value={general.address} onChange={(event) => setGeneral({ ...general, address: event.target.value })} disabled={disabled} maxLength={300} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="phone">Phone</Label>
              <Input id="phone" value={general.phone} onChange={(event) => { fieldErrors.clear('phone'); setGeneral({ ...general, phone: event.target.value }); }} disabled={disabled} maxLength={30} />
              <FieldError id="phone" message={fieldErrors.errors.phone} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" value={general.email} onChange={(event) => { fieldErrors.clear('email'); setGeneral({ ...general, email: event.target.value }); }} disabled={disabled} maxLength={150} />
              <FieldError id="email" message={fieldErrors.errors.email} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="logoUrl">Logo URL</Label>
            <Input id="logoUrl" value={general.logoUrl} onChange={(event) => setGeneral({ ...general, logoUrl: event.target.value })} disabled={disabled} placeholder="/uploads/logo.png" maxLength={300} />
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Display formats</CardTitle>
            <CardDescription>All amounts are BDT in Asia/Dhaka time — that part is fixed by the business rules.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Date format</Label>
              <Select value={general.dateFormat} onValueChange={(value) => setGeneral({ ...general, dateFormat: value as typeof general.dateFormat })} disabled={disabled}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="DD MMM YYYY">09 Dec 2026</SelectItem>
                  <SelectItem value="DD/MM/YYYY">09/12/2026</SelectItem>
                  <SelectItem value="YYYY-MM-DD">2026-12-09</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Time format</Label>
              <Select value={general.timeFormat} onValueChange={(value) => setGeneral({ ...general, timeFormat: value as typeof general.timeFormat })} disabled={disabled}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="12h">12-hour (3:05 PM)</SelectItem>
                  <SelectItem value="24h">24-hour (15:05)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Number grouping</Label>
              <Select value={general.numberFormat} onValueChange={(value) => setGeneral({ ...general, numberFormat: value as typeof general.numberFormat })} disabled={disabled}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="en-IN">1,00,000 (lakh)</SelectItem>
                  <SelectItem value="en-US">100,000</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deliveryCharge">Default delivery charge</Label>
              <Input
                id="deliveryCharge"
                value={finance.defaultDeliveryCharge}
                onChange={(event) => setFinance({ ...finance, defaultDeliveryCharge: event.target.value })}
                disabled={disabled}
                inputMode="decimal"
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Operational thresholds</CardTitle>
            <CardDescription>Warnings on the overview and product pickers read these numbers.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="lowStock">Low-stock threshold (units)</Label>
              <Input
                id="lowStock"
                type="number"
                min="0"
                value={inventory.lowStockThreshold}
                onChange={(event) => setInventory({ ...inventory, lowStockThreshold: Number(event.target.value) })}
                disabled={disabled}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="attention">Order attention window (hours)</Label>
              <Input
                id="attention"
                type="number"
                min="1"
                value={finance.orderAttentionHours}
                onChange={(event) => setFinance({ ...finance, orderAttentionHours: Number(event.target.value) })}
                disabled={disabled}
              />
            </div>
          </CardContent>
        </Card>
      </div>

      {canManage ? (
        <div className="flex justify-end lg:col-span-2">
          <Button type="submit" loading={pending}>
            <Save className="size-4" /> Save settings
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground lg:col-span-2">Your role can view these settings but not change them.</p>
      )}
    </form>
  );
}
