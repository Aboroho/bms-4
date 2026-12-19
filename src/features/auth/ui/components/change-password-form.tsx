'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { applyServerFieldErrors, focusOnInvalid } from '@/lib/forms/focus';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/shared/form-field';
import { changePasswordAction } from '@/features/auth/server/actions';

const schema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: z.string().min(8, 'Use at least 8 characters'),
    confirmPassword: z.string().min(1, 'Re-enter the new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] });
type FormValues = z.infer<typeof schema>;

export function ChangePasswordForm({ forced = false }: { forced?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' } });

  const onSubmit = form.handleSubmit(async (values) => {
    setPending(true);
    const result = await changePasswordAction(values);
    setPending(false);
    if (result.ok) {
      toast.success('Password updated. Please sign in again with your new password.');
      router.push('/login');
      router.refresh();
      return;
    }
    if (result.fieldErrors) {
      const fields: Record<string, string[]> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (field === 'currentPassword' || field === 'newPassword' || field === 'confirmPassword') fields[field] = messages;
      }
      applyServerFieldErrors(form, fields, ['currentPassword', 'newPassword', 'confirmPassword']);
    }
    toast.error(result.error);
  }, focusOnInvalid(form));

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {forced ? (
        <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
          Your account is using a temporary password. Set a new password to continue.
        </p>
      ) : null}
      <FormField id="currentPassword" label="Current password" required error={form.formState.errors.currentPassword?.message}>
        <Input id="currentPassword" type="password" autoComplete="current-password" {...form.register('currentPassword')} />
      </FormField>
      <FormField id="newPassword" label="New password" required hint="At least 8 characters." error={form.formState.errors.newPassword?.message}>
        <Input id="newPassword" type="password" autoComplete="new-password" {...form.register('newPassword')} />
      </FormField>
      <FormField id="confirmPassword" label="Confirm new password" required error={form.formState.errors.confirmPassword?.message}>
        <Input id="confirmPassword" type="password" autoComplete="new-password" {...form.register('confirmPassword')} />
      </FormField>
      <Button type="submit" loading={pending}>
        <KeyRound className="size-4" /> Update password
      </Button>
    </form>
  );
}
