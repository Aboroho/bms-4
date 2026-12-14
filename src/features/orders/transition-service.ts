import 'server-only';

import { Prisma } from '@prisma/client';
import type { Order, OrderLine, OrderLineStatus } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { postMovements, type MovementActor, type MovementInput } from '@/features/inventory/movement-service';
import type { Bucket } from '@/features/inventory/buckets';
import {
  allowedLineTargets,
  isExceptionalLineTransition,
  isNormalLineTransition,
  LINE_STATUS_LABELS,
  LINE_TARGET_PERMISSION,
  type LineStatus,
} from '@/features/orders/line-policy';
import { deriveOrderStatus } from '@/features/orders/order-derivation';
import type { SessionUser } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';

/**
 * Line-item transition service.
 *
 * This is the ONLY place a line item's status changes. It is what makes the
 * policy enforceable:
 *
 *   * the transition matrix is applied here, not in the UI,
 *   * the inventory movements that a status change implies are produced here,
 *   * partial quantities are split here, preserving the original line,
 *   * the order's derived status is recomputed here after every change,
 *   * the whole thing happens in one database transaction with row locks.
 *
 * Callers (order service, courier booking, exchange service, return tab) pass
 * the requested target and quantity; they never write `status` directly.
 */

export type TransitionActor = MovementActor & {
  userId: string | null;
  /** Permissions of the acting user; required by the public transition entry point. */
  permissions?: ReadonlySet<string> | readonly string[];
  isAdministrator?: boolean;
};

export function actorFromUser(user: SessionUser | null, system?: { id: string | null; name: string }): TransitionActor {
  if (user) {
    return {
      id: user.id,
      name: user.name,
      isSystem: false,
      userId: user.id,
      permissions: user.permissions,
      isAdministrator: user.isAdministrator,
    };
  }
  return { id: system?.id ?? null, name: system?.name ?? 'System', isSystem: true, userId: system?.id ?? null };
}

/**
 * Authorizes one transition for a human actor. The system actor (background
 * jobs) is trusted; everyone else needs the exact permission for the target
 * status, or `orders.status.override` for an exceptional correction.
 */
function assertActorMayTransition(actor: TransitionActor, request: TransitionRequest): void {
  if (actor.isSystem || actor.isAdministrator) return;
  const permissions = actor.permissions;
  if (!permissions) {
    throw new ForbiddenError('The acting user has no permissions attached to this operation.');
  }
  // READY_TO_DISPATCH and EXCHANGE_PROCESSING are workflow-owned statuses: the
  // policy check below explains that, so they are not permission-gated here.
  if (request.to === 'READY_TO_DISPATCH' && !request.viaCourierBooking) return;
  if (request.to === 'EXCHANGE_PROCESSING' && !request.viaExchange) return;
  const required = permissionForLineTransition(request.to, Boolean(request.override), Boolean(request.viaCourierBooking));
  const granted = Array.isArray(permissions) ? permissions : [...(permissions as ReadonlySet<string>)];
  if (!granted.includes(required)) {
    throw new ForbiddenError(`You need the "${required}" permission to perform this status change.`);
  }
}

const LINE_WITH_VARIANT = {
  id: true,
  orderId: true,
  variantId: true,
  quantity: true,
  status: true,
  unitPrice: true,
  lineDiscount: true,
  discountType: true,
  discountValue: true,
  listPrice: true,
  position: true,
  sku: true,
  productTitle: true,
  variantLabel: true,
  imageUrl: true,
  attributesSnapshot: true,
} satisfies Prisma.OrderLineSelect;

type TransitionLine = Prisma.OrderLineGetPayload<{ select: typeof LINE_WITH_VARIANT }>;

export type TransitionRequest = {
  orderLineId: string;
  to: LineStatus;
  quantity: number;
  reason?: string | null;
  note?: string | null;
  /** Exceptional override: requires `orders.status.override` and a reason. */
  override?: boolean;
  /** Set by the courier-booking operation; skips the READY_TO_DISPATCH gate. */
  viaCourierBooking?: boolean;
  /** Set by the exchange workflow; it is the only path to EXCHANGE_PROCESSING. */
  viaExchange?: boolean;
  /** Movement reference override (used by exchange completion). */
  reference?: { type: 'ORDER' | 'ORDER_LINE' | 'EXCHANGE'; id: string; number?: string | null };
};

