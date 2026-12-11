import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { z } from 'zod';
import { Eye, EyeOff, LockKeyhole, LogIn, Mail } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { useAuth } from '@/store/auth';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Field, Input } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/overlays';

/**
 * Sign-in screen.
 *
 * The public Better Auth endpoint accepts an email only (usernames are a
 * web-UI convenience), so the form asks for the account email.
 */
const signInSchema = z.object({
  email: z.string().trim().min(1, 'Enter your email').email('Enter a valid email'),
  password: z.string().min(1, 'Enter your password'),
});

export default function LoginScreen() {
  const signIn = useAuth((s) => s.signIn);
  const submitting = useAuth((s) => s.submitting);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<{ email?: string[]; password?: string[] }>({});
  const [formError, setFormError] = useState<string | null>(null);

  const submit = async () => {
    if (submitting) return;
    setFormError(null);
    const parsed = signInSchema.safeParse({ email, password });
    if (!parsed.success) {
      const fieldErrors: { email?: string[]; password?: string[] } = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as 'email' | 'password';
        fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
      }
      setErrors(fieldErrors);
      return;
    }
    setErrors({});
    try {
      const { mustChangePassword } = await signIn(parsed.data.email, parsed.data.password);
      router.replace(mustChangePassword ? '/change-password' : '/(tabs)');
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
        if (error.fieldErrors) setErrors(error.fieldErrors);
      } else {
        setFormError('Sign-in failed. Please try again.');
      }
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      className="flex-1 bg-background"
    >
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <View className="flex-1 justify-center px-7 gap-6">
          <View className="gap-1.5">
            <View className="h-14 w-14 rounded-2xl bg-primary items-center justify-center mb-3">
              <LockKeyhole size={26} color="#FFFFFF" />
            </View>
            <UText className="text-3xl font-extrabold text-foreground">ROMS</UText>
            <UText variant="caption">Retail Operations Management System — sign in to continue.</UText>
          </View>

          {formError && (
            <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
              <UText className="text-destructive text-sm">{formError}</UText>
            </View>
          )}

          <View className="gap-4">
            <Field label="Email" required error={errors.email?.[0]}>
              <Input
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                error={Boolean(errors.email)}
                leftIcon={<Mail size={18} color="#98A2B3" />}
              />
            </Field>
            <Field label="Password" required error={errors.password?.[0]}>
              <Input
                value={password}
                onChangeText={setPassword}
                placeholder="Your password"
                secureTextEntry={!showPassword}
                autoComplete="password"
                error={Boolean(errors.password)}
                leftIcon={<LockKeyhole size={18} color="#98A2B3" />}
                rightIcon={
                  <IconButton
                    onPress={() => setShowPassword((v) => !v)}
                    accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                    icon={showPassword ? <EyeOff size={18} color="#667085" /> : <Eye size={18} color="#667085" />}
                    size="sm"
                  />
                }
              />
            </Field>
          </View>

          <Button size="lg" loading={submitting} onPress={submit} icon={<LogIn size={18} color="#FFFFFF" />}>
            Sign in
          </Button>

          {submitting && (
            <View className="flex-row items-center justify-center gap-2">
              <Spinner className="py-0" />
              <UText variant="caption">Contacting the server…</UText>
            </View>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
