import 'server-only';
import { sha256 } from '@/lib/hash';

export function stableEcommercePurchaseEventId(orderId: string): string {
  return `purchase_${sha256(orderId).slice(0, 48)}`;
}
