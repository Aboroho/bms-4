import 'server-only';

import type { SessionUser } from '@/lib/auth/session';
import type { Tx } from '@/lib/db';

/**
 * The order flow needs one thing from the exchange flow: when an exchange order
 * becomes Delivered, the original units become Exchanged (spec 10.4).
 *
 * Returns depends on orders (it creates exchange orders through `createOrder`), so
 * orders cannot import returns without a cycle. A registry keeps the dependency
 * one-way: returns registers the handler at module load, and this file stays a
 * leaf that both sides can import.
 */
export type ExchangeCompletionHook = (tx: Tx, user: SessionUser | null, exchangeOrderId: string) => Promise<unknown>;

let completionHook: ExchangeCompletionHook | null = null;

export function registerExchangeCompletionHook(hook: ExchangeCompletionHook): void {
  completionHook = hook;
}

export async function runExchangeCompletion(tx: Tx, user: SessionUser | null, exchangeOrderId: string): Promise<void> {
  if (!completionHook) return;
  await completionHook(tx, user, exchangeOrderId);
}
