import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Plus, Trash2 } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { isValidAmount, todayBusinessDate } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useCreatePurchase, usePurchaseOptions, useUpdatePurchase } from '@/features/purchases/api';
import { useStoreContext } from '@/features/stores/api';
import { ProductPickerSheet, type PickedItem } from '@/components/shared/product-picker';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

type Line = { key: string; stockItemId: string; sku: string; title: string; quantity: number; plannedUnitCost: string };

export function PurchaseForm({ mode, purchaseId, initial }: {
  mode: 'create' | 'edit';
  purchaseId?: string;
  initial?: { purchaseDate: string; supplierId: string | null; supplierName: string; note: string; declaredTotal: string; extraCharge: string; expectedVersion: number };
}) {
  const me = useAuth((s) => s.me);
  const canCost = can(me, 'costs.view');
  const storeContext = useStoreContext();
  const options = usePurchaseOptions(storeContext.activeStoreId);
  const createPurchase = useCreatePurchase();
  const updatePurchase = useUpdatePurchase(purchaseId ?? '');

  const [storeId, setStoreId] = useState<string | null>(storeContext.activeStoreId);
  const [purchaseDate, setPurchaseDate] = useState(initial?.purchaseDate?.slice(0, 10) ?? todayBusinessDate());
  const [supplierId, setSupplierId] = useState<string | null>(initial?.supplierId ?? null);
  const [supplierName, setSupplierName] = useState(initial?.supplierName ?? '');
  const [supplierContactPerson, setSupplierContactPerson] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [declaredTotal, setDeclaredTotal] = useState(initial?.declaredTotal ?? '');
  const [extraCharge, setExtraCharge] = useState(initial?.extraCharge ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [lines, setLines] = useState<Line[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const supplierOptions = useMemo(
    () => [
      { value: '', label: '— Custom name below —' },
      ...(options.data?.suppliers ?? []).map((supplier) => ({ value: supplier.id, label: supplier.name })),
    ],
    [options.data],
  );

  const addLine = (item: PickedItem) => {
    setLines((current) => {
      const existing = current.find((line) => line.stockItemId === item.stockItemId);
      if (existing) {
        return current.map((line) => (line.stockItemId === item.stockItemId ? { ...line, quantity: line.quantity + 1 } : line));
      }
      return [
        ...current,
        {
          key: `${item.stockItemId}-${Date.now()}`,
          stockItemId: item.stockItemId,
          sku: item.sku,
          title: item.title,
          quantity: 1,
          plannedUnitCost: item.defaultCost ?? '',
        },
      ];
    });
  };

  const submit = async () => {
    setSubmitError(null);
    const next: Record<string, string> = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) next.purchaseDate = 'Enter a valid date';
    if (supplierId == null && !supplierName.trim() && mode === 'create') next.supplierName = 'Choose a supplier or type a name';
    if (declaredTotal && !isValidAmount(declaredTotal)) next.declaredTotal = 'Enter a valid amount';
    if (extraCharge && !isValidAmount(extraCharge)) next.extraCharge = 'Enter a valid amount';
    if (mode === 'create') {
      if (lines.length === 0 || lines.every((line) => line.quantity <= 0)) next.lines = 'Add at least one item with a quantity';
      if (lines.some((line) => line.plannedUnitCost && !isValidAmount(line.plannedUnitCost))) next.lines = 'Costs must be valid amounts';
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    try {
      if (mode === 'create') {
        const result = await createPurchase.mutateAsync({
          storeId: storeId ?? '',
          purchaseDate,
          supplierId: supplierId || null,
          supplierName: supplierName.trim() || null,
          supplierContactPerson: supplierContactPerson.trim() || null,
          supplierPhone: supplierPhone.trim() || null,
          supplierInvoiceNo: supplierInvoiceNo.trim() || null,
          declaredTotal: canCost ? declaredTotal || null : null,
          extraCharge: canCost ? extraCharge || null : null,
          note: note.trim() || null,
          lines: lines
            .filter((line) => line.quantity > 0)
            .map((line) => ({
              stockItemId: line.stockItemId,
              quantity: line.quantity,
              plannedUnitCost: canCost ? line.plannedUnitCost || null : null,
            })),
        });
        router.replace({ pathname: '/purchases/[id]', params: { id: result.id } } as never);
      } else {
        await updatePurchase.mutateAsync({
          expectedVersion: initial?.expectedVersion ?? 0,
          purchaseDate,
          supplierId: supplierId || null,
          supplierName: supplierName.trim() || null,
          supplierContactPerson: supplierContactPerson.trim() || null,
          supplierPhone: supplierPhone.trim() || null,
          supplierInvoiceNo: supplierInvoiceNo.trim() || null,
          declaredTotal: canCost ? declaredTotal || null : null,
          extraCharge: canCost ? extraCharge || null : null,
          note: note.trim() || null,
        });
        router.back();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save the purchase.');
      }
    }
  };

  if (options.isLoading) {
    return (
      <View className="flex-1">
        <AppHeader title={mode === 'create' ? 'New purchase' : 'Edit purchase'} />
        <Spinner />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}
        {options.isError && <ErrorState error={options.error} onRetry={() => options.refetch()} compact />}

        <SectionCard title="Purchase info">
          {mode === 'create' && (
            <Field label="Receiving store" required error={errors.storeId}>
              <Select
                value={storeId}
                onChange={setStoreId}
                options={(options.data?.stores ?? storeContext.stores).map((store) => ({ value: store.id, label: store.name }))}
                disabled={(options.data?.stores ?? storeContext.stores).length <= 1}
              />
            </Field>
          )}
          <Field label="Purchase date" required error={errors.purchaseDate}>
            <Input value={purchaseDate} onChangeText={setPurchaseDate} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
          </Field>
          {(options.data?.suppliers.length ?? 0) > 0 && (
            <Field label="Supplier (directory)">
              <Select value={supplierId} onChange={(value) => setSupplierId(value || null)} options={supplierOptions} placeholder="Choose or type below" searchable />
            </Field>
          )}
          <Field label="Supplier name" required={!supplierId} error={errors.supplierName} hint="Snapshot kept on the purchase even if the supplier record changes later.">
            <Input value={supplierName} onChangeText={setSupplierName} editable={!supplierId} placeholder={supplierId ? 'From directory' : 'ABC Supply'} />
          </Field>
          <Field label="Contact person (optional)">
            <Input value={supplierContactPerson} onChangeText={setSupplierContactPerson} />
          </Field>
          <Field label="Supplier phone (optional)">
            <Input value={supplierPhone} onChangeText={setSupplierPhone} keyboardType="phone-pad" />
          </Field>
          <Field label="Supplier invoice no. (optional)">
            <Input value={supplierInvoiceNo} onChangeText={setSupplierInvoiceNo} />
          </Field>
        </SectionCard>

        {mode === 'create' ? (
          <SectionCard
            title={`Items (${lines.length})`}
            action={
              <Button variant="outline" size="sm" icon={<Plus size={15} color="#101828" />} onPress={() => setPickerOpen(true)}>
                Add item
              </Button>
            }
          >
            {errors.lines && (
              <UText variant="caption" className="text-destructive">
                {errors.lines}
              </UText>
            )}
            {lines.length === 0 && <UText variant="caption">Zero-quantity rows are discarded by the server.</UText>}
            {lines.map((line, index) => (
              <View key={line.key} className="rounded-xl border border-border p-3 gap-2">
                <View className="flex-row items-start gap-2">
                  <View className="flex-1 gap-0.5">
                    <UText className="font-medium" numberOfLines={2}>
                      {line.title}
                    </UText>
                    <UText variant="caption">{line.sku}</UText>
                  </View>
                  <IconButton size="sm" icon={<Trash2 size={16} color="#D92D20" />} onPress={() => setLines((current) => current.filter((_, i) => i !== index))} />
                </View>
                <View className="flex-row gap-2">
                  <View className="w-24">
                    <Field label="Qty">
                      <Input
                        value={String(line.quantity)}
                        onChangeText={(value) =>
                          setLines((current) => current.map((row, i) => (i === index ? { ...row, quantity: Number(value.replace(/\D/g, '')) || 0 } : row)))
                        }
                        keyboardType="number-pad"
                      />
                    </Field>
                  </View>
                  {canCost && (
                    <View className="flex-1">
                      <Field label="Planned unit cost">
                        <Input
                          value={line.plannedUnitCost}
                          onChangeText={(value) => setLines((current) => current.map((row, i) => (i === index ? { ...row, plannedUnitCost: value } : row)))}
                          keyboardType="decimal-pad"
                        />
                      </Field>
                    </View>
                  )}
                </View>
              </View>
            ))}
          </SectionCard>
        ) : (
          <SectionCard title="Line items">
            <UText variant="caption">Lines on an existing purchase are updated through receiving, not the header edit.</UText>
          </SectionCard>
        )}

        {canCost && (
          <SectionCard title="Costs">
            <Field label="Declared total (optional)" error={errors.declaredTotal}>
              <Input value={declaredTotal} onChangeText={setDeclaredTotal} keyboardType="decimal-pad" />
            </Field>
            <Field label="Extra charge (optional)" error={errors.extraCharge}>
              <Input value={extraCharge} onChangeText={setExtraCharge} keyboardType="decimal-pad" />
            </Field>
          </SectionCard>
        )}

        <SectionCard title="Notes">
          <Field label="Note (optional)">
            <Textarea value={note} onChangeText={setNote} maxLength={1000} />
          </Field>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={createPurchase.isPending || updatePurchase.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          {mode === 'create' ? 'Create purchase' : 'Save changes'}
        </Button>
      </View>

      <ProductPickerSheet open={pickerOpen} onClose={() => setPickerOpen(false)} onAdd={addLine} mode="purchase" />
    </KeyboardAvoidingView>
  );
}
