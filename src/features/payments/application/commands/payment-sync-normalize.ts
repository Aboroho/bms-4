import 'server-only';
import { prisma } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { dec, money } from '@/lib/money';
import { getProvider, providerCredentials, providerSupportsPayments } from '@/integrations/courier';
import type { CourierCredentials, CourierPaymentConsignment, CourierProvider } from '@/integrations/courier/types';
import { canonicalPaymentId } from './payment-allocation';
export async function paymentProviderFor(providerId: string, storeId?: string | null): Promise<{
  provider: CourierProvider;
  credentials: CourierCredentials;
  supportsPayments: boolean;
  /** Account the credentials came from, for store attribution on written rows. */
  accountId: string | null;
}> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const account = await prisma.courierAccount.findFirst({
    where: { provider: normalizedProviderId, ...(storeId ? { storeId } : {}) },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
  const provider = getProvider(normalizedProviderId);
  return {
    provider,
    credentials: providerCredentials(account, normalizedProviderId),
    supportsPayments: providerSupportsPayments(provider),
    accountId: account?.id ?? null,
  };
}

/** Provider statuses normalised onto our payment statuses (spec 12.1). */
export function toPaymentStatus(status: string): 'UNPAID' | 'UNVERIFIED' | 'PAID' | 'PARTIAL' | 'CANCELLED_PAYMENT' {
  const value = status.trim().toLowerCase();
  if (['paid', 'completed', 'complete', 'settled', 'success'].includes(value)) return 'PAID';
  if (['partial', 'partially_paid'].includes(value)) return 'PARTIAL';
  if (['cancelled', 'canceled', 'rejected'].includes(value)) return 'CANCELLED_PAYMENT';
  if (['processing', 'pending', 'unpaid', 'hold'].includes(value)) return 'UNPAID';
  return 'UNVERIFIED';
}

export type UnmatchedConsignment = { consignment: CourierPaymentConsignment; reason: string };

export type MatchOutcome = { matched: string[]; unmatched: UnmatchedConsignment[] };

/** Keep old numeric Steadfast rows interoperable without truncating new IDs. */
export function paymentIdIdentityKey(providerId: string, value: string): string {
  const canonical = canonicalPaymentId(providerId, value);
  if (providerId === 'steadfast') {
    const match = /^(?:SFC[-_ ]?)(\d+)$/i.exec(canonical) ?? /^(\d+)$/.exec(canonical);
    if (match) return `steadfast:numeric:${match[1]}`;
  }
  // Other providers' IDs are opaque; preserve exact case after normalization.
  return `${providerId}:${canonical}`;
}

export function preferredPaymentId(providerId: string, left: string, right: string): string {
  const candidates = [canonicalPaymentId(providerId, left), canonicalPaymentId(providerId, right)];
  if (providerId === 'steadfast') {
    return candidates.find((candidate) => /^SFC[-_ ]?[A-Za-z0-9][A-Za-z0-9._/-]*$/i.test(candidate)) ?? candidates[0]!;
  }
  return candidates[0]!;
}

export function normalizedIdentifier(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export function normalizedOptionalDate(value: unknown): string | null {
  const date = normalizedIdentifier(value);
  return date && Number.isFinite(new Date(date).getTime()) ? date : null;
}

export function normalizedMoney(value: unknown, field: string, allowNull = true): string | null {
  if (value === null || value === undefined || value === '') {
    if (allowNull) return null;
    throw new DomainError(`Courier payment detail is incomplete: ${field} is missing. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) {
    throw new DomainError(`Courier payment detail is incomplete: ${field} is not a valid amount. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const parsed = dec(text);
  if (parsed.lessThan(0)) {
    throw new DomainError(`Courier payment detail is incomplete: ${field} cannot be negative. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  return money(parsed).toFixed(2);
}

/** Invalid display-only COD amounts must not block an otherwise complete payment sync. */
export function normalizedOptionalMoney(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    return normalizedMoney(value, 'consignment COD amount');
  } catch {
    return null;
  }
}

/** Validate the whole API response before opening a write transaction. */