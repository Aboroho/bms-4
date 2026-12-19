# Ecommerce payment system

Only **Cash on Delivery (COD)** and **bKash Tokenized Checkout** are exposed as operational payment methods. Other payment providers are not represented as active integrations. `src/features/ecommerce/payment-provider.ts` defines the online provider lifecycle adapter and currently registers only bKash; COD continues through the existing BMS collection workflow. Nagad, Rocket and SSLCommerz have no adapter and are not selectable.

## COD

COD is site-configured in `EcommerceSiteConfig.codEnabled`. The standard `/orders` and `/checkout` routes accept only `paymentMethod: "COD"` (default COD). New Ecommerce orders use `paymentStatus: UNPAID`; COD collection continues through the existing BMS order, courier and collection workflows.

## bKash configuration

The admin **Payments** page stores a site-specific enabled flag, environment (`SANDBOX` or `PRODUCTION`) and four bKash credentials: application key, application secret, username and password. All four are required before enabling checkout. Credential values and cached OAuth tokens are encrypted with the server's Ecommerce AES-256-GCM key; admin reads return only configured booleans. Updating credentials or environment clears cached tokens and the active token lease.

The non-charging credential test calls bKash token authorization only. It does **not** create a payment, but it consumes the shared authorization-call budget. Use sandbox credentials for testing. bKash production onboarding/merchant approval is outside this application and must be confirmed by the merchant.

## Checkout sequence

1. The client calls `POST /payments/bkash` with a live site API key, write scope, an 8–120 character `Idempotency-Key`, `paymentMethod: "BKASH"`, item identifiers/quantities, customer/delivery details and a return URL.
2. The API rejects temporary/test keys, requires enabled complete credentials, validates an HTTPS return URL against the site's configured HTTPS storefront **origin**, and calculates item, coupon and delivery totals server-side.
3. BMS creates the Website order through its existing order/inventory service and stores an `INITIATING` Ecommerce payment. The provider callback URL contains random state; only its hash is stored.
4. The server calls bKash Tokenized Checkout using the configured sandbox or production host. It validates the returned payment ID, invoice, amount, BDT currency, `sale` intent, `Initiated` status, signature and exact expected redirect host before storing the encrypted redirect and transitioning to `PENDING`.
5. The API returns the redirect URL, payment ID, a one-time payment-status capability and expiry. The browser redirects to bKash. Keep the status capability in application memory/session state; do not put it in a URL or logs.
6. bKash returns to `/api/ecommerce/v1/payments/bkash/callback` with `state`, `paymentID`, `status` and `signature`. The callback checks state/signature, then executes or queries bKash. Callback parameters alone never settle an order.
7. Only a provider response matching the stored payment ID, merchant invoice, exact amount, BDT currency, `sale` intent and completed status may be recorded as paid. BMS verifies the collectable amount and records the online collection inside the existing order transaction. Unmatched/ambiguous cases move to `REVIEW`; they are not silently marked paid.
8. The callback redirects to the HTTPS origin/path pinned when checkout began, adding non-sensitive `ecommercePaymentId` and `ecommercePaymentStatus` values. The site may call `POST /payments/bkash/status` with the payment ID and one-time capability to query/reconcile status.

One payment attempt is allowed per site/order. An idempotent retry can return the existing pending redirect and rotates the status capability; conflicts require status review rather than automatic creation of a second provider payment. Provider-create or reconciliation failures are not automatically retried as new charges.

## Token safety and rate budget

- Access/refresh tokens are encrypted at rest and refreshed under a short database lease to avoid concurrent token grants for a site.
- `EcommerceBkashTokenBudget` is keyed by SHA-256 application-key hash plus environment. Sites sharing one merchant application share the same atomic hourly counter. The implementation caps authorization calls at two per hour per application/environment, conservatively counting grants and refreshes together.
- Both bKash HTTP request paths have timeouts, `cache: no-store`, and `redirect: error`; the provider URL is selected from a fixed enum, not user input.
- Redirect URLs are accepted only for `sandbox.payment.bkash.com` in sandbox or `payment.bkash.com` in production.
- Payment status lookup rejects temporary test credentials. The playground requires a pasted live site API key for the bKash route and displays a confirmation warning; the configured bKash environment still determines sandbox vs production.

## Statuses and operations

Payment status values are defined by `EcommercePaymentStatus`; an order also has its own payment status. Review queues and admin analytics must account for `PENDING`, `FAILED`, `CANCELLED` and `REVIEW` rather than assuming callback return means paid. There is no automatic refund, dispute, chargeback, or second-attempt workflow in this implementation.

The API contract is in `src/features/ecommerce/openapi.ts`; orchestration is in `src/features/ecommerce/payments.ts` and provider calls in `src/features/ecommerce/bkash.ts`. The provider integration was checked against the official [bKash Create Payment reference](https://developer.bka.sh/docs/create-payment-3.md), but **no sandbox or production request, callback, charge, or settlement has been run in this branch**. Database migration and end-to-end settlement verification remain release gates.