import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { ApiError } from '@/api/client';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { formatDateTime, formatMoney } from '@/lib';
import { statusLabel, statusTone } from '@/lib/status';
import { useChangeLineStatuses, useReturnsContext, useRefreshOrderVersion } from '@/features/orders/api';
import {
  useCancelExchangeLink,
  useCancelExchangeOrder,
  useReceiveExchangeGoods,
  useReceiveReturn,
  useRecordRefund,
} from '@/features/returns/api';
import { useStoreContext } from '@/features/stores/api';
import type { OrderDetail, ReturnEntry, ExchangeLink } from '@/api/types';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge, Dialog, Sheet } from '@/components/ui/overlays';
import { SectionCard } from '@/components/shared/layout';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

const REASON_KINDS = [
  { value: 'CUSTOMER_REJECTED', label: 'Customer rejected' },
  { value: 'WRONG_SIZE', label: 'Wrong size' },
  { value: 'DEFECTIVE', label: 'Defective item' },
  { value: 'WRONG_ITEM', label: 'Wrong item' },
  { value: 'COURIER_RETURN', label: 'Courier return' },
  { value: 'OTHER', label: 'Other' },
];

const REFUND_METHODS = [
  { value: 'CASH', label: 'Cash' },
  { value: 'BKASH', label: 'bKash' },
  { value: 'NAGAD', label: 'Nagad' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'OTHER', label: 'Other' },
];

const REFUND_REASONS = [
  { value: 'RETURNED_ITEM', label: 'Returned item' },
  { value: 'PRICE_ADJUSTMENT', label: 'Price adjustment' },
  { value: 'EXCHANGE_SETTLEMENT', label: 'Exchange settlement' },
  { value: 'EXCHANGE_GOODS_NOT_RETURNED', label: 'Exchange goods not returned' },
  { value: 'OTHER', label: 'Other' },
];

function outstanding(entry: ReturnEntry): number {
  return Math.max(0, entry.quantity - (entry.receivedQuantity ?? 0));
}

function linkOutstanding(link: ExchangeLink): number {
  const received = link.goodsReceivedQuantity ?? 0;
  return Math.max(0, link.quantity - received);
}

/**
 * Returns & exchanges tab:
 *  - start a return (line quantities → RETURN_PROCESSING),
 *  - receive returned goods with disposition,
 *  - record refunds against collected money,
 *  - run the exchange flow (selection → draft → replacement order screen),
 *  - receive or cancel exchange goods/links.
 */
