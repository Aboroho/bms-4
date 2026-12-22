import 'server-only';

import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { verifyPassword } from 'better-auth/crypto';
import { DomainError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';


type RequestHeaders = Headers;

/**
 * Credential sign-in: locates the account, verifies the password, creates the
 * Better Auth session and stamps the login time. Throws DomainError with the
 * same messages the login form has always shown.
 */
export async function signInUser(identifier: string, password: string, headers: RequestHeaders): Promise<{ mustChangePassword: boolean }> {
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
    headers,
  });
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return { mustChangePassword: user.mustChangePassword };
}

/** Ends the Better Auth session (best effort) and records the sign-out. */
export async function signOutUser(user: SessionUser | null, headers: RequestHeaders): Promise<void> {
  await auth.api.signOut({ headers }).catch(() => undefined);
  if (user) {
    await recordActivity(prisma, user, { module: 'auth', action: 'SIGN_OUT', entityType: 'User', entityId: user.id });
  }
}
