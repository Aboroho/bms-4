'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getSessionUser, requireUser } from '@/lib/auth/session';
import { recordActivity } from '@/lib/activity';
import { toActionResult, ok, type ActionResult, DomainError, ValidationError } from '@/lib/errors';
import { hashPassword, verifyPassword } from 'better-auth/crypto';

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
    const { identifier, password } = parsed.data;
    const user = await prisma.user.findFirst({
      where: { OR: [{ email: identifier.toLowerCase() }, { username: identifier }] },
      select: { id: true, email: true, username: true, isActive: true, mustChangePassword: true, name: true },
    });
    if (!user || !user.isActive) throw new DomainError('Invalid credentials or inactive account.', 'INVALID_CREDENTIALS');

    const account = await prisma.account.findFirst({ where: { userId: user.id, providerId: 'credential' }, select: { password: true } });
    const valid = account?.password ? await verifyPassword({ hash: account.password, password }) : false;
    if (!valid) throw new DomainError('Invalid email or password.', 'INVALID_CREDENTIALS');

    await auth.api.signInEmail({
      body: { email: user.email, password },
      headers: await headers(),
    });
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return ok({ mustChangePassword: user.mustChangePassword });
  } catch (error) {
    return toActionResult(error);
  }
}

export async function signOutAction(): Promise<void> {
  const user = await getSessionUser();
  await auth.api.signOut({ headers: await headers() }).catch(() => undefined);
  if (user) {
    await recordActivity(prisma, user, { module: 'auth', action: 'SIGN_OUT', entityType: 'User', entityId: user.id });
  }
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
    const account = await prisma.account.findFirst({ where: { userId: user.id, providerId: 'credential' }, select: { id: true, password: true } });
    if (!account?.password) throw new DomainError('This account has no password set. Ask an administrator to reset it.', 'NO_PASSWORD');
    const valid = await verifyPassword({ hash: account.password, password: parsed.data.currentPassword });
    if (!valid) throw new ValidationError('Current password is incorrect.', { currentPassword: ['Current password is incorrect'] });
    await prisma.account.update({ where: { id: account.id }, data: { password: await hashPassword(parsed.data.newPassword) } });
    await prisma.user.update({ where: { id: user.id }, data: { mustChangePassword: false } });
    await prisma.session.deleteMany({ where: { userId: user.id } });
    await recordActivity(prisma, user, { module: 'auth', action: 'PASSWORD_CHANGED', entityType: 'User', entityId: user.id });
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function updateThemePreferenceAction(theme: string): Promise<void> {
  const user = await getSessionUser();
  if (!user) return;
  if (!['light', 'dark', 'system'].includes(theme)) return;
  await prisma.user.update({ where: { id: user.id }, data: { themePreference: theme } });
}
