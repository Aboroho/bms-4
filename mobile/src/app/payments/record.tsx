import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { ApiError } from '@/api/client';
import { todayBusinessDate } from '@/lib';
import { useRecordCourierPayment } from '@/features/payments/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';

export default function RecordPaymentScreen() {
  const record = useRecordCourierPayment();

  const [provider, setProvider] = useState('');
  const [paymentId, setPaymentId] = useState('');
  const [paidAt, setPaidAt] = useState(todayBusinessDate());
  const [amount, setAmount] = useState('');
  const [deliveryCharge, setDeliveryCharge] = useState('');
  const [codCharge, setCodCharge] = useState('');
  const [otherCharge, setOtherCharge] = useState('');
  const [returnCharge, setReturnCharge] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const submit = async () => {
    setSubmitError(null);
    const next: Record<string, string> = {};
    if (provider.trim().length < 2) next.provider = 'Enter the courier name';
    if (!paymentId.trim()) next.paymentId = 'Enter the courier payment id';
    if (!amount.trim() || !/^\d+(\.\d{1,2})?$/.test(amount.trim())) next.amount = 'Enter a valid amount';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    try {
      const result = await record.mutateAsync({
        provider: provider.trim(),
        paymentId: paymentId.trim(),
        paidAt: paidAt.trim() || null,
        amount: amount.trim(),
        deliveryCharge: deliveryCharge.trim() || null,
        codCharge: codCharge.trim() || null,
        otherCharge: otherCharge.trim() || null,
        returnCharge: returnCharge.trim() || null,
        note: note.trim() || null,
      });
      router.replace({ pathname: '/payments/[id]', params: { id: result.id } } as never);
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not record the payment.');
      }
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        <SectionCard title="Batch">
          <Field label="Courier / provider" required error={errors.provider} hint="Exactly as the courier names it — this groups future syncs.">
            <Input value={provider} onChangeText={setProvider} placeholder="e.g. Pathao, RedX" />
          </Field>
          <Field label="Courier payment id" required error={errors.paymentId}>
            <Input value={paymentId} onChangeText={setPaymentId} />
          </Field>
          <Field label="Paid at">
            <Input value={paidAt} onChangeText={setPaidAt} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
          </Field>
        </SectionCard>

        <SectionCard title="Money">
          <Field label="Amount received" required error={errors.amount} hint="What the courier actually transferred.">
            <Input value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
          </Field>
          <Field label="Delivery charge deduction">
            <Input value={deliveryCharge} onChangeText={setDeliveryCharge} keyboardType="decimal-pad" />
          </Field>
          <Field label="COD charge deduction">
            <Input value={codCharge} onChangeText={setCodCharge} keyboardType="decimal-pad" />
          </Field>
          <Field label="Other charge deduction">
            <Input value={otherCharge} onChangeText={setOtherCharge} keyboardType="decimal-pad" />
          </Field>
          <Field label="Return charge deduction">
            <Input value={returnCharge} onChangeText={setReturnCharge} keyboardType="decimal-pad" />
          </Field>
          <UText variant="caption">Deductions cannot exceed the amount received — the backend enforces this.</UText>
        </SectionCard>

        <SectionCard title="Note">
          <Field label="Note (optional)">
            <Textarea value={note} onChangeText={setNote} maxLength={500} />
          </Field>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={record.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          Record payment
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
