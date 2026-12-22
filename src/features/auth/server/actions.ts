'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { z } from 'zod';

import { toActionResult, ok, type ActionResult, ValidationError } from '@/lib/errors';
import { signInUser, signOutUser } from '@/features/auth/application/authentication';
import { changeUserPassword, updateThemePreference } from '@/features/auth/application/commands';
import { getSessionUser, requireUser } from '@/lib/auth/session';

const signInSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter your email or username'),
  password: z.string().min(1, 'Enter your password'),
});

export async function signInAction(input: unknown): Promise<ActionResult<{ mustChangePassword: boolean }>> {
  try {
    const parsed = signInSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', {
        identifier: parsed.error.issues.filter((i) => i.path[0] === 'identifier').map((i) => i.message),
        password: parsed.error.issues.filter((i) => i.path[0] === 'password').map((i) => i.message),
      });
    }
    const result = await signInUser(parsed.data.identifier, parsed.data.password, await headers());
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function signOutAction(): Promise<void> {
  const user = await getSessionUser();
  await signOutUser(user, await headers());
  redirect('/login');
}

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: z.string().min(8, 'Use at least 8 characters'),
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
  .refine((data) => data.currentPassword !== data.newPassword, { message: 'Choose a different password', path: ['newPassword'] });

export async function changePasswordAction(input: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await requireUser();
    const parsed = changePasswordSchema.safeParse(input);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0]?.toString() ?? '_form';
        fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
      }
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors);
    }
    await changeUserPassword(user, parsed.data.currentPassword, parsed.data.newPassword);
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function updateThemePreferenceAction(theme: string): Promise<void> {
  const user = await getSessionUser();
  if (!user) return;
  await updateThemePreference(user.id, theme);
}
