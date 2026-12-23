import 'server-only';

import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ValidationError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { enforceEcommerceRateLimit, ECOMMERCE_RATE_LIMITS } from '@/features/ecommerce/infrastructure/rate-limit';
import { sendEmail, emailProviderName } from '@/lib/email';

/**
 * Storefront customer password reset by email.
 *
 * - Tokens are 256-bit crypto-random, stored ONLY as SHA-256 hashes, single
 *   use, and expire quickly (30 minutes by default).
 * - The request step never reveals whether an account exists: the same
 *   generic success response is returned either way (anti-enumeration).
 * - Completing a reset invalidates every existing customer session.
 * - Rate limited per site + subject on both request and confirm steps.
 * - Guest checkout is completely independent of this flow.
 */

const RESET_TOKEN_TTL_MINUTES = 30;

function publicBaseUrl(context: EcommerceApiContext): string | null {
  return context.site.publicBaseUrl?.replace(/\/+$/, '') || null;
}

/**
 * Step 1 — request a reset. Always resolves with the same shape whether or
 * not the email exists (anti-enumeration).
 */
export async function requestEcommercePasswordReset(
  context: EcommerceApiContext,
  input: { email: string; resetPath?: string },
): Promise<{ requested: true }> {
  const email = input.email.trim().toLowerCase();
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.passwordReset, `${context.siteId}:${sha256(email).slice(0, 32)}`);

  const account = await prisma.ecommerceCustomerAccount.findFirst({
    where: { siteId: context.siteId, email },
    select: { id: true, email: true, customer: { select: { name: true } } },
  });
  if (!account?.email) return { requested: true };
  const fullName = account.customer?.name ?? 'customer';

  const token = randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000);
  await withTransaction(async (tx) => {
    // Only the most recent requested link stays valid.
    await tx.ecommercePasswordResetToken.deleteMany({ where: { siteId: context.siteId, accountId: account.id } });
    await tx.ecommercePasswordResetToken.create({
      data: { id: randomUUID(), siteId: context.siteId, accountId: account.id, tokenHash, expiresAt },
    });
  });

  const base = publicBaseUrl(context);
  const path = input.resetPath?.startsWith('/') ? input.resetPath : '/reset-password';
  const resetUrl = base ? `${base}${path}?token=${encodeURIComponent(token)}` : null;
  const message = resetUrl
    ? `Hello ${fullName},\n\nWe received a request to reset the password for your account at ${context.site.name}.\n\nReset your password here (valid for ${RESET_TOKEN_TTL_MINUTES} minutes, single use):\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`
    : `Hello ${fullName},\n\nWe received a request to reset the password for your account at ${context.site.name}.\n\nYour password reset token (valid for ${RESET_TOKEN_TTL_MINUTES} minutes, single use):\n${token}\n\nSubmit it to POST /customers/password-reset/confirm with your new password. If you did not request this, you can safely ignore this email.`;
  // Delivery failures never change the public response (anti-enumeration);
  // they are logged by the email provider without the token.
  await sendEmail({ to: account.email, subject: `Reset your ${context.site.name} password`, text: message });
  return { requested: true };
}

/**
 * Step 2 — complete a reset with the emailed token. Single use: the token is
 * consumed atomically with the password change, and ALL existing sessions of
 * the account are invalidated.
 */
export async function confirmEcommercePasswordReset(
  context: EcommerceApiContext,
  input: { token: string; password: string },
): Promise<{ reset: true }> {
  await enforceEcommerceRateLimit(ECOMMERCE_RATE_LIMITS.passwordResetConfirm, `${context.siteId}:${sha256(input.token).slice(0, 32)}`);
  if (input.password.length < 8) throw new ValidationError('Choose a password of at least 8 characters.');

  const tokenHash = sha256(input.token);
  const record = await prisma.ecommercePasswordResetToken.findUnique({ where: { tokenHash } });
  const invalid = new ApiRequestError(400, 'INVALID_RESET_TOKEN', 'This password reset link is invalid or has expired.');
  // The token must exist, belong to THIS site, be unused and unexpired. The
  // error is identical in every failure case.
  if (!record || record.siteId !== context.siteId || record.usedAt || record.expiresAt <= new Date()) throw invalid;

  const passwordHash = await hashPassword(input.password);
  await withTransaction(async (tx) => {
    // Consume the token atomically — a concurrent second attempt sees usedAt.
    const consumed = await tx.ecommercePasswordResetToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) throw invalid;
    await tx.ecommerceCustomerAccount.update({ where: { id_siteId: { id: record.accountId, siteId: context.siteId } }, data: { passwordHash } });
    // Invalidate every existing session of this account.
    await tx.ecommerceCustomerSession.deleteMany({ where: { accountId: record.accountId, siteId: context.siteId } });
    // And drop any other outstanding reset tokens.
    await tx.ecommercePasswordResetToken.deleteMany({ where: { accountId: record.accountId, siteId: context.siteId } });
  });
  return { reset: true };
}

/** Diagnostics for the CMS: which email provider is active (never secrets). */
export function ecommerceEmailProviderStatus(): { provider: string; configured: boolean } {
  const provider = emailProviderName();
  return { provider, configured: provider === 'console' ? true : Boolean(process.env.SMTP_HOST?.trim()) };
}
