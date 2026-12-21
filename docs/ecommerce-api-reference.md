# Ecommerce API reference

The canonical contract is [`ECOMMERCE_OPENAPI`](../src/features/ecommerce/openapi.ts), served publicly as `GET /api/ecommerce/v1/openapi.json`. The dashboard reference at `/ecommerce/docs` is built from that same contract. All routes below are relative to `/api/ecommerce/v1`.

## Authentication and tenancy

| Credential | Transport | Purpose |
|---|---|---|
| Site API key (`ec_live_…` or `ec_test_…`) | `Authorization: Bearer …` | Required for ordinary site API operations. The stored key selects the site; request parameters cannot switch sites. |
| Customer session | `X-Ecommerce-Customer-Token` | Required with the site API key for customer-owned account/order operations. |
| Cart capability | `X-Ecommerce-Cart-Token` | Required for guest cart read/update/delete/validation. Tokens are returned once when a cart is created. |
| Public tracking key (`ec_track_…`) | `X-Ecommerce-Public-Tracking-Key` | Restricted to browser heartbeat and browser-event routes, with configured storefront `Origin` validation. |
| Meta feed token | `?token=…` or `X-Ecommerce-Feed-Token` | Dedicated credential for the Meta CSV feed; it is not interchangeable with an API key. |

Use `read`, `write` and/or `customer` scopes as appropriate. Temporary test credentials are marked test and cannot initiate or query bKash payment. API requests use JSON where a body is present. Orders and bKash checkout require an `Idempotency-Key` of 8–120 characters. Error responses use the API error envelope; validation errors may include field errors. Do not treat CORS as authentication.

## System, storefront and catalogue

| Method | Route | Notes |
|---|---|---|
| GET | `/openapi.json` | Public OpenAPI 3.1 contract; no site key. |
| GET | `/health` | Credential-bound site health. |
| GET | `/site`, `/config` | Public checkout/site config; `/config` is an alias. Includes public tracking configuration, never provider secrets. |
| GET | `/locations` | Bangladesh divisions/districts; pass `district` to retrieve its upazilas. |
| GET | `/catalog/categories`, `/catalog/brands` | Site-published catalogue metadata. |
| GET | `/catalog/products` | Paged list; filters include `q`, `category`, `brand`, `featured`, `inStock`, `minPrice`, `maxPrice`, `sort`, `page`, `pageSize`. Free-text query responses are not cached. |
| GET | `/catalog/products/{productId}` | Product ID or slug. |
| GET | `/catalog/products/{productId}/related` | Related site-published products; optional `limit` (1–20). |
| GET | `/catalog/search/suggestions?q=…` | Site-scoped search suggestions. |
| GET | `/inventory/availability?stockItemId=…` or `?sku=…` | Supply exactly one identifier; returns aggregated Available stock, not per-store balances. |
| POST | `/inventory/availability/bulk` | Supply one unique list of `stockItemIds` or `skus`, up to 100. |

### Published product shape

`/catalog/products`, `/catalog/products/{id}` and `/catalog/.../related` return the same object. All amounts are decimal strings; availability is live and never cached. A product's fields come from BMS and are edited in the Catalogue module:

| Field | Meaning |
|---|---|
| `id`, `title`, `slug` | Stable product identity. `slug` is unique and URL-safe. |
| `shortDescription`, `description`, `longDescription` | `shortDescription` is the summary for cards/search; `description` and `longDescription` are the same long text (both kept for compatibility). |
| `imageUrl`, `images[]` | Primary image and the ordered gallery (`url`, `alt`, `position`). |
| `category`, `categorySlug`, `brand`, `brandSlug` | Classification. `brand` may be null. |
| `featured` | Merchandising flag set in BMS. |
| `seo`, `social` | `{ title, description }` and `{ title, description, image }`; each value may be null when the product inherits nothing. |
| `specifications[]` | `{ label, value }` structured facts (material, warranty…), ordered. |
| `tags[]` | Free-form merchandising labels, unique per product. |
| `variants[]` | One entry per sellable stock item, described below. |

