'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { createStoreAction, updateStoreAction } from '@/features/admin/server/actions';

export type StoreRecord = {
  id: string;
  name: string;
  code: string;
  type: 'STORE' | 'WAREHOUSE';
  address: string | null;
  phone: string | null;
  defaultDeliveryCharge: string;
};

/**
 * Store creation and editing. The form edits exactly the Store model's fields:
 * name, code, type, address, phone and the default delivery charge. Codes are
 * unique — the server rejects duplicates and the field error lands here.
 */
export function StoreDialog({ store, mode }: { store?: StoreRecord; mode: 'create' | 'edit' }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState(store?.name ?? '');
  const [code, setCode] = React.useState(store?.code ?? '');
  const [type, setType] = React.useState<'STORE' | 'WAREHOUSE'>(store?.type ?? 'STORE');
  const [address, setAddress] = React.useState(store?.address ?? '');
  const [phone, setPhone] = React.useState(store?.phone ?? '');
  const [deliveryCharge, setDeliveryCharge] = React.useState(store?.defaultDeliveryCharge ?? '0');
  const [fieldError, setFieldError] = React.useState<string | undefined>();
  const [pending, startTransition] = React.useTransition();

  React.useEffect(() => {
    if (!open) return;
    setName(store?.name ?? '');
    setCode(store?.code ?? '');
    setType(store?.type ?? 'STORE');
    setAddress(store?.address ?? '');
    setPhone(store?.phone ?? '');
    setDeliveryCharge(store?.defaultDeliveryCharge ?? '0');
    setFieldError(undefined);
  }, [open, store]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const payload = { name, code, type, address, phone, defaultDeliveryCharge: deliveryCharge };
      const result = store
        ? await updateStoreAction({ ...payload, storeId: store.id })
        : await createStoreAction(payload);
      if (result.ok) {
        toast.success(mode === 'create' ? 'Store created.' : 'Store updated.');
        setOpen(false);
        router.refresh();
      } else {
        const first = result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] : undefined;
        setFieldError(first);
        toast.error(first ?? result.error);
      }
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        {mode === 'create' ? (
          <>
            <DialogTrigger asChild>
              <Button className="hidden md:inline-flex">
                <Plus className="size-4" /> Add store
              </Button>
            </DialogTrigger>
            <DialogTrigger asChild>
              <MobileCreateFabButton label="Add store" />
            </DialogTrigger>
          </>
        ) : (
          <DialogTrigger asChild>
            <Button size="sm" variant="ghost">
              <Pencil className="size-3.5" /> Edit
            </Button>
          </DialogTrigger>
        )}
      </Dialog>
      <ResponsiveDialog
        mobileDefaultHeight={0.6}
        open={open}
        onOpenChange={setOpen}
        title={mode === 'create' ? 'Add a store' : `Edit ${store?.name}`}
        description="The code identifies this store on documents and must be unique. The default delivery charge applies when no district rule matches."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="store-form" loading={pending}>
              {mode === 'create' ? 'Create store' : 'Save changes'}
            </Button>
          </>
        }
      >
        <form id="store-form" onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="store-name">Store name</Label>
              <Input id="store-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={150} placeholder="Main Showroom" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="store-code">Code</Label>
              <Input
                id="store-code"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                required
                maxLength={30}
                placeholder="MAIN-01"
                className="font-mono uppercase"
                aria-describedby={fieldError ? 'store-code-error' : undefined}
              />
              {fieldError ? <p id="store-code-error" className="text-xs text-destructive">{fieldError}</p> : null}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="store-type">Type</Label>
              <Select value={type} onValueChange={(value) => setType(value as 'STORE' | 'WAREHOUSE')}>
                <SelectTrigger id="store-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="STORE">Store</SelectItem>
                  <SelectItem value="WAREHOUSE">Warehouse</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="store-charge">Default delivery charge</Label>
              <Input
                id="store-charge"
                inputMode="decimal"
                value={deliveryCharge}
                onChange={(event) => setDeliveryCharge(event.target.value)}
                placeholder="0.00"
                className="tabular-nums"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="store-address">Address</Label>
            <Textarea id="store-address" value={address} onChange={(event) => setAddress(event.target.value)} maxLength={500} rows={2} placeholder="House, road, area, city" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="store-phone">Phone</Label>
            <Input id="store-phone" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={30} placeholder="01XXXXXXXXX" className="tabular-nums" />
          </div>
        </form>
      </ResponsiveDialog>
    </>
  );
}