export type AppliedTransition = {
  orderId: string;
  fromLineId: string;
  /** The line that now carries the target status (same id when not split). */
  lineId: string;
  fromStatus: LineStatus;
  toStatus: LineStatus;
  quantity: number;
  movedQuantity: number;
  orderStatus: string;
  movementIds: string[];
};

/** The permission a transition needs, honouring the override flag. */
export function permissionForLineTransition(to: LineStatus, override = false, viaCourierBooking = false): PermissionKey {
  if (override) return 'orders.status.override';
  if (viaCourierBooking && to === 'READY_TO_DISPATCH') return 'orders.status.ready_to_dispatch';
  return LINE_TARGET_PERMISSION[to] as PermissionKey;
}

export function canUserTransition(
  permissions: ReadonlySet<string> | string[],
  to: LineStatus,
  options: { override?: boolean; viaCourierBooking?: boolean } = {},
): boolean {
  const keys = Array.isArray(permissions) ? permissions : [...permissions];
  return keys.includes(permissionForLineTransition(to, options.override, options.viaCourierBooking));
}

/**
 * Movement pairs implied by a transition, given the order's store.
 *
 * `previous` is the bucket the quantity currently sits in; `next` is where it
 * must sit after the transition. Null means no movement is implied (the
 * quantity stays in the same bucket).
 */
type MovementSpec = { from: Bucket; to: Bucket; reason: string } | null;

const ORDER_STORE_BUCKETS = new Set<Bucket>(['ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST']);

/** Where a quantity in a status physically is, within the order's store. */
function bucketForLineStatus(status: LineStatus): Bucket {
  switch (status) {
    case 'PENDING':
    case 'CONFIRMED':
      return 'BOOKED';
    case 'READY_TO_DISPATCH':
      return 'BOOKED';
    case 'PRE_ORDER':
    case 'ON_HOLD':
    case 'CANCELLED':
      return 'ON_HAND';
    case 'DISPATCHED':
      return 'OUTGOING_TRANSIT';
    case 'DELIVERED':
      return 'COMPLETE';
    case 'RETURN_PROCESSING':
    case 'EXCHANGE_PROCESSING':
      return 'INCOMING_TRANSIT';
    case 'RETURNED':
    case 'EXCHANGED':
      return 'ON_HAND';
    case 'DAMAGED':
      return 'DAMAGED';
    case 'LOST':
      return 'LOST';
  }
}