Each variant carries `id` (stock item id, what carts and orders use), `sku`, `title`, `variant` (label such as “Red / 42”, null for a default variant), `price` (the effective pay price), `listPrice`, `sellingPrice`, `discountPrice` (null when no discount applies) and `onSale`. `imageUrl` is the *resolved* variant image — the variant's own photo, else its image-capable attribute value's photo, else the product image — so a storefront never re-implements inheritance. `attributes[]` gives `{ attributeId, attribute, attributeSlug, valueId, value }` for the option chips.

`available` and `inStock` are added per variant on every request from the site's associated stores. Costs, suppliers, internal store names, per-store balances, certificates and internal users are never part of this contract.

## Carts, checkout and customers

| Method | Route | Notes |
|---|---|---|
| POST | `/carts` | Creates a cart and returns its one-time cart token. |
| GET, PATCH, DELETE | `/carts/{cartId}` | Site-bound cart; guest requests need `X-Ecommerce-Cart-Token`. Signed-in carts also require the owning customer session. |
| POST | `/carts/{cartId}/validate` | Rechecks current prices, stock and coupon. |
| POST, DELETE | `/carts/{cartId}/coupon` | Apply or remove a coupon. |
| POST | `/carts/{cartId}/merge` | Merge guest cart into the signed-in customer's cart. |
| POST | `/cart/quote`, `/checkout/quote`, `/checkout/validate` | Quote or validate current lines; server calculates pricing, stock and delivery. |
| GET | `/coupons` | Active public coupons. |
| POST | `/coupons/validate` | Validate a coupon against a subtotal. |
| POST | `/checkout`, `/orders` | Create a COD Website order. Requires write scope and `Idempotency-Key`; the server chooses the configured order store. `paymentMethod` is restricted to `COD` here. |
| POST | `/customers/register`, `/customers/login` | Create a site account or receive a customer session. `/customers/auth/register` and `/customers/auth/login` are compatibility aliases. |
| POST | `/customers/logout` | Revoke the current customer session. |
| GET, PATCH | `/customers/me` | Read or update the signed-in profile and addresses. |
| POST | `/customers/me/password` | Change password; other sessions are revoked. |
| GET, POST | `/customers/me/addresses` | Read or add saved addresses (maximum ten). |
| PUT, DELETE | `/customers/me/addresses/{addressId}` | Replace or remove an owned address. |
| GET | `/orders` | List signed-in customer's site orders with pagination. |
| GET | `/orders/{orderId}` | Read one owned order. |
| GET | `/orders/{orderId}/tracking` | Read customer-owned order/courier status history. |
| POST | `/orders/{orderId}/cancel` | Request cancellation through existing BMS transition rules; body contains a reason. |
| GET | `/orders/track`, `/tracking/guest`, `/tracking/orders/{orderCode}` | Guest lookup requires order code and customer phone. |

## Delivery and payments

| Method | Route | Notes |
|---|---|---|
| GET | `/shipping/methods` | Read site delivery configuration, including any descending-priority district templates. |
| POST | `/shipping/quote` | Body: `{ "subtotal": "…", "district": "Dhaka" }`; the highest-priority matching template wins. If configured templates do not match, the default applies; legacy district rates apply only when the template list is empty. The free-shipping threshold is applied server-side. |
| GET | `/payments/methods` | Returns only methods enabled and fully configured for the site: COD and/or bKash. |
| POST | `/payments/bkash` | Starts a bKash Tokenized Checkout and creates/replays the site order. Requires a live site API credential, write scope, `Idempotency-Key`, enabled bKash credentials, HTTPS storefront configuration, and body `paymentMethod: "BKASH"`, `items`, customer/delivery fields and a same-origin HTTPS `returnUrl`. The server calculates the amount. Returns order data plus payment ID, redirect URL, one-time payment status token and expiry. Use only a sandbox merchant/wallet unless a live payment is intended. |
| POST | `/payments/bkash/status` | Requires a non-test site API key with read scope. Body: `{ "paymentId": "…", "paymentToken": "…" }`. The token is a payment-specific capability returned at checkout; keep it out of URLs and logs. The server queries bKash before reporting/settling provider completion. |
| GET | `/payments/bkash/callback` | Provider callback; no site API key. bKash supplies `state`, `paymentID`, `status` and `signature`. Callback state/signature are checked and payment is executed/queried before settlement. The response redirects to the return origin/path pinned at checkout with non-sensitive payment status parameters. |

