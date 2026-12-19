import 'server-only';
import { sha256 } from '@/features/ecommerce/infrastructure/credentials';

export function stableEcommercePurchaseEventId(orderId: string): string {
  return `purchase_${sha256(orderId).slice(0, 48)}`;
}
