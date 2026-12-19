import 'server-only';
import type { OrderStatus } from '@prisma/client';
import { DomainError } from '@/lib/errors';
import { MANUAL_ORDER_STATUSES } from '@/features/orders/domain/status';

export function assertOrderNotCancelledExchange(order: { isExchange: boolean; status: OrderStatus }): void {
  if (order.isExchange && order.status === 'CANCELLED') {
    throw new DomainError('Cancelled exchange orders are view-only and cannot be changed.', 'EXCHANGE_CANCELLED_READ_ONLY');
  }
}

/** Order-level targets reachable through an ordinary workflow action (§8.3). */
/* Manual statuses are the only ones staff may pick; both lists come from the
 * shared rules module so the pickers, the bulk bar and this guard cannot drift. */
export const ORDER_WORKFLOW_TARGETS: OrderStatus[] = MANUAL_ORDER_STATUSES;