Payment errors that cannot be reconciled are left for review rather than treated as paid. Callback values alone do not mark an order paid.

## Tracking and feeds

| Method | Route | Notes |
|---|---|---|
| GET | `/tracking/config` | Site API-key read of public pixel IDs, enabled flags and event toggles only. |
| POST | `/tracking/heartbeat` | Public tracking key and matching storefront `Origin`; hashes random visitor/session IDs before storage. |
| POST | `/tracking/events` | Site API key or public tracking key. Public events require matching storefront `Origin`, cannot claim `Purchase`, and cannot include customer/order IDs. |
| POST | `/tracking/events/batch` | Same rules as single event, with a maximum batch size of 100. |
| GET | `/feeds/meta` | Dedicated feed token in query or header; returns CSV. Uses the short description (falling back to the long one), the effective variant image, and the first gallery image as `additional_image_link`. |

For browser events, HTTPS page URLs must use the configured storefront origin. The browser client/server strip query strings and fragments from explicit page/referrer fields; `search_string` is removed before server-side provider delivery. Third-party browser SDKs may still inspect the document location, so do not put personal or secret values in storefront URLs. The public key does not permit arbitrary API access.

## Internal operational endpoints (not site storefront operations)

These Next.js routes share the `/api/ecommerce/v1` URL prefix for deployment organization, but they do not dispatch through the site-key `handleEcommerceApiRequest` contract and are intentionally excluded from the OpenAPI-generated site playground:

| Method | Route | Authentication / effect |
|---|---|---|
| POST | `/api/ecommerce/v1/admin/playground` | Dashboard session plus `ecommerce.playground`; validates an OpenAPI-listed operation, proxies it in-process, and removes temporary test credentials. It does not accept caller-selected upstream URLs. |
| POST | `/api/ecommerce/v1/cron/tracking` | Requires the configured `ECOMMERCE_CRON_SECRET`; retries provider/webhook outboxes and prunes expired visitor sessions. It must not be triggered with a site API key. |

`OPTIONS` is also handled by the shared CORS wrapper as a transport preflight, not a business operation. The site playground lists every method/path declared in `ECOMMERCE_OPENAPI`; a catalog test checks exact operation parity and response-envelope schema presence. Domain-specific success `data` payloads remain partially open-shaped and are an outstanding contract-typing improvement.

## Request examples

```http
POST /api/ecommerce/v1/payments/bkash
Authorization: Bearer ec_live_<issued-key>
Idempotency-Key: checkout-session-12345
Content-Type: application/json

{
  "paymentMethod": "BKASH",
  "items": [{ "stockItemId": "<published-stock-item>", "quantity": 1 }],
  "customerName": "Example Customer",
  "customerPhone": "01712345678",
  "deliveryAddress": "House 1, Road 1",
  "deliveryDistrict": "Dhaka",
  "returnUrl": "https://shop.example.test/checkout/complete"
}
```

```http
POST /api/ecommerce/v1/payments/bkash/status
Authorization: Bearer ec_live_<issued-key>
Content-Type: application/json

{ "paymentId": "<returned-payment-id>", "paymentToken": "<returned-one-time-capability>" }
```

The dashboard API reference expands each operation's security, parameters, request body and response definitions from `src/features/ecommerce/openapi.ts`, and exposes the reusable component schemas. The playground operation catalog is also generated from those paths and methods. The shared success envelope intentionally leaves route-specific `data` open-shaped, so endpoint-specific response fields are not yet fully typed; see the implementation-status limitations.