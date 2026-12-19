'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { focusOnInvalid } from '@/lib/forms/focus';
import { signInAction } from '@/features/auth/server/actions';

const schema = z.object({
  identifier: z.string().trim().min(1, 'Enter your email or username'),
  password: z.string().min(1, 'Enter your password'),
});
type FormValues = z.infer<typeof schema>;

export function LoginForm() {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [showPassword, setShowPassword] = React.useState(false);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { identifier: '', password: '' }, mode: 'onBlur' });

  const onSubmit = form.handleSubmit(async (values) => {
    setPending(true);
    setServerError(null);
    const result = await signInAction(values);
    if (result.ok) {
      router.push(result.data.mustChangePassword ? '/profile?forcePassword=1' : '/overview');
      router.refresh();
    } else {
      setServerError(result.error);
      setPending(false);
      // The server does not say which field was wrong (deliberately), so send
      // the cursor back to the password for the common mistake.
      window.setTimeout(() => document.getElementById('password')?.focus(), 60);
    }
  }, focusOnInvalid(form));

  return (
    <div className="space-y-6 rounded-2xl border border-border/80 bg-card p-6 shadow-lg shadow-foreground/[0.04] sm:p-8">
      <div className="space-y-2">
        <span className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-primary">Business management</span>
        <h1 className="text-3xl font-bold tracking-tight">Welcome back</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">Sign in with your staff email or username to continue.</p>
      </div>
      {serverError ? <FormBanner title="Sign-in failed" description={serverError} /> : null}
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormField id="identifier" label="Email or username" required error={form.formState.errors.identifier?.message}>
          <Input id="identifier" autoComplete="username" autoFocus {...form.register('identifier')} aria-invalid={!!form.formState.errors.identifier} />
        </FormField>
        <FormField id="password" label="Password" required error={form.formState.errors.password?.message}>
          <div className="relative">
            <Input
              id="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              className="pr-10"
              {...form.register('password')}
              aria-invalid={!!form.formState.errors.password}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </div>
        </FormField>
        <Button type="submit" className="w-full" loading={pending}>
          {!pending ? <LogIn className="size-4" /> : null}
          Sign in
        </Button>
      </form>
      <p className="text-center text-xs text-muted-foreground">
        Forgot your password? Ask an administrator to reset it from Users.
      </p>
    </div>
  );
}
