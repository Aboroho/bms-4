import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { KeyRound } from 'lucide-react-native';
import { ApiError, apiAction } from '@/api/client';
import { useAuth } from '@/store/auth';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input } from '@/components/ui/inputs';

/**
 * Forced password rotation.
 *
 * Accounts flagged `mustChangePassword` are routed here before anything else;
 * the backend revokes every session on success, so we re-fetch `me` (which
 * clears the flag) and continue into the app.
 */
const schema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: z
      .string()
      .min(8, 'New password must be at least 8 characters')
      .max(128, 'Password is too long'),
    confirmPassword: z.string().min(1, 'Confirm the new password'),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((value) => value.newPassword !== value.currentPassword, {
    message: 'New password must differ from the current one',
    path: ['newPassword'],
  });

export default function ChangePasswordScreen() {
  const refreshMe = useAuth((s) => s.refreshMe);
  const signOut = useAuth((s) => s.signOut);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (submitting) return;
    setFormError(null);
    const parsed = schema.safeParse({ currentPassword, newPassword, confirmPassword });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] = issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await apiAction('auth/change-password', parsed.data);
      // The backend revoked this session: sign out locally, then sign in fresh
      // is not possible without credentials — instead the flag on `me` has been
      // cleared for future sessions, so ask the user to sign in again.
      await signOut();
      router.replace('/login');
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
        if (error.fieldErrors) {
          const next: Record<string, string> = {};
          for (const [key, messages] of Object.entries(error.fieldErrors)) next[key] = messages[0];
          setErrors(next);
        }
      } else {
        setFormError('Could not change the password. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScrollView className="flex-1 bg-background" contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
      <View className="flex-1 justify-center px-7 gap-6 py-16">
        <View className="gap-1.5">
          <View className="h-14 w-14 rounded-2xl bg-primary items-center justify-center mb-3">
            <KeyRound size={26} color="#FFFFFF" />
          </View>
          <UText className="text-2xl font-extrabold">Change your password</UText>
          <UText variant="caption">
            Your account must change its password before continuing. Existing sessions are revoked once it changes.
          </UText>
        </View>

        {formError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{formError}</UText>
          </View>
        )}

        <View className="gap-4">
          <Field label="Current password" required error={errors.currentPassword}>
            <Input
              value={currentPassword}
              onChangeText={setCurrentPassword}
              secureTextEntry
              autoComplete="current-password"
              error={Boolean(errors.currentPassword)}
            />
          </Field>
          <Field label="New password" required error={errors.newPassword} hint="At least 8 characters, different from the current one.">
            <Input
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
              autoComplete="new-password"
              error={Boolean(errors.newPassword)}
            />
          </Field>
          <Field label="Confirm new password" required error={errors.confirmPassword}>
            <Input
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              autoComplete="new-password"
              error={Boolean(errors.confirmPassword)}
            />
          </Field>
        </View>

        <View className="gap-2">
          <Button size="lg" loading={submitting} onPress={submit}>
            Change password & continue
          </Button>
          <Button variant="ghost" size="md" onPress={() => signOut()}>
            Sign out instead
          </Button>
        </View>
        <UText variant="caption" className="text-center">
          You will be asked to sign in again with the new password.
        </UText>
      </View>
    </ScrollView>
  );
}