/** Explains a transition as inventory facts: where the units were and where they go. */
const TRANSITION_MOVEMENTS: Record<string, MovementSpec> = {
  // Reservation lifecycle
  'PENDING>CONFIRMED': null,
  'PENDING>PRE_ORDER': { from: 'BOOKED', to: 'ON_HAND', reason: 'Pre-order: reservation released' },
  'PENDING>ON_HOLD': { from: 'BOOKED', to: 'ON_HAND', reason: 'On hold: reservation released' },
  'PENDING>CANCELLED': { from: 'BOOKED', to: 'ON_HAND', reason: 'Cancelled: reservation released' },
  'CONFIRMED>PENDING': null,
  'CONFIRMED>PRE_ORDER': { from: 'BOOKED', to: 'ON_HAND', reason: 'Pre-order: reservation released' },
  'CONFIRMED>ON_HOLD': { from: 'BOOKED', to: 'ON_HAND', reason: 'On hold: reservation released' },
  'CONFIRMED>CANCELLED': { from: 'BOOKED', to: 'ON_HAND', reason: 'Cancelled: reservation released' },
  'CONFIRMED>READY_TO_DISPATCH': null,
  'PENDING>READY_TO_DISPATCH': null,
  'PRE_ORDER>PENDING': { from: 'ON_HAND', to: 'BOOKED', reason: 'Confirmed availability: stock reserved' },
  'PRE_ORDER>CONFIRMED': { from: 'ON_HAND', to: 'BOOKED', reason: 'Confirmed availability: stock reserved' },
  'PRE_ORDER>ON_HOLD': null,
  'PRE_ORDER>CANCELLED': null,
  'PRE_ORDER>READY_TO_DISPATCH': { from: 'ON_HAND', to: 'BOOKED', reason: 'Booked with courier: stock reserved' },
  'ON_HOLD>PENDING': { from: 'ON_HAND', to: 'BOOKED', reason: 'Resumed: stock reserved' },
  'ON_HOLD>CONFIRMED': { from: 'ON_HAND', to: 'BOOKED', reason: 'Resumed: stock reserved' },
  'ON_HOLD>PRE_ORDER': null,
  'ON_HOLD>CANCELLED': null,
  'ON_HOLD>READY_TO_DISPATCH': { from: 'ON_HAND', to: 'BOOKED', reason: 'Booked with courier: stock reserved' },
  // Dispatch and delivery
  'READY_TO_DISPATCH>DISPATCHED': { from: 'BOOKED', to: 'OUTGOING_TRANSIT', reason: 'Handed to courier' },
  'READY_TO_DISPATCH>ON_HOLD': { from: 'BOOKED', to: 'ON_HAND', reason: 'Booking abandoned: reservation released' },
  'READY_TO_DISPATCH>PRE_ORDER': { from: 'BOOKED', to: 'ON_HAND', reason: 'Pre-order: reservation released' },
  'READY_TO_DISPATCH>CANCELLED': { from: 'BOOKED', to: 'ON_HAND', reason: 'Cancelled before dispatch: reservation released' },
  'DISPATCHED>DELIVERED': { from: 'OUTGOING_TRANSIT', to: 'COMPLETE', reason: 'Delivered to customer' },
  'DISPATCHED>RETURN_PROCESSING': { from: 'OUTGOING_TRANSIT', to: 'INCOMING_TRANSIT', reason: 'Return in progress' },
  // Returns
  'DELIVERED>RETURN_PROCESSING': { from: 'COMPLETE', to: 'INCOMING_TRANSIT', reason: 'Return in progress' },
  'RETURN_PROCESSING>RETURNED': { from: 'INCOMING_TRANSIT', to: 'ON_HAND', reason: 'Returned goods received' },
  'RETURN_PROCESSING>DAMAGED': { from: 'INCOMING_TRANSIT', to: 'DAMAGED', reason: 'Returned goods damaged' },
  'RETURN_PROCESSING>LOST': { from: 'INCOMING_TRANSIT', to: 'LOST', reason: 'Returned goods lost in transit' },
  // Exchanges: initiation moves nothing (COMPLETE -> INCOMING_TRANSIT happens
  // when the original goods are requested back), the flow is:
  'DELIVERED>EXCHANGE_PROCESSING': { from: 'COMPLETE', to: 'INCOMING_TRANSIT', reason: 'Exchange started: original goods expected back' },
  'EXCHANGE_PROCESSING>EXCHANGED': { from: 'INCOMING_TRANSIT', to: 'ON_HAND', reason: 'Exchange original received and accepted' },
  'EXCHANGE_PROCESSING>DELIVERED': { from: 'INCOMING_TRANSIT', to: 'COMPLETE', reason: 'Exchange cancelled: original stays delivered' },
  // Authorized corrections
  'RETURNED>DELIVERED': { from: 'ON_HAND', to: 'COMPLETE', reason: 'Correction: returned goods reclassified as delivered' },
  'LOST>RETURNED': { from: 'LOST', to: 'ON_HAND', reason: 'Correction: lost goods recovered' },
  'DAMAGED>RETURNED': { from: 'DAMAGED', to: 'ON_HAND', reason: 'Correction: damaged goods recovered' },
  'DAMAGED>RETURN_PROCESSING': { from: 'DAMAGED', to: 'INCOMING_TRANSIT', reason: 'Correction: re-opened for inspection' },
  'DAMAGED>LOST': { from: 'DAMAGED', to: 'LOST', reason: 'Correction: damaged goods recorded lost' },
  'EXCHANGED>DELIVERED': { from: 'ON_HAND', to: 'COMPLETE', reason: 'Correction: exchange reversed, original delivered' },
  'CANCELLED>PENDING': { from: 'ON_HAND', to: 'BOOKED', reason: 'Reopened: stock reserved' },
};