export function ReturnsPanel({ order }: { order: OrderDetail }) {
  const me = useAuth((s) => s.me);
  const context = useReturnsContext(order.id);
  const storeContext = useStoreContext();
  const refreshVersion = useRefreshOrderVersion(order.id);

  const startReturn = useChangeLineStatuses(order.id);
  const receiveReturn = useReceiveReturn();
  const recordRefund = useRecordRefund(order.id);
  const receiveExchange = useReceiveExchangeGoods();
  const cancelLink = useCancelExchangeLink(order.id);
  const cancelExchangeOrder = useCancelExchangeOrder();

  const [returnOpen, setReturnOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [exchangeGoodsOpen, setExchangeGoodsOpen] = useState(false);
  const [cancelLinkOpen, setCancelLinkOpen] = useState<string | null>(null);
  const [cancelExchangeOpen, setCancelExchangeOpen] = useState<string | null>(null);

  const [returnQtys, setReturnQtys] = useState<Record<string, string>>({});
  const [returnKind, setReturnKind] = useState('CUSTOMER_REJECTED');
  const [returnNote, setReturnNote] = useState('');
  const [returnStore, setReturnStore] = useState<string | null>(null);
  const [receiptQtys, setReceiptQtys] = useState<Record<string, string>>({});
  const [receiptDisposition, setReceiptDisposition] = useState<Record<string, string>>({});
  const [exchangeReceiptQtys, setExchangeReceiptQtys] = useState<Record<string, string>>({});
  const [exchangeReceiptDisposition, setExchangeReceiptDisposition] = useState<Record<string, string>>({});
  const [refundAmount, setRefundAmount] = useState('');
  const [refundMethod, setRefundMethod] = useState('CASH');
  const [refundReason, setRefundReason] = useState('RETURNED_ITEM');
  const [refundNote, setRefundNote] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (context.isLoading) return <Spinner />;
  if (context.isError || !context.data) {
    return <ErrorState error={context.error} onRetry={() => context.refetch()} compact />;
  }

  const data = context.data;
  const canRefund = data.canRefund && can(me, 'refunds.record');
  const canReceive = data.openReturns > 0 && can(me, 'returns.manage');
  const canExchangeGoods =
    (data.order.exchangeLinks ?? []).some((link) => link.status !== 'CANCELLED' && linkOutstanding(link) > 0) &&
    can(me, 'exchanges.manage');

  const returnableLines = data.lines.filter((line) => line.returnable > 0 && ['DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'DAMAGED', 'PARTIALLY_DELIVERED'].includes(line.status));
  const openEntries = data.order.returnEntries.filter((entry) => entry.status !== 'CANCELLED' && outstanding(entry) > 0);
  const openLinks = (data.order.exchangeLinks ?? []).filter((link) => link.status !== 'CANCELLED');

  const defaultStore = returnStore ?? storeContext.activeStoreId;

  const submitStartReturn = () => {
    setError(null);
    const changes = returnableLines
      .map((line) => ({ orderLineId: line.id, quantity: Number(returnQtys[line.id] ?? 0), status: 'RETURN_PROCESSING' }))
      .filter((change) => change.quantity > 0);
    if (changes.length === 0) {
      setError('Enter at least one quantity.');
      return;
    }
    if (returnKind === 'OTHER' && returnNote.trim().length === 0) {
      setError('Explain the reason when you choose Other.');
      return;
    }
    startReturn.mutate(
      {
        expectedVersion: order.version,
        reason: returnNote.trim() || `${REASON_KINDS.find((kind) => kind.value === returnKind)?.label}`,
        reasonKind: returnKind,
        changes,
      },
      {
        onSuccess: () => {
          setReturnOpen(false);
          setReturnQtys({});
          setReturnNote('');
        },
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409) {
            setError(`${err.message} Refresh the order and retry.`);
            refreshVersion.mutate();
          } else {
            setError(err instanceof ApiError ? err.message : 'Could not start the return.');
          }
        },
      },
    );
  };

  const submitReceive = () => {
    setError(null);
    if (!defaultStore) {
      setError('Choose a store.');
      return;
    }
    const receipts = openEntries
      .map((entry) => ({
        returnEntryId: entry.id,
        quantity: Number(receiptQtys[entry.id] ?? outstanding(entry)),
        disposition: (receiptDisposition[entry.id] ?? 'RESTOCKED') as 'RESTOCKED' | 'DAMAGED',
      }))
      .filter((receipt) => receipt.quantity > 0);
    if (receipts.length === 0) {
      setError('Enter at least one received quantity.');
      return;
    }
    receiveReturn.mutate(
      { storeId: defaultStore, receipts, note: null },
      {
        onSuccess: () => {
          setReceiveOpen(false);
          setReceiptQtys({});
        },
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not receive the returns.'),
      },
    );
  };

  const submitRefund = () => {
    setError(null);
    recordRefund.mutate(
      {
        amount: refundAmount.trim(),
        method: refundMethod,
        reasonKind: refundReason,
        note: refundNote.trim() || null,
      },
      {
        onSuccess: () => {
          setRefundOpen(false);
          setRefundAmount('');
          setRefundNote('');
        },
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not record the refund.'),
      },
    );
  };

  const submitExchangeGoods = () => {
    setError(null);
    if (!defaultStore) {
      setError('Choose a store.');
      return;
    }
    const receipts = openLinks
      .filter((link) => linkOutstanding(link) > 0)
      .map((link) => ({
        exchangeLinkId: link.id,
        quantity: Number(exchangeReceiptQtys[link.id] ?? linkOutstanding(link)),
        disposition: (exchangeReceiptDisposition[link.id] ?? 'RESTOCKED') as 'RESTOCKED' | 'DAMAGED',
      }))
      .filter((receipt) => receipt.quantity > 0);
    if (receipts.length === 0) {
      setError('Enter at least one quantity.');
      return;
    }
    receiveExchange.mutate(
      { storeId: defaultStore, receipts, note: null },
      {
        onSuccess: () => {
          setExchangeGoodsOpen(false);
          setExchangeReceiptQtys({});
        },
        onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not receive the exchange goods.'),
      },
    );
  };

  const startExchange = () => {
    setError(null);
    const selections = returnableLines
      .map((line) => ({ orderLineId: line.id, quantity: Number(returnQtys[line.id] ?? 0) }))
      .filter((selection) => selection.quantity > 0);
    if (selections.length === 0) {
      setError('Select the delivered quantities being exchanged.');
      return;
    }
    router.push({
      pathname: '/orders/exchange',
      params: { orderId: order.id, selections: JSON.stringify(selections) },
    } as never);
  };

  return (
    <View className="gap-3">
      {/* Refund summary */}
      <SectionCard title="Money">
        <View className="flex-row justify-between gap-3">
          <View className="flex-1 gap-0.5">
            <UText variant="caption">Collected</UText>
            <UText className="font-bold">{formatMoney(data.paid)}</UText>
          </View>
          <View className="flex-1 gap-0.5">
            <UText variant="caption">Refundable</UText>
            <UText className="font-bold text-success">{formatMoney(data.refundable)}</UText>
          </View>
          <View className="flex-1 gap-0.5">
            <UText variant="caption">Open returns</UText>
            <UText className="font-bold">{data.openReturns}</UText>
          </View>
        </View>
        {data.order.refunds.length > 0 && (
          <View className="gap-1.5 mt-1 pt-2 border-t border-border">
            {data.order.refunds.map((refund) => (
              <View key={refund.id} className="flex-row items-center justify-between gap-2">
                <UText variant="caption" numberOfLines={1} className="flex-1">
                  {refund.code ?? 'Refund'} · {statusLabel(refund.method)} · {refund.reasonKind ? statusLabel(refund.reasonKind) : ''}
                </UText>
                <UText className="text-xs font-semibold text-destructive">−{formatMoney(refund.amount)}</UText>
              </View>
            ))}
          </View>
        )}
        <View className="flex-row gap-2 mt-1">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            disabled={!canRefund}
            onPress={() => {
              setRefundAmount(data.refundable);
              setError(null);
              setRefundOpen(true);
            }}
          >
            Record refund
          </Button>
        </View>
        {!data.canRefund && (
          <UText variant="caption">Refunds are not allowed while the order is in {statusLabel(data.order.internalStatus)}.</UText>
        )}
      </SectionCard>

      {/* Return lifecycle */}
      <SectionCard title="Returns">
        {data.order.returnEntries.length === 0 && openEntries.length === 0 && (
          <UText variant="caption">No return entries on this order.</UText>
        )}
        {data.order.returnEntries.map((entry) => (
          <View key={entry.id} className="flex-row items-center justify-between gap-2 py-1">
            <View className="flex-1 gap-0.5">
              <UText className="text-sm font-medium" numberOfLines={1}>
                {entry.code ?? 'Return'} · {entry.quantity} unit(s)
              </UText>
              <UText variant="caption">
                {statusLabel(entry.status)}
                {entry.reasonKind ? ` · ${statusLabel(entry.reasonKind)}` : ''} · {formatDateTime(entry.createdAt)}
              </UText>
            </View>
            <Badge tone={outstanding(entry) > 0 ? 'warning' : 'success'}>
              {outstanding(entry) > 0 ? `${outstanding(entry)} due` : 'Received'}
            </Badge>
          </View>
        ))}
        <View className="flex-row gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            disabled={!data.canStartReturn || !can(me, 'returns.manage')}
            onPress={() => {
              setReturnQtys({});
              setError(null);
              setReturnOpen(true);
            }}
          >
            Start return
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            disabled={!canReceive}
            onPress={() => {
              setReceiptQtys({});
              setError(null);
              setReceiveOpen(true);
            }}
          >
            Receive goods
          </Button>
        </View>
        {data.pendingInspection > 0 && (
          <UText variant="caption" className="text-warning">
            {data.pendingInspection} unit(s) awaiting inspection.
          </UText>
        )}
      </SectionCard>

      {/* Exchanges */}
      <SectionCard title="Exchanges">
        {openLinks.length === 0 && (data.order.exchangeOrders ?? []).length === 0 && (
          <UText variant="caption">No exchanges on this order.</UText>
        )}
        {openLinks.map((link) => (
          <View key={link.id} className="rounded-xl border border-border p-2.5 gap-1">
            <View className="flex-row items-center justify-between gap-2">
              <UText className="text-sm font-medium flex-1" numberOfLines={1}>
                {link.originalLine?.productTitle ?? 'Original item'}
                {link.originalLine?.variantLabel ? ` · ${link.originalLine.variantLabel}` : ''}
              </UText>
              <Badge tone={statusTone(link.status)}>{statusLabel(link.status)}</Badge>
            </View>
            <UText variant="caption">
              {link.quantity} unit(s)
              {link.exchangeOrder ? ` → ${link.exchangeOrder.code}` : ''}
              {linkOutstanding(link) > 0 ? ` · ${linkOutstanding(link)} goods outstanding` : ' · goods received'}
            </UText>
            <View className="flex-row gap-2 mt-1">
              <Button
                variant="ghost"
                size="sm"
                onPress={() => {
                  setCancelReason('');
                  setError(null);
                  setCancelLinkOpen(link.id);
                }}
                labelClassName="text-destructive"
              >
                Cancel link
              </Button>
              {link.exchangeOrder && (
                <Button variant="ghost" size="sm" onPress={() => router.push({ pathname: '/orders/[id]', params: { id: link.exchangeOrder!.id } })}>
                  Open replacement
                </Button>
              )}
            </View>
          </View>
        ))}
        {(data.order.exchangeOrders ?? []).map((exchangeOrder) => (
          <Pressable
            key={exchangeOrder.id}
            onPress={() => router.push({ pathname: '/orders/[id]', params: { id: exchangeOrder.id } })}
            className="flex-row items-center justify-between gap-2 py-1"
          >
            <UText className="text-sm font-medium flex-1" numberOfLines={1}>
              {exchangeOrder.code}
            </UText>
            <Badge tone={statusTone(exchangeOrder.internalStatus)}>{statusLabel(exchangeOrder.internalStatus)}</Badge>
          </Pressable>
        ))}
        <View className="flex-row gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            disabled={!data.canExchange || !can(me, 'exchanges.manage')}
            onPress={() => {
              setReturnQtys({});
              setError(null);
              setReturnOpen(true);
            }}
          >
            Start exchange
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            disabled={!canExchangeGoods}
            onPress={() => {
              setExchangeReceiptQtys({});
              setError(null);
              setExchangeGoodsOpen(true);
            }}
          >
            Receive exchange goods
          </Button>
        </View>
        {(data.order.exchangeOrders ?? []).length > 0 && can(me, 'exchanges.manage') && (
          <Button
            variant="ghost"
            size="sm"
            labelClassName="text-destructive"
            onPress={() => {
              setCancelReason('');
              setCancelExchangeOpen(data.order.exchangeOrders![0].id);
            }}
          >
            Cancel a replacement order…
          </Button>
        )}
      </SectionCard>

      {error && (
        <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-3 py-2.5">
          <UText className="text-destructive text-sm">{error}</UText>
        </View>
      )}

      {/* Start return / exchange selection */}
      <Sheet
        open={returnOpen}
        onClose={() => setReturnOpen(false)}
        title={data.canExchange && data.canStartReturn ? 'Select quantities (return or exchange)' : 'Start return'}
        footer={
          <View className="gap-2">
            <Button loading={startReturn.isPending} onPress={submitStartReturn}>
              Mark as returning
            </Button>
            {data.canExchange && (
              <Button variant="secondary" onPress={startExchange}>
                Continue to exchange…
              </Button>
            )}
          </View>
        }
      >
        <View className="gap-4">
          <UText variant="caption">
            Quantities move to Return processing; receiving the goods happens separately with a disposition.
          </UText>
          {returnableLines.length === 0 && <UText variant="caption">No returnable quantities on this order.</UText>}
          {returnableLines.map((line) => (
            <View key={line.id} className="rounded-xl border border-border p-3 gap-2">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-medium flex-1" numberOfLines={1}>
                  {line.productTitle}
                  {line.variantLabel ? ` · ${line.variantLabel}` : ''}
                </UText>
                <Badge>{line.returnable} left</Badge>
              </View>
              <Field label="Quantity to return">
                <Input
                  value={returnQtys[line.id] ?? ''}
                  onChangeText={(value) => setReturnQtys((current) => ({ ...current, [line.id]: value }))}
                  keyboardType="number-pad"
                  placeholder="0"
                />
              </Field>
            </View>
          ))}
          <Field label="Reason" required>
            <Select value={returnKind} onChange={setReturnKind} options={REASON_KINDS} searchable />
          </Field>
          <Field label={returnKind === 'OTHER' ? 'Explain the reason' : 'Note (optional)'} required={returnKind === 'OTHER'}>
            <Textarea value={returnNote} onChangeText={setReturnNote} maxLength={500} />
          </Field>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Receive returned goods */}
      <Sheet
        open={receiveOpen}
        onClose={() => setReceiveOpen(false)}
        title="Receive returned goods"
        footer={
          <Button loading={receiveReturn.isPending} onPress={submitReceive}>
            Receive & disposition
          </Button>
        }
      >
        <View className="gap-4">
          <Field label="Receiving store" required>
            <Select
              value={defaultStore}
              onChange={setReturnStore}
              options={storeContext.stores.map((store) => ({ value: store.id, label: store.name }))}
            />
          </Field>
          {openEntries.map((entry) => (
            <View key={entry.id} className="rounded-xl border border-border p-3 gap-2">
              <UText className="font-medium">
                {entry.code ?? 'Return'} · {outstanding(entry)} unit(s) outstanding
              </UText>
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <Field label="Received qty">
                    <Input
                      value={receiptQtys[entry.id] ?? String(outstanding(entry))}
                      onChangeText={(value) => setReceiptQtys((current) => ({ ...current, [entry.id]: value }))}
                      keyboardType="number-pad"
                    />
                  </Field>
                </View>
                <View className="flex-1">
                  <Field label="Disposition">
                    <Select
                      value={receiptDisposition[entry.id] ?? 'RESTOCKED'}
                      onChange={(value) => setReceiptDisposition((current) => ({ ...current, [entry.id]: value }))}
                      options={[
                        { value: 'RESTOCKED', label: 'Restock (sellable)' },
                        { value: 'DAMAGED', label: 'Damaged' },
                      ]}
                    />
                  </Field>
                </View>
              </View>
            </View>
          ))}
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Refund */}
      <Sheet
        open={refundOpen}
        onClose={() => setRefundOpen(false)}
        title="Record refund"
        footer={
          <Button loading={recordRefund.isPending} onPress={submitRefund}>
            Record refund
          </Button>
        }
      >
        <View className="gap-4">
          <Field label="Amount (BDT)" required hint={`Refundable: ${formatMoney(data.refundable)}`}>
            <Input value={refundAmount} onChangeText={setRefundAmount} keyboardType="decimal-pad" />
          </Field>
          <Field label="Method" required>
            <Select value={refundMethod} onChange={setRefundMethod} options={REFUND_METHODS} />
          </Field>
          <Field label="Reason kind" required>
            <Select value={refundReason} onChange={setRefundReason} options={REFUND_REASONS} />
          </Field>
          <Field label="Note (optional)">
            <Textarea value={refundNote} onChangeText={setRefundNote} maxLength={500} />
          </Field>
          <UText variant="caption">Refunds above the collected total need the refunds.override permission on the server.</UText>
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Receive exchange goods */}
      <Sheet
        open={exchangeGoodsOpen}
        onClose={() => setExchangeGoodsOpen(false)}
        title="Receive exchange goods"
        footer={
          <Button loading={receiveExchange.isPending} onPress={submitExchangeGoods}>
            Receive goods
          </Button>
        }
      >
        <View className="gap-4">
          <Field label="Receiving store" required>
            <Select
              value={defaultStore}
              onChange={setReturnStore}
              options={storeContext.stores.map((store) => ({ value: store.id, label: store.name }))}
            />
          </Field>
          {openLinks
            .filter((link) => linkOutstanding(link) > 0)
            .map((link) => (
              <View key={link.id} className="rounded-xl border border-border p-3 gap-2">
                <UText className="font-medium">
                  {link.originalLine?.productTitle ?? 'Original item'} · {linkOutstanding(link)} outstanding
                </UText>
                <View className="flex-row gap-2">
                  <View className="flex-1">
                    <Field label="Quantity">
                      <Input
                        value={exchangeReceiptQtys[link.id] ?? String(linkOutstanding(link))}
                        onChangeText={(value) => setExchangeReceiptQtys((current) => ({ ...current, [link.id]: value }))}
                        keyboardType="number-pad"
                      />
                    </Field>
                  </View>
                  <View className="flex-1">
                    <Field label="Disposition">
                      <Select
                        value={exchangeReceiptDisposition[link.id] ?? 'RESTOCKED'}
                        onChange={(value) => setExchangeReceiptDisposition((current) => ({ ...current, [link.id]: value }))}
                        options={[
                          { value: 'RESTOCKED', label: 'Restock' },
                          { value: 'DAMAGED', label: 'Damaged' },
                        ]}
                      />
                    </Field>
                  </View>
                </View>
              </View>
            ))}
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Cancel exchange link */}
      <Dialog
        open={cancelLinkOpen != null}
        onClose={() => setCancelLinkOpen(null)}
        title="Cancel exchange link?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={cancelLink.isPending}
              onPress={() => {
                if (!cancelLinkOpen) return;
                if (cancelReason.trim().length < 5) {
                  setError('Provide at least 5 characters.');
                  return;
                }
                cancelLink.mutate(
                  { exchangeLinkId: cancelLinkOpen, reason: cancelReason.trim() },
                  {
                    onSuccess: () => setCancelLinkOpen(null),
                    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not cancel the link.'),
                  },
                );
              }}
            >
              Cancel link
            </Button>
            <Button variant="outline" onPress={() => setCancelLinkOpen(null)}>
              Keep link
            </Button>
          </View>
        }
      >
        <UText variant="caption">Stock and order rules for the linked replacement are re-checked by the server.</UText>
        <Field label="Reason" required>
          <Textarea value={cancelReason} onChangeText={setCancelReason} maxLength={500} />
        </Field>
      </Dialog>

      {/* Cancel replacement order */}
      <Dialog
        open={cancelExchangeOpen != null}
        onClose={() => setCancelExchangeOpen(null)}
        title="Cancel replacement order?"
        footer={
          <View className="gap-2">
            <Button
              variant="destructive"
              loading={cancelExchangeOrder.isPending}
              onPress={() => {
                if (!cancelExchangeOpen) return;
                if (cancelReason.trim().length < 5) {
                  setError('Provide at least 5 characters.');
                  return;
                }
                cancelExchangeOrder.mutate(
                  { exchangeOrderId: cancelExchangeOpen, reason: cancelReason.trim() },
                  {
                    onSuccess: () => setCancelExchangeOpen(null),
                    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not cancel the replacement.'),
                  },
                );
              }}
            >
              Cancel replacement
            </Button>
            <Button variant="outline" onPress={() => setCancelExchangeOpen(null)}>
              Keep replacement
            </Button>
          </View>
        }
      >
        <UText variant="caption">
          Restoring the original quantities and any refund are handled by the server transaction.
        </UText>
        <Field label="Reason" required>
          <Textarea value={cancelReason} onChangeText={setCancelReason} maxLength={500} />
        </Field>
      </Dialog>
    </View>
  );
}
