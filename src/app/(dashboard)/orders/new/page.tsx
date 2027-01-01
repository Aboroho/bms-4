import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeftRight } from 'lucide-react';

import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { getCustomer, type CustomerMatch } from '@/features/customers/server';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { PageHeader } from '@/components/shared/page-header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { OrderForm } from '@/features/orders/ui/components//order-form';
import { getExchangeDraft, getExchangeOriginalStoreId } from '@/features/returns/server';
import { listStoreDeliveryConfigs } from '@/features/store-delivery/server';
import { can, canInStore } from '@/lib/auth/authorize';
import { getPermittedUser, getStoreContext } from '@/lib/auth/session';
import { ORDER_CHANNELS, ORDER_CHANNEL_PERMISSIONS, type OrderChannel } from '@/features/orders/domain/channels';

export const metadata: Metadata = { title: 'Create order' };

/**
 * The friendly no-access screen for this page — the same presentation as the
 * no-order-creation-store block below, shared by the exchange gates.
 */
function AccessScreen({ title, message, backHref, backLabel }: { title: string; message: string; backHref: string; backLabel: string }) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center px-4 text-center">
      <h1 className="text-xl font-semibold text-foreground">{title}</h1>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">{message}</p>
      <Link href={backHref} className="mt-4 text-sm font-medium text-primary underline-offset-4 hover:underline">
        {backLabel}
      </Link>
    </div>
  );
}

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getPermittedUser();
  const context = await getStoreContext();
  /*
   * Spec 4: order creation is authorised only by the dedicated order-creation
   * store assignments. Legacy UserStore membership, the primary store and the
   * store-selection cookie are all ignored here — they decide which store is
   * *shown*, never which stores may be used.
   */
  const scopes = await resolveStoreScopes(user);
  const stores = context.stores.filter((store) => scopes.orderStoreIds.includes(store.id));
  if (stores.length === 0) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center px-4 text-center">
        <h1 className="text-xl font-semibold text-foreground">No store assigned for order creation</h1>
        <p className="mt-2 max-w-md text-sm text-muted-foreground">
          Your account does not have an order-creation store assignment, so orders cannot be created here. Ask an
          administrator to assign you a store under People → Users.
        </p>
        <Link href="/orders" className="mt-4 text-sm font-medium text-primary underline-offset-4 hover:underline">
          Back to orders
        </Link>
      </div>
    );
  }
  /*
   * Channel capabilities are per store: the channels this user may create
   * through at each store they can sell from, resolved here on the server.
   * The form only ever offers these (hiding is for honesty, not enforcement —
   * `createOrder` re-checks the same mapping against the submitted store).
   */
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';

  // Spec 10.2: arriving from an exchange selection opens the normal create form
  // prefilled from the original order, with the selected quantities read-only.
  const exchangeOrderId = first('exchange');
  /*
   * Starting an exchange needs exchange visibility and exchange creation — never
   * exchange cancellation or receipt — in the store that OWNS the original
   * order. That is the same basis `getExchangeDraft` and
   * `createExchangeOrderAction` enforce; the globally selected store decides
   * nothing here, so a fully-permitted user is never refused just because the
   * header shows a different branch (and a user without the rights gets this
   * screen, not a failed render).
   */
  let exchangeStoreId: string | null = null;
  if (exchangeOrderId) {
    exchangeStoreId = await getExchangeOriginalStoreId(exchangeOrderId);
    if (!exchangeStoreId) notFound();
    const exchangeAuthorized =
      user.isSuperAdmin ||
      (canInStore(user, exchangeStoreId, 'exchanges.view') && canInStore(user, exchangeStoreId, 'exchanges.create'));
    if (!exchangeAuthorized) {
      return (
        <AccessScreen
          title="Exchange not available"
          message="You need the View exchanges and Create exchanges permissions for the original order's store. Ask an administrator to grant them, or switch to that store under People → Users."
          backHref={`/orders/${exchangeOrderId}`}
          backLabel="Back to the original order"
        />
      );
    }
  }
  const rawSelections = first('selections');
  const selections = rawSelections
    .split(',')
    .map((part) => {
      const separator = part.lastIndexOf(':');
      if (separator <= 0) return null;
      const orderLineId = part.slice(0, separator).trim();
      const quantity = Number(part.slice(separator + 1));
      return orderLineId && Number.isInteger(quantity) && quantity > 0 ? { orderLineId, quantity } : null;
    })
    .filter((selection): selection is { orderLineId: string; quantity: number } => selection !== null);
  let draft: Awaited<ReturnType<typeof getExchangeDraft>> = null;
  if (exchangeOrderId && selections.length > 0) {
    try {
      draft = await getExchangeDraft(user, exchangeOrderId, selections);
    } catch (error) {
      // A forged or stale URL must never surface as a failed render: a missing
      // original order is a 404, an inaccessible one the same screen as above.
      if (error instanceof NotFoundError) notFound();
      if (error instanceof ForbiddenError) {
        return (
          <AccessScreen
            title="Exchange not available"
            message="You do not have access to the original order's store. Ask an administrator to grant you the exchange permissions there."
            backHref="/orders"
            backLabel="Back to orders"
          />
        );
      }
      throw error;
    }
  }
  /*
   * A valid draft is required to render the exchange form. The distinction is
   * deliberate (spec 10.2 error handling): a nonexistent original order is a
   * 404 (handled above and in the NotFoundError catch), an unauthorized user
   * gets the access screen (above), and anything wrong with the SELECTION
   * itself — malformed, stale, or no-longer-eligible lines, or no selection at
   * all in the link — is an exchange-specific error state with a way back to
   * the original order for a fresh selection. A generic 404 here was exactly
   * the reported experience: the dialog closed and the form never appeared.
   */
  if (exchangeOrderId && (!draft || draft.selections.length !== selections.length)) {
    return (
      <AccessScreen
        title="This exchange selection is no longer valid"
        message={
          selections.length === 0
            ? 'The link does not carry the picked items. Open the original order, choose the items and quantities to exchange, and continue from there.'
            : 'The picked item or quantity is no longer eligible for exchange — it may already be returned, exchanged, or committed to another replacement order. Open the original order and start a fresh selection.'
        }
        backHref={`/orders/${exchangeOrderId}`}
        backLabel="Back to the original order"
      />
    );
  }
  /*
   * The replacement is created in the ORIGINAL order's store (the form is
   * initialized with it), so that store must actually be available for order
   * creation — otherwise the form would silently start on a store the user
   * cannot use. Super Administrators get every ACTIVE store; an archived
   * original store or a regular user without an order-creation assignment
   * there lands on this screen instead of a broken form.
   */
  if (draft && !stores.some((store) => store.id === draft.storeId)) {
    return (
      <AccessScreen
        title="Store not available for the replacement order"
        message="The original order's store is not available for creating orders — it may be inactive, or your account lacks an order-creation store assignment there. Ask an administrator to enable it under People → Users."
        backHref={`/orders/${draft.originalOrder.id}`}
        backLabel="Back to the original order"
      />
    );
  }

  const authorizedChannelsByStore: Record<string, OrderChannel[]> = {};
  for (const store of stores) {
    authorizedChannelsByStore[store.id] = ORDER_CHANNELS.filter((channel) =>
      canInStore(user, store.id, ORDER_CHANNEL_PERMISSIONS[channel]),
    );
  }

  const deliveryRateCards = await listStoreDeliveryConfigs(stores.map((store) => store.id));

  /*
   * "Create order" from a customer page arrives as `/orders/new?customerId=<id>`
   * — an opaque id only, never customer PII in the URL. The customer is
   * resolved here, on the server, and handed to the form as `customerPrefill`,
   * a prop deliberately separate from `initial` (which activates edit mode).
   * An invalid or unknown id simply opens the plain create form; an exchange
   * keeps the original order's customer and ignores the prefill entirely.
   */
  const customerId = first('customerId');
  let customerPrefill: CustomerMatch | undefined;
  if (customerId && !draft) {
    try {
      const customer = await getCustomer(customerId);
      customerPrefill = {
        id: customer.id,
        code: customer.code,
        name: customer.name,
        primaryPhone: customer.primaryPhone,
        altPhone: customer.altPhone,
        status: customer.status,
        orderCount: customer.orderCount,
        lastOrderAt: customer.lastOrderAt,
        defaultAddress: customer.defaultAddress,
        addresses: customer.addresses,
      };
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
  }

  // Arriving from the staff-cart checkout: the form imports the cart once on
  // mount (the cart itself lives in the browser's localStorage, so only this
  // flag travels in the URL).
  const fromCart = first('fromCart') === '1';
  // Fresh on every drawer checkout, so re-checking-out from this very page
  // re-imports instead of hitting the form's already-imported guard.
  const cartImportNonce = fromCart ? first('cartImport') || 'initial' : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title={draft ? `Exchange for ${draft.originalOrder.code}` : 'Create order'}
        description={
          draft
            ? 'The new items are priced normally and charged in full. The returned item is not credited against this order.'
            : 'Stock is reserved for the chosen store immediately. Courier booking and settlement stay separate.'
        }
        breadcrumbs={[
          { label: 'Orders', href: '/orders' },
          ...(draft ? [{ label: draft.originalOrder.code, href: `/orders/${draft.originalOrder.id}` }] : []),
          { label: draft ? 'Exchange' : 'Create' },
        ]}
      />

      {draft ? (
        <Card className="border-info/40 bg-info/5">
          <CardHeader className="pb-2">
            <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
              <ArrowLeftRight className="size-4" />
              Exchange for{' '}
              <Link href={`/orders/${draft.originalOrder.id}`} className="font-mono underline underline-offset-2">
                {draft.originalOrder.code}
              </Link>
              <Badge variant="outline">{draft.customer.name}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <p className="text-xs text-muted-foreground">Items being exchanged — read-only. Go back to the order to change the selection.</p>
            <div className="space-y-1">
              {draft.selections.map((selection) => (
                <div key={selection.orderLineId} className="flex items-center justify-between gap-3 rounded-md border bg-card px-2.5 py-1.5 text-xs">
                  <span className="min-w-0 flex-1 break-words">
                    {selection.productTitle}
                    {selection.variantLabel ? <span className="text-muted-foreground"> · {selection.variantLabel}</span> : null}
                    <span className="ml-1.5 font-mono text-xs text-muted-foreground">{selection.sku}</span>
                  </span>
                  <span className="tabular-nums">×{selection.quantity}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      <OrderForm
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        activeStoreId={
          !context.isAllStores && scopes.orderStoreIds.includes(context.activeStoreId) ? context.activeStoreId : ''
        }
        canPrintInvoice={user.isSuperAdmin || can(user, 'invoices.print')}
        authorizedChannelsByStore={authorizedChannelsByStore}
        deliveryRateCards={deliveryRateCards}
        canOverrideDeliveryCharge={user.isSuperAdmin || can(user, 'orders.edit_price')}
        customerPrefill={customerPrefill}
        importCartOnMount={fromCart}
        cartImportNonce={cartImportNonce}
        exchange={
          draft
            ? {
                originalOrderId: draft.originalOrder.id,
                originalOrderCode: draft.originalOrder.code,
                selections: draft.selections.map(({ orderLineId, quantity }) => ({ orderLineId, quantity })),
                items: draft.selections.map((selection) => ({
                  productTitle: selection.productTitle,
                  variantLabel: selection.variantLabel,
                  sku: selection.sku,
                  quantity: selection.quantity,
                })),
                customer: draft.customer,
                channel: draft.channel,
                storeId: draft.storeId,
              }
            : undefined
        }
      />
    </div>
  );
}