function movementsForTransition(from: LineStatus, to: LineStatus, viaCourierBooking: boolean): MovementSpec {
  const key = `${from}>${to}`;
  if (Object.prototype.hasOwnProperty.call(TRANSITION_MOVEMENTS, key)) {
    return TRANSITION_MOVEMENTS[key];
  }
  // READY_TO_DISPATCH from ON_HOLD/PRE_ORDER set above; anything else defaults to
  // "no movement implied" only when both statuses live in the same bucket.
  if (bucketForLineStatus(from) === bucketForLineStatus(to) && !viaCourierBooking) return null;
  throw new DomainError(`No inventory rule is defined for ${LINE_STATUS_LABELS[from]} → ${LINE_STATUS_LABELS[to]}.`, 'INVALID_TRANSITION');
}

/** Loads a line and its order with row locks so two requests cannot race. */
async function lockLineAndOrder(tx: Tx, orderLineId: string): Promise<{ line: TransitionLine; order: Order }> {
  const precursor = await tx.orderLine.findUnique({ where: { id: orderLineId }, select: { orderId: true } });
  if (!precursor) throw new NotFoundError('Order line');
  // Lock the order header first: it serializes concurrent operations on the
  // same order (two clerks moving the same line at once) and always in the same
  // order, so order-level and line-level operations cannot deadlock each other.
  const orderRows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM \`Order\` WHERE id = ${precursor.orderId} FOR UPDATE
  `;
  if (!orderRows[0]) throw new NotFoundError('Order');
  const lineRows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM OrderLine WHERE id = ${orderLineId} FOR UPDATE
  `;
  if (!lineRows[0]) throw new NotFoundError('Order line');
  const line = await tx.orderLine.findUnique({ where: { id: orderLineId }, select: LINE_WITH_VARIANT });
  const order = await tx.order.findUnique({ where: { id: precursor.orderId } });
  if (!line || !order) throw new NotFoundError('Order line');
  return { line, order };
}

/** Re-derives and persists the order status from its current lines. */
export async function recalculateOrderStatus(tx: Tx, orderId: string): Promise<string> {
  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { status: true, quantity: true } });
  const derived = deriveOrderStatus(lines.map((line) => ({ status: line.status as LineStatus, quantity: line.quantity })));
  const timestamps: Prisma.OrderUpdateInput = {};
  if (derived === 'DISPATCHED') timestamps.dispatchedAt = new Date();
  if (derived === 'DELIVERED') timestamps.deliveredAt = new Date();
  if (derived === 'CANCELLED') timestamps.cancelledAt = new Date();
  await tx.order.update({
    where: { id: orderId },
    data: { derivedStatus: derived, ...timestamps },
  });
  return derived;
}

/** Splits `quantity` off a line into a new line with `status`. */
async function splitLine(
  tx: Tx,
  line: TransitionLine,
  quantity: number,
  status: OrderLineStatus,
): Promise<string> {
  const remaining = line.quantity - quantity;
  if (remaining <= 0) {
    // Whole line changes status in place.
    await tx.orderLine.update({ where: { id: line.id }, data: { status } });
    return line.id;
  }
  const maxPosition = await tx.orderLine.aggregate({ where: { orderId: line.orderId }, _max: { position: true } });
  const created = await tx.orderLine.create({
    data: {
      orderId: line.orderId,
      variantId: line.variantId,
      position: (maxPosition._max.position ?? 0) + 1,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      imageUrl: line.imageUrl,
      listPrice: line.listPrice,
      attributesSnapshot: (line.attributesSnapshot ?? undefined) as never,
      quantity,
      unitPrice: line.unitPrice,
      discountType: line.discountType,
      discountValue: line.discountValue,
      // Money follows the units: a 3-of-5 split keeps 3/5 of the line discount
      // (rounded) on the moved part; the remainder stays on the original.
      // Money is split immediately below, once the moved quantities are known.
      lineDiscount: new Prisma.Decimal(0),
      lineTotal: new Prisma.Decimal(0),
      status,
      sourceLineId: line.id,
    },
    select: { id: true },
  });
  const baseDiscount = new Prisma.Decimal(line.lineDiscount ?? 0);
  const baseTotal = new Prisma.Decimal(line.lineTotal ?? 0);
  const movedDiscount = baseDiscount.mul(quantity).div(line.quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const movedTotal = baseTotal.mul(quantity).div(line.quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  await tx.orderLine.update({
    where: { id: created.id },
    data: { lineDiscount: movedDiscount, lineTotal: movedTotal },
  });
  await tx.orderLine.update({
    where: { id: line.id },
    data: {
      quantity: remaining,
      lineDiscount: baseDiscount.minus(movedDiscount),
      lineTotal: baseTotal.minus(movedTotal),
    },
  });
  return created.id;
}

/** Shrinks a moved line back into its source line when a partial move is undone. */
async function mergeBackIntoSource(tx: Tx, lineId: string): Promise<void> {
  const line = await tx.orderLine.findUnique({ where: { id: lineId } });
  if (!line || !line.sourceLineId) return;
  const source = await tx.orderLine.findUnique({ where: { id: line.sourceLineId } });
  if (!source) return;
  await tx.orderLine.delete({ where: { id: lineId } });
  await tx.orderLine.update({
    where: { id: source.id },
    data: {
      quantity: source.quantity + line.quantity,
      lineDiscount: new Prisma.Decimal(source.lineDiscount).plus(line.lineDiscount),
      lineTotal: new Prisma.Decimal(source.lineTotal).plus(line.lineTotal),
    },
  });
}

function assertTransitionAllowed(params: {
  from: LineStatus;
  to: LineStatus;
  override: boolean;
  viaCourierBooking: boolean;
  viaExchange?: boolean;
}): void {
  const { from, to, override, viaCourierBooking, viaExchange } = params;
  if (from === to) throw new ValidationError('The line already has that status.');
  if (viaCourierBooking) {
    if (to !== 'READY_TO_DISPATCH') throw new ValidationError('Courier booking can only move lines to Ready to dispatch.');
    if (!['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD'].includes(from)) {
      throw new DomainError(`Only un-booked lines can be booked with a courier (line is ${LINE_STATUS_LABELS[from]}).`, 'INVALID_TRANSITION');
    }
    return;
  }
  if (viaExchange && from === 'EXCHANGE_PROCESSING' && to === 'DELIVERED') return;
  if (override) {
    if (isExceptionalLineTransition(from, to)) return;
    if (isNormalLineTransition(from, to)) return;
    throw new DomainError(
      `${LINE_STATUS_LABELS[from]} → ${LINE_STATUS_LABELS[to]} is not an authorized correction.`,
      'INVALID_TRANSITION',
    );
  }
  if (isExceptionalLineTransition(from, to)) {
    throw new ForbiddenError(
      `${LINE_STATUS_LABELS[from]} → ${LINE_STATUS_LABELS[to]} is an exceptional correction and needs the override permission.`,
    );
  }
  if (!isNormalLineTransition(from, to)) {
    throw new DomainError(
      `${LINE_STATUS_LABELS[from]} → ${LINE_STATUS_LABELS[to]} is not an allowed transition.`,
      'INVALID_TRANSITION',
    );
  }
  if (to === 'READY_TO_DISPATCH') {
    throw new DomainError('Ready to dispatch is set only by a successful courier booking.', 'INVALID_TRANSITION');
  }
  if (to === 'EXCHANGE_PROCESSING' && !viaExchange) {
    throw new DomainError('Exchange processing is started by creating an exchange order.', 'INVALID_TRANSITION');
  }
}

/**
 * Applies one line transition inside an existing transaction. Exported so
 * document services (courier booking, exchanges) can participate in their own
 * transaction. Most callers should use `transitionOrderLines`.
 */
export async function applyLineTransition(
  tx: Tx,
  actor: TransitionActor,
  request: TransitionRequest,
): Promise<AppliedTransition> {
  if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
    throw new ValidationError('Quantity must be a whole number greater than zero.');
  }
  if (request.override && !(request.reason && request.reason.trim().length >= 5)) {
    throw new ValidationError('An override requires a reason of at least 5 characters.');
  }

  const { line, order } = await lockLineAndOrder(tx, request.orderLineId);
  const from = line.status as LineStatus;
  const to = request.to;
  assertTransitionAllowed({
    from,
    to,
    override: Boolean(request.override),
    viaCourierBooking: Boolean(request.viaCourierBooking),
    viaExchange: Boolean(request.viaExchange),
  });

  if (request.quantity > line.quantity) {
    throw new ValidationError(`You can move at most ${line.quantity} from this line.`);
  }

  const move = movementsForTransition(from, to, Boolean(request.viaCourierBooking));
  const movementInputs: MovementInput[] = [];
  if (move) {
    if (!ORDER_STORE_BUCKETS.has(move.from) && move.from !== 'NULL') {
      throw new DomainError('Invalid inventory rule for this transition.', 'INVALID_MOVEMENT');
    }
    movementInputs.push({
      variantId: line.variantId,
      from: { bucket: move.from, storeId: order.storeId },
      to: { bucket: move.to, storeId: order.storeId },
      quantity: request.quantity,
      referenceType: request.reference?.type ?? 'ORDER_LINE',
      referenceId: request.reference?.id ?? order.id,
      referenceNumber: request.reference?.number ?? order.code,
      referenceLineId: line.id,
      reason: request.override ? `Override: ${move.reason}` : move.reason,
    });
  }

  // Changing INTO a reserving status requires enough sellable stock: the
  // ON_HAND -> BOOKED movement above enforces it (the source bucket cannot go
  // negative), so the check is structural rather than a separate lookup.

  const movedLineId = await splitLine(tx, line, request.quantity, to as OrderLineStatus);
  const posted = movementInputs.length ? await postMovements(tx, movementInputs, actor) : [];
  const orderStatus = await recalculateOrderStatus(tx, order.id);

  await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      scope: 'LINE',
      orderLineId: line.id,
      fromStatus: from,
      toStatus: to,
      quantity: request.quantity,
      reason: request.reason ?? null,
      note: request.note ?? null,
      actorId: actor.id,
      actorName: actor.name,
      isSystem: actor.isSystem,
    },
  });
  await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      scope: 'ORDER',
      fromStatus: order.derivedStatus,
      toStatus: orderStatus,
      actorId: actor.id,
      actorName: actor.name,
      isSystem: actor.isSystem,
    },
  });

  return {
    orderId: order.id,
    fromLineId: line.id,
    lineId: movedLineId,
    fromStatus: from,
    toStatus: to,
    quantity: line.quantity,
    movedQuantity: request.quantity,
    orderStatus,
    movementIds: posted.map((movement) => movement.id),
  };
}

/** Applies several line transitions in one transaction (all or nothing). */
export async function transitionOrderLines(
  actor: TransitionActor,
  requests: TransitionRequest[],
): Promise<{ orderId: string; orderStatus: string; applied: AppliedTransition[] }> {
  if (requests.length === 0) throw new ValidationError('Select at least one line to update.');
  // Authorize every requested transition before touching the database, so a
  // batch can never be half-applied because of a permission.
  for (const request of requests) assertActorMayTransition(actor, request);
  return withTransaction(async (tx) => {
    const applied: AppliedTransition[] = [];
    for (const request of requests) applied.push(await applyLineTransition(tx, actor, request));
    return { orderId: applied[0].orderId, orderStatus: applied[applied.length - 1].orderStatus, applied };
  });
}

/**
 * Merges a line that a workflow no longer needs back into the line it was split
 * from. Used when a retried/reversed document would otherwise leave a duplicate
 * line with the same status.
 */
export async function mergeLineBack(actor: TransitionActor, lineId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const line = await tx.orderLine.findUnique({ where: { id: lineId }, select: { orderId: true, status: true, quantity: true } });
    if (!line) return;
    await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id = ${line.orderId} FOR UPDATE`;
    const merged = await mergeBackIntoSource(tx, lineId);
    void merged;
    await tx.orderStatusHistory.create({
      data: {
        orderId: line.orderId,
        scope: 'LINE',
        orderLineId: lineId,
        fromStatus: line.status,
        toStatus: line.status,
        quantity: line.quantity,
        reason: 'Split quantity merged back after document reversal',
        actorId: actor.id,
        actorName: actor.name,
        isSystem: actor.isSystem,
      },
    });
  });
}

/** Targets the UI may offer for a line, already filtered by the policy. */
export function availableTargets(line: { status: string }, options: { booked?: boolean } = {}): LineStatus[] {
  const from = line.status as LineStatus;
  const normal = allowedLineTargets(from);
  if (!options.booked) return normal.filter((target) => target !== 'READY_TO_DISPATCH');
  return normal;
}

/** Exposed for the Return & Delivery tab: validates a target, throws the same errors as the service. */
export function describeTransitionProblem(from: LineStatus, to: LineStatus): string | null {
  try {
    assertTransitionAllowed({ from, to, override: false, viaCourierBooking: false });
    return null;
  } catch (error) {
    return error instanceof DomainError ? error.message : 'This transition is not allowed.';
  }
}

export { prisma as _prismaForTests };
