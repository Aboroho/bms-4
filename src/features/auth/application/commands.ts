import 'server-only';

import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';

import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { DomainError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Changes the caller's password after verifying the current one, then signs
 * every existing session out (policy: a password change ends all sessions).
 */
export async function changeUserPassword(user: SessionUser, currentPassword: string, newPassword: string): Promise<void> {
  const account = await prisma.account.findFirst({ where: { userId: user.id, providerId: 'credential' }, select: { id: true, password: true } });
  if (!account?.password) throw new DomainError('This account has no password set. Ask an administrator to reset it.', 'NO_PASSWORD');
  const valid = await verifyPassword({ hash: account.password, password: currentPassword });
  if (!valid) throw new ValidationError('Current password is incorrect.', { currentPassword: ['Current password is incorrect'] });
  await prisma.account.update({ where: { id: account.id }, data: { password: await hashPassword(newPassword) } });
  await prisma.user.update({ where: { id: user.id }, data: { mustChangePassword: false } });
  await prisma.session.deleteMany({ where: { userId: user.id } });
  await recordActivity(prisma, user, { module: 'auth', action: 'PASSWORD_CHANGED', entityType: 'User', entityId: user.id });
}

const THEMES = ['light', 'dark', 'system'] as const;

/** Stores the UI theme preference; silently ignores invalid values. */
export async function updateThemePreference(userId: string, theme: string): Promise<void> {
  if (!(THEMES as readonly string[]).includes(theme)) return;
  await prisma.user.update({ where: { id: userId }, data: { themePreference: theme } });
}
