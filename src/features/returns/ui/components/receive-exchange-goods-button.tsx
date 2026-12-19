'use client';

import * as React from 'react';
import { PackageCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { receiveExchangeGoodsAction } from '@/features/returns/server/actions';
import { useRouter } from 'next/navigation';

/** Records the physical receipt of the original goods linked to an exchange. */
export function ReceiveExchangeGoodsButton({
  exchangeLinkId,
  exchangeOrderCode,
  productTitle,
  variantLabel,
  sku,
  quantity,
  storeId,
  storeName,
}: {
  exchangeLinkId: string;
  exchangeOrderCode: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  quantity: number;
  storeId: string;
  storeName: string;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  return (
    <>
      <Button type="button" size="sm" onClick={() => setOpen(true)} disabled={pending}>
        <PackageCheck className="size-4" /> Receive original goods
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Receive ${quantity} original unit${quantity === 1 ? '' : 's'}?`}
        description={
          <>
            Confirm that {productTitle}{variantLabel ? ` · ${variantLabel}` : ''} ({sku}) physically arrived against replacement order {exchangeOrderCode}.
          </>
        }
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>The linked original quantity moves from Exchange processing to Exchanged.</li>
            <li>{quantity} unit{quantity === 1 ? '' : 's'} move from Incoming transit to Available at {storeName}.</li>
            <li>This receipt is separate from delivery of the replacement parcel.</li>
          </ul>
        }
        confirmLabel="Confirm physical receipt"
        cancelLabel="Not received yet"
        tone="default"
        loading={pending}
        onConfirm={() =>
          startTransition(async () => {
            const result = await receiveExchangeGoodsAction({
              exchangeLinkId,
              storeId,
              note: null,
              idempotencyKey: `exchange-receipt-${exchangeLinkId}-${Date.now()}`,
            });
            if (result.ok) {
              toast.success(`${result.data.units} original unit(s) received from ${exchangeOrderCode}.`);
              setOpen(false);
              router.refresh();
            } else {
              toast.error(result.error);
            }
          })
        }
      />
    </>
  );
}
