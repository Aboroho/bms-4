# ROMS API

This is the integration guide and route reference for the API wired in this repository. `/api/v1` is additive: it reuses existing feature actions and services, and preserves the application’s permission, store-scope, financial-visibility, validation, and workflow checks.

## Quick start

### 1. Provision an integration user

Create a dedicated user through the existing administration screen. Give it a non-administrator role with only the permissions the integration needs, assign only the stores it should access, and set a strong password. Do not use a staff member’s personal account or an administrator account for an unattended integration. This API currently issues user-backed Better Auth sessions; it does **not** provide static API keys or an OAuth client-credentials flow.

### 2. Sign in and obtain a bearer token

The public Better Auth endpoint is `POST /api/auth/sign-in/email`. It accepts an **email** and password (the web UI also accepts usernames, but this endpoint does not). Use the `set-auth-token` response header as the bearer token:

```sh
export BMS_BASE_URL='https://bms.example.com'

curl -i -X POST "$BMS_BASE_URL/api/auth/sign-in/email" \
  -H 'Content-Type: application/json' \
  --data '{"email":"integration@example.com","password":"replace-with-secret"}'
```

Copy the `set-auth-token` header value (without quotes) into a secret store or a protected process environment variable:

```sh
export BMS_TOKEN='<set-auth-token value>'
```

The sign-in response is Better Auth’s response format, **not** the v1 `{ok,data}` envelope. It includes a `token` in its JSON body as well; the `set-auth-token` header is the recommended value for bearer clients. Keep tokens and passwords secret, use HTTPS, and never commit them or put long-lived integration credentials in browser source code.

### 3. Call a query or action

```sh
curl --fail-with-body -sS \
  "$BMS_BASE_URL/api/v1/queries/orders?page=1&pageSize=25&status=PENDING" \
  -H "Authorization: Bearer $BMS_TOKEN" \
  -H 'Accept: application/json'
```

```sh
curl --fail-with-body -sS -X POST \
  "$BMS_BASE_URL/api/v1/actions/orders/change-status" \
  -H "Authorization: Bearer $BMS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"orderId":"order_123","status":"CONFIRMED","reason":null,"override":false}'
```

A minimal JavaScript example (Node.js or a browser app with the CORS setup below) is:

```js
const signIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
const authBody = await signIn.json();
if (!signIn.ok) throw new Error(authBody.message ?? `Sign-in failed: ${signIn.status}`);
const token = signIn.headers.get('set-auth-token') ?? authBody.token;
if (!token) throw new Error('Sign-in did not return a bearer token.');

const response = await fetch(`${baseUrl}/api/v1/queries/me`, {
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
});
const result = await response.json();
if (!response.ok || !result.ok) {
  throw new Error(result.error?.message ?? `API request failed: ${response.status}`);
}
console.log(result.data);
```

Keep a browser-held token in memory where practical; persistent JavaScript storage is exposed to scripts running in that origin.

### 4. Session lifecycle

Sessions are configured to expire after 7 days and use a 24-hour update age. A revoked, expired, or inactive-user session returns `401`; sign in again to obtain a new token. Password changes and administrator password resets revoke existing sessions. To sign out/revoke the current session, call `POST /api/auth/sign-out` with the same bearer header and a JSON `{}` body. Better Auth also exposes `GET /api/auth/get-session` to check the session; if a response includes a new `set-auth-token` header, store that value. These are session tokens, not OAuth refresh tokens.

## Base URL, transport, and data types

- Set `BMS_BASE_URL` to the application origin, with no `/api` suffix. Versioned routes are under `/api/v1`.
- Queries use `GET /api/v1/queries/{operation}` with URL query parameters. Actions and picker actions use `POST /api/v1/actions/{action}` with `Content-Type: application/json`.
- Action JSON bodies are limited to 2 MiB. Empty action bodies are treated as `{}`. A wrong or missing JSON content type returns `415`; malformed JSON returns `400`.
- Successful v1 responses use `{ "ok": true, "data": ... }`. Actions normally return HTTP `200`, including create actions. An action returning no value has `data: null`.
- Errors use `{ "ok": false, "error": { "code", "message", "fieldErrors?", "details?" } }`. See HTTP status mappings below. Unexpected errors return a generic `500` message and are logged server-side; exception text is not exposed.
- Date-time values serialize as ISO-8601 JSON strings. Date-only request fields in examples use `YYYY-MM-DD`. Bigints serialize as decimal strings. Prisma decimal fields serialize as decimal strings where present; decimal scale is not fixed (for example, `100.00` may be returned as `100`). Treat monetary values as decimal strings and avoid binary floating-point arithmetic.
- IDs are opaque strings. Do not infer IDs from codes or generate IDs for resources; use IDs returned by the API.
- V1 responses use `Cache-Control: no-store`. The existing feature action result, validation, and field-error semantics are retained.

### HTTP status and error handling

| Status | Meaning / client response |
|---|---|
| `400` | Malformed JSON request body. Correct the request before retrying. |
| `401` | Missing, expired, revoked, or inactive-user session. Sign in again; do not retry the same request unchanged. |
| `403` | Permission or store-scope denial. Ask an administrator to adjust the integration user’s role or assigned stores; do not retry automatically. |
| `404` | Unknown route/operation or resource not found. |
| `405` | Wrong HTTP method; the response includes `Allow`. Queries are `GET`, actions are `POST`. |
| `409` | State/version conflict or an operation no longer allowed in the current workflow. Re-read the resource and reconcile before retrying. |
| `413` | Action body exceeds 2 MiB. |
| `415` | Action body is not sent as `application/json`. |
| `422` | Validation or business-rule error. The response may include `fieldErrors` keyed by field path. |
| `500` | Unexpected server error. The response is generic; use server logs for diagnosis. |
| `502` / `503` | Upstream integration failure or temporarily unavailable provider. Retry only when safe for that operation. |

Some errors from legacy `/api/*` routes and Better Auth use their existing formats rather than the v1 envelope. Read the route-specific notes below.

## Browser CORS and preflight

CORS is only needed when browser JavaScript is hosted on a different origin from BMS; it does not apply to server-to-server, native, or desktop clients. For an external browser app, set both variables on the BMS server to the browser app’s exact origin(s), comma-separated, with no path or wildcard:

```dotenv
API_CORS_ORIGINS="https://portal.example.com"
BETTER_AUTH_TRUSTED_ORIGINS="https://portal.example.com"
```

`API_CORS_ORIGINS` controls CORS for `/api/v1/*`, `/api/auth/*`, `/api/reports/*`, `/api/uploads*`, and `/api/courier/status`. Better Auth’s `BETTER_AUTH_TRUSTED_ORIGINS` separately permits sign-in requests from that origin. Both may contain multiple exact origins, for example `https://portal.example.com,https://admin.example.com`. Leave them empty for same-origin or non-browser integrations.

The server answers `OPTIONS` preflight requests for the supported methods and `Accept`, `Authorization`, and `Content-Type` headers. A preflight with an unconfigured origin, method, or header returns `403`; browser clients should check both origin allowlists and the requested method/headers when diagnosing a blocked request. It exposes `set-auth-token` for sign-in and download metadata such as `Content-Disposition`. It does **not** enable cross-origin cookies or `Access-Control-Allow-Credentials`; browser integrations should sign in and send `Authorization: Bearer ...`. CORS is not authentication: allowlisting an origin does not grant a session, permission, or store access. The courier webhook is intended for signed server-to-server callbacks, not browser CORS.

## Authentication, permissions, and store scope

The v1 router authenticates every query and action. It accepts the current Better Auth cookie session or a Better Auth bearer session token in `Authorization: Bearer <token>`. External integrations should use bearer auth. The API loads the active application user, role permissions, and assigned stores using the same Better Auth session validation as the web application. Inactive or invalid sessions are unauthenticated.

Administrators bypass permission checks, as they do in the app. Unless noted as “any of”, listed permission keys are all required. Feature actions retain additional permission, workflow, version, store, audit, idempotency, stock, financial, and transaction checks implemented by their existing wrappers/services; this document summarizes the entry permission and calls out important extra gates.

Store-aware reads use the active store from the existing `bms_store` cookie/primary-store fallback unless a route documents a `store` or `storeId` selector. A selector may only pick an assigned active store. `all` is available to administrators only. Mutations that name a store continue to run their existing store-access checks. Some directory, customer, payment, and administration data is business-wide in the current application and is not filtered by a store selector.

## Query and action client behavior

- For paginated queries that support `page` and `pageSize`, `page` defaults to `1`; page-size defaults are operation-specific and are capped at `100`. Use the route reference for each operation’s supported filters. Repeat parameters such as `stockItemId` or `status` where documented; some list filters also accept comma-separated values.
- Encode query parameters with a URL builder (`URLSearchParams` in JavaScript) rather than concatenating unescaped user input.
- POST actions reuse existing validation and may have side effects. Do not blindly retry a timed-out mutation. If an action documents `idempotencyKey`, reuse the same key when retrying the same logical operation; do not reuse it for a new operation. Where `expectedVersion` is required, send the version from the latest read and re-read/reconcile after a `409`.
- The API has no per-integration API key or quota. Protect the deployment with appropriate network controls and rate limiting for your environment; Better Auth applies its configured sign-in rate limits.

## Common response examples

Success:

```json
{"ok":true,"data":{"id":"order_123","code":"ORD-001"}}
```

Validation error:

```json
{"ok":false,"error":{"code":"VALIDATION","message":"Please fix the highlighted fields.","fieldErrors":{"quantity":["Enter a quantity greater than zero"]}}}
```

## Versioned query routes

All routes below are `GET /api/v1/queries/{operation}`. Except for `me`, `stores`, and user-scoped notifications, the permission shown is required (administrators bypass). Response `data` is the existing read model/feature result; fields listed are its main shape, not an exhaustive schema for nested relations.

| Operation / example | Permission | Purpose, parameters, and main `data` shape |
|---|---|---|
| `me` | Authenticated | Current API user profile, role, permissions, stores, primary store, password-change flag, and theme preference. No parameters. `data: {id,name,email,role,permissions,storeIds,primaryStoreId,...}`. |
| `stores?storeId=all` | Authenticated | Accessible store list and active selection. Non-admins see only their assigned active stores; `storeId` may select one accessible store or `all` for administrators. `data: {stores,activeStoreId,isAllStores}`. |
| `overview?storeId=store_123` | `orders.view` | Overview counts, recent orders, operational warnings, courier setup state, and active-store summary. Store-scoped. `data: {store,counts,recentOrders,warnings,courierUnconfigured}`. |
| `activity?page=1&pageSize=50&module=orders&overrides=1&q=ORD-001` | `activity.view` | Paginated activity/audit log; supports `page`, `pageSize` (max 100), `module`, `q`, and `overrides=1`. `data: {rows,total,page,pageSize}`. Includes before/after JSON as the existing activity screen does; cost-specific fields in audit JSON are omitted without `costs.view`. |
| `products?page=1&pageSize=20&q=shoe&status=ACTIVE&type=VARIANT&stock=IN_STOCK&storeId=store_123` | `products.view` | Product catalogue list. Filters: `q`, `categoryId`, `brandId`, `status=ALL\|ACTIVE\|INACTIVE\|ARCHIVED`, `type=ALL\|REGULAR\|VARIANT`, `stock=ALL\|IN_STOCK\|LOW\|OUT`, paging, and store selection. Purchase costs are omitted without `costs.view`. `data: {rows,total,page,pageSize}`. |
| `products?id=product_123&store=store_123` | `products.view` | Product detail, variants, store balances, recent movements, and stock totals. `store` selects one accessible active store; `store=all` is administrator-only. Without a selector, uses the current store context. Balances and movements are narrowed to that selection; all visible stores are included only for an administrator selecting all. Purchase costs and cost history use the existing `costs.view` redaction. `data: {product,balances,scopedBalances,totalStock,movements}`. |
| `catalogue/options` | Any of `products.view`, `products.create`, `products.edit`, `orders.edit`, `catalog_settings.manage` | Active catalogue categories, brands, and attributes/values for product and order-line workflows. `data: {categories,brands,attributes}`. |
| `inventory?store=store_123&page=1&pageSize=30&q=SKU-1&stockStatus=LOW` | `inventory.view` | Inventory overview and paginated stock rows; supports `q`, `categoryId`, `brandId`, `stockStatus`, paging, and store selection. Valuation fields are included only with `costs.view`. `available` is the stored sellable bucket; `onHand` is derived as Available + Booked. Physical rack stock and pending rack tasks are managed in the web app at `/inventory/racks` and are not part of this bucket-based API response. `data` is the existing inventory overview plus `page`, `pageSize`, and `activeStoreId`. |
| `inventory/adjustments?store=store_123&page=1&pageSize=25&q=ADJ-001&status=POSTED` | `inventory.view` | Adjustment list, or a detail when `id=adjustment_123` is supplied. Lists are store-scoped; `status` is `DRAFT`, `POSTED` or `REVERSED`. `data: {rows,total,page,pageSize}` or the existing adjustment detail. |
| `inventory/movements?storeId=store_123&stockItemId=item_123&take=30` | `inventory.view` | Recent ledger movements for one stock item at one accessible store. `take` defaults to 10 and is capped at 100. `data` is an array of existing movement rows. |
| `transfers?storeId=store_123&page=1&pageSize=20&status=POSTED&q=TR-001` | `transfers.view` | Transfer list/status counts, or transfer detail when `id=transfer_123` is supplied. `status` is `POSTED` or `REVERSED`; transfers post immediately, so there is no in-transit state. Detail is visible when the user can access either endpoint store (administrators see all). `data: {rows,total,page,pageSize,statusCounts}` or transfer detail. |
| `transfers/options?storeId=store_123` | `transfers.view` | Accessible active transfer-store options and status counts. `data: {stores,statusCounts}`. |
| `transfers/availability?storeId=store_123&stockItemId=item_1&stockItemId=item_2` | `transfers.create` | Sending-store availability for requested stock items. At most 200 `stockItemId` values. `data` is the existing balance list. |
| `purchases?storeId=store_123&page=1&pageSize=20&status=PENDING&vendorId=supplier_123&q=PUR-001` | `purchases.view` | Purchase list, or purchase detail when `id=purchase_123` is supplied. `status` is `PENDING`, `PARTIALLY_RECEIVED`, `COMPLETE` or `CANCELLED`. Store-scoped. Declared totals, charges, and line/receipt costs are redacted without `costs.view`. `data: {rows,total,page,pageSize}` or purchase detail. |
| `purchases/options?storeId=store_123` | `purchases.create` | Purchase picker filters, accessible stores, and supplier choices only when the user also has `suppliers.view` (or is an administrator). `data: {categories,brands,suppliers,stores,activeStoreId}`. |
| `customers?page=1&pageSize=25&q=017&status=ACTIVE` | `customers.view` | Customer list/detail. List filters include `q`, `name`, `phone`, `status`, `activity`, `from`, `to`, paging. The directory is business-wide as in the current application. `id=customer_123` returns the profile and, only with `orders.view`, its latest 25 orders from the selected accessible store (`store=all` is administrator-only); order count and recency are scoped to the same store selection. Without `orders.view`, `orders` is empty and the profile’s order count/recency are null. `data: {rows,total,page,pageSize}` or `{customer,orders}`. |
| `suppliers?q=ABC&status=ACTIVE` | `suppliers.view` | Supplier directory, or supplier detail and recent purchase references when `id=supplier_123` is supplied. Purchase totals are redacted without `costs.view`. Business-wide as in the app. `data` is the existing list or supplier detail. |
| `suppliers/options` | `suppliers.view` | Active supplier picker options. Purchase creation without `suppliers.view` continues to use the separate `purchases/options` endpoint, which intentionally omits supplier-directory data. `data` is an array. |
| `orders?storeId=store_123&page=1&pageSize=25&status=PENDING,CONFIRMED&q=ORD-001` | `orders.view` | Order list/status counts or detail when `id=order_123` is supplied. `status` accepts any internal order status (including system-owned `PACKAGED` and derived `PD_PROCESSING`/`PX_PROCESSING`), repeated or comma-separated. `lineStatus` accepts `DISPATCHED`, `DELIVERED`, `RETURN_PROCESSING`, `EXCHANGE_PROCESSING`, `RETURNED`, `EXCHANGED`, `DAMAGED` or `LOST`. Other filters: `courierStatus`/`courier`, `settlement`, `channel`, `customerName`, `phone`, `courierProvider`, `paymentStatus`/`payment`, `product`, `exchange=yes\|no`, `preorderAvailability`, `district`, `from`, `to`, and `flag` (`courier_sync`, `courier_conflict`, `exchange_not_received`, `return_pending`, `delivery_attention`). Detail checks assigned-store access and removes line cost snapshots and cost-specific audit values without `costs.view`. `data: {rows,total,page,pageSize,statusCounts}` or order detail. |
| `orders/returns-context?orderId=order_123` | `orders.view` | Existing return/refund/exchange read model for an order; also checks access to the order’s store. `data: {order,lines,refundable,paid,openReturns,inTransit,canStartReturn,canRefund,canExchange}`. |
| `orders/exchange-draft?originalOrderId=order_123&selections=%5B%7B%22orderLineId%22%3A%22line_1%22%2C%22quantity%22%3A1%7D%5D` | `orders.create`, `exchanges.view` and `exchanges.create` in the original order's store | Validates the selected original delivered quantities and returns the existing replacement-order draft. Uses assigned-store and current return/exchange eligibility checks. `data` is the draft or `null` when the selection is no longer eligible. |
| `returns?status=RETURN_PROCESSING&q=ORD-001` | `returns.manage` | Business-wide return list; supports `q` and a `status` filter on the return entry (`RETURN_PROCESSING`, `RETURNED`, `DAMAGED`, `LOST`, `CANCELLED`). `data` is the return-row array with its order, line and open quantities. |
| `payments?page=1&pageSize=20&provider=steadfast&status=PAID&matching=unmatched&quick=WARNINGS&q=PMT-001` | `payments.view` | Courier-payment list/detail (`id=payment_123`), provider options, quick counts, and totals. Filters include `provider`, `status`, `method`, `matching=unmatched\|matched`, `discrepancy=any`, `quick`, `createdFrom`, `createdTo`, `paidFrom`, `paidTo`, `q`, paging. Payment data is business-wide, matching the `/courier-payment` screen. `data: {rows,total,providers,quickCounts,totals}` or payment detail. Association rows expose only this payment's consignment money: `collected` (`cod_amount`, 0 when cancelled), `deliveryCharge`, `codCharge`, `netReceived` and their sources. |
| `payments/summary` | `payments.view` | Existing aggregate matched/received settlement summary. `data: {matched,received}`. |
| `payments/providers` | `payments.view` | Known courier-payment providers. `data` is a string array. |
| `reports/catalogue` | `reports.view` | Report definitions, categories, and range presets. `data: {reports,categories,rangePresets}`. |
| `reports/run?slug=sales-by-date&from=2026-12-01&to=2026-12-09&store=store_123` | `reports.view`; `reports.profit` also required for profit reports | Executes the existing report engine. `slug` defaults to `sales-by-date`; dates default to the configured current report range. Store selection is restricted to accessible stores (`store=all` is administrator-only). Other supported filters: `channel`, `categoryId`/`category`, `brandId`/`brand`, `status`, `stockStatus` (`LOW`, `OUT`, `BOOKED`, `IN_TRANSIT`, `DAMAGED`), `movementType`, `supplierId`/`supplier`, `courier`, `paymentStatus`, `reason`, `groupBy`. These stock-status values match `reports/options` and the report page. The `purchase-costs` report additionally requires `costs.view`; inventory-valuation rows retain the existing cost redaction without it. `data` is the existing report definition, table, headline, and applied filters. |
| `reports/order-profit?id=order_123` | `reports.profit` | Per-order profit/cost detail, using the existing profit calculation; also checks that the caller can access the order’s store. `reports.profit` is the financial-visibility gate for this result. `data: {order,lines,totals,refunds,...}`. |
| `reports/options?store=store_123` | `reports.view` | Active report filter options, report definitions, statuses, and range presets. `data: {categories,brands,suppliers,stores,couriers,reports,reportCategories,rangePresets,orderStatuses,stockStatuses,paymentStatuses}`. |
| `reports/exports` | `reports.view` | Latest export jobs visible to the caller (non-admins see their own; administrators see all). `data` is the export-job array. |
| `admin/users` | `users.manage` | Users, roles, and stores used by account administration. `data: {users,roles,stores}`. |
| `admin/roles` | `roles.manage` | Role definitions and permissions. `data` is the role array. |
| `admin/employees` | `employees.manage` | Employee records and user choices. `data: {employees,users}`. |
| `settings/general` | `settings.manage` | Existing general application settings. `data` is the settings object. |
| `settings/catalogue` | `catalog_settings.manage` | Catalogue settings/read model. `data` is the existing catalogue-settings result. |
| `settings/courier` | `settings.manage` | Courier settings (secrets masked by the service), recent courier events, and demo parcels awaiting an event. `data: {settings,events,demoParcels}`. |
| `notifications?limit=20` | Authenticated; notification visibility is user/store/permission-scoped | Visible notifications for the current user. `limit` defaults to 20 and is capped at 100. `data` is the existing notification list. |

## Versioned action routes

All routes below are `POST /api/v1/actions/{action}` and take the JSON body shown. The permission column lists the entry permission; administrators bypass these checks. Actions use the existing feature schemas and services, so optional/default fields and additional domain rules remain those in the application. `…` in an example means include the other fields required by that feature schema; it is explanatory notation, not literal JSON. Successful `data` is the result listed or the exact feature-action result, including `null` for void actions.

### Authentication, products, and pickers

| Action | Permission | Request body example | Successful `data` / relevant rules |
|---|---|---|---|
| `auth/change-password` | Authenticated | `{"currentPassword":"OldPass123","newPassword":"NewPass456","confirmPassword":"NewPass456"}` | `null`. New password must be at least 8 characters, differ from the current password, and match confirmation; existing sessions are revoked. |
| `products/create` | `products.create` | `{"title":"Classic Shoe","baseSku":"SHOE-001","productType":"REGULAR","categoryId":"cat_1","sellingPrice":"1000.00","variants":[]}` | `{id}`. Reuses product validation, SKU/slug rules, cost visibility, idempotency, and stock-item creation. |
| `products/update` | `products.edit` | `{"productId":"product_1","expectedVersion":2,"title":"Classic Shoe","baseSku":"SHOE-001","productType":"REGULAR","categoryId":"cat_1","sellingPrice":"1000.00","variants":[{"id":"variant_1","sku":"SHOE-001-BLK","attributeValueIds":{"attr_colour":"value_black"},"sellingPrice":"1000.00","cost":"600.00","isActive":true}]}` | `{id}`. Requires current version; existing variant/stock identities and cost rules are preserved. |
| `products/archive` | `products.archive` | `{"productId":"product_1","reason":"Discontinued item"}` | `{id}`. Archives without deleting inventory/financial history. |
| `products/restore` | `products.restore` | `{"productId":"product_1"}` | `{id}`. |
| `products/duplication-source` | `products.create` | `{"productId":"product_1"}` | The catalogue data needed to build a **browser-side duplication draft**. Creates nothing: no Product, ProductVariant or StockItem row is written. The browser keeps the draft in IndexedDB and submits the normal `products/create` action when the user saves. The former `products/duplicate` endpoint, which created a second product record immediately, has been removed. |
| `products/export` | `products.export` | `{"kind":"ALL"}` / `{"kind":"SELECTED","productIds":[…]}` / `{"kind":"FILTERED","q":"…","status":"ACTIVE"}` | `{fileName, contentBase64, productCount, includeCosts, imageWarnings, missingProductIds}`. Returns an `.xlsx` product workbook. Cost columns are present only when the caller also holds `costs.view`; without it the columns are not written at all. |
| `products/import/preview` | `products.import` | `{"fileName":"p.xlsx","contentBase64":"…","options":{…}}` | Parses and validates the workbook and returns `{previewToken, plan, canImport, permissions, limits}`. Writes nothing. |
| `products/import/commit` | `products.import` | the same payload plus `previewToken` | `{imported, skipped, failed, createdDefinitions, uploadedImages, summary}`. Create-only: an existing product id is skipped, never updated. |
| `products/activate` | `products.restore` | `{"productId":"product_1"}` | `{id}`. Flips the existing record status INACTIVE → ACTIVE; inactive products appear only on the Product List until activated. |
| `products/deactivate` | `products.archive` | `{"productId":"product_1","reason":"optional note"}` | `{id}`. Flips ACTIVE → INACTIVE without archiving; history stays intact. |
| `products/delete` | `products.delete` | `{"productId":"product_1","confirmation":"SHOE-001","reason":"Created by mistake"}` | `{id, title, baseSku}`. **Permanent and irreversible** — archive is the reversible alternative. `confirmation` must be the product's own base SKU. Refused with an explanatory message when the product has any order, purchase, receipt, transfer, stock movement, adjustment, inventory balance, rack record, ecommerce site publication, customer review or wishlist association. Catalogue data owned by the product (images, specifications, tags, attributes, variants, stock items) is deleted with it. |
| `products/deletion-check` | `products.view` | `{"productId":"product_1"}` | `{eligible, permitted, blockers[{code,label,count}], message}`. Read-only: whether the product can currently be permanently deleted and, if not, exactly which records are protecting it. `permitted` is false when the caller lacks `products.delete`. |
| `products/cart-options` | `products.view` | `{"productId":"product_1"}` | `{productId, title, baseSku, productType, sellable, reason, options[]}`. The active, sellable stock items of one product for the staff Add to Cart dialog: stock item id, SKU, attribute values, inherited image and effective price. A regular product returns its single default stock item. Inactive products, archived products and inactive variants are refused here. Read-only — it never reserves or mutates inventory. |
| `products/set-cost` | `costs.edit` | `{"productId":"product_1","stockItemId":"item_1","cost":"620.00","reason":"Supplier invoice update"}` | `{stockItemId}`. Sets the current unit cost of one sellable stock item; `cost:null` clears it and no inventory movement is written. `stockItemId` may be replaced by the legacy `variantId` (its stock item is resolved), and omitting both uses the product's first item — use `stockItemId` for variant products. Reading the cost still needs `costs.view`; `costs.edit` is a separate grant. |
| `catalogue/search-stock-items` | `products.view`, `orders.create`, and `purchases.create` | `{"query":"SHOE","storeId":"store_1"}` | Array of matching items with prices and availability. API wrapper validates the selected store; omitted store uses the current context, and `storeId:"all"` is admin-only. |
| `orders/search-products` | `products.view` and `orders.create` | `{"q":"shoe","categoryId":"cat_1","brandId":"brand_1","availability":"IN_STOCK","storeId":"store_1","page":1}` | `{rows,total,page,pageCount}`. `availability` is `IN_STOCK` or `OUT_OF_STOCK`; selected store is access-checked. |
| `orders/product-detail` | `products.view` and `orders.create` | `{"productId":"product_1"}` | Product picker axes and variants, or `null`. |
| `orders/picker-availability` | `products.view` and `orders.create` | `{"stockItemIds":["item_1","item_2"],"storeId":"store_1"}` | Map of stock-item IDs to available quantity (zero included). At most 200 IDs; selected store is access-checked. |
| `purchases/search-products` | `products.view` and `purchases.create` | `{"q":"shoe","categoryId":"cat_1","brandId":"brand_1","page":1}` | `{rows,total,page,pageCount}`. Default unit costs are omitted without `costs.view`. |
| `purchases/product-variants` | `products.view` and `purchases.create` | `{"productId":"product_1"}` | Product picker variant data or `null`; default costs are omitted without `costs.view`. |

### Inventory, transfers, and purchases

| Action | Permission | Request body example | Successful `data` / relevant rules |
|---|---|---|---|
| `inventory/adjustments/create` | `inventory.adjust` | `{"storeId":"store_1","reasonKind":"STOCK_COUNT","reason":"Count correction","lines":[{"stockItemId":"item_1","sourceBucket":"AVAILABLE","destinationBucket":"DAMAGED","quantity":1}],"post":true,"idempotencyKey":"adj-0001"}` | `{id,code,status}`. Each line moves a quantity between two buckets; `post:false` saves a draft that holds no stock. The source bucket must hold the quantity (no negative override exists — overdrawing is an `INSUFFICIENT_STOCK` error). Store, reason, audit and idempotency rules apply. |
| `inventory/transfers/create` | `transfers.create` | `{"fromStoreId":"store_1","toStoreId":"store_2","lines":[{"stockItemId":"item_1","quantity":2}],"note":"Branch transfer","idempotencyKey":"transfer-0001"}` | `{id,code}`. One direct Available-to-Available movement per line is posted immediately in one transaction, so the stock is at the destination as soon as the call returns. Both stores must be accessible and active, lines unique, and the source Available bucket must hold the quantity. |
| `inventory/transfers/reverse` | `transfers.reverse` | `{"transferId":"transfer_1","reason":"Sent to the wrong branch"}` | `{code}`. Posts compensating movements and marks the transfer `REVERSED`; a posted transfer cannot be reversed twice. |
| `purchases/create` | `purchases.create` | `{"storeId":"store_1","purchaseDate":"2026-12-09","vendorName":"ABC Supply","vendorId":null,"invoiceNo":"INV-1","lines":[{"stockItemId":"item_1","quantity":5,"unitCost":"600.00"}],"idempotencyKey":"purchase-0001"}` | `{id,code}`. Cost input/visibility and store checks remain enforced; zero-quantity lines are discarded by the service. |
| `purchases/update` | `purchases.edit` | `{"purchaseId":"purchase_1","expectedVersion":0,"purchaseDate":"2026-12-09","vendorName":"ABC Supply","invoiceNo":"INV-1"}` | `{id}`. Updates the open purchase header. The store is fixed, and the version check and audit are enforced. |
| `purchases/receive` | `purchases.receive` | `{"purchaseId":"purchase_1","receivedAt":"2026-12-09","lines":[{"purchaseLineId":"line_1","quantity":5,"unitCost":"610.00"}],"idempotencyKey":"receipt-0001"}` | `{receiptId,code}`. Every quantity must be positive and no greater than Pending. The receipt uses the purchase store; receipt rows and `IN_AIR → AVAILABLE` movements commit atomically. `unitCost` is honored only with `costs.view`; otherwise the planned purchase-line cost is used. |
| `purchases/edit-receipt` | `purchases.receive` | `{"purchaseId":"purchase_1","receiptId":"receipt_1","reason":"Corrected the count","lines":[{"purchaseLineId":"line_1","quantity":4}],"idempotencyKey":"receipt-edit-0001"}` | `{changedLines,receivedDelta}`. `lines` is the complete active item set for this receipt; omitted items are soft-deleted. Unit costs on existing items remain historical. A new item cost is honored only with `costs.view`; otherwise the planned line cost is used. Stock changes are appended or reversed in the same transaction; only open purchases can be edited. |
| `purchases/delete-receipt` | `purchases.receive` | `{"purchaseId":"purchase_1","receiptId":"receipt_1","reason":"Duplicate receipt entry","idempotencyKey":"receipt-delete-0001"}` | `{reversed,alreadyDeleted}`. Soft-deletes the receipt and reverses its active quantities atomically; fails if Available cannot cover the reversal. Receipts on Complete or Cancelled purchases cannot be deleted. |
| `purchases/complete` | `purchases.complete` | `{"purchaseId":"purchase_1","reason":"Supplier short-shipped","idempotencyKey":"purchase-complete-0001"}` | `{lost,alreadyComplete}`. Closes the document and moves any never-received units out of In air into `LOST_IN_AIR`. |

### Orders, delivery, and courier

| Action | Permission | Request body example | Successful `data` / relevant rules |
|---|---|---|---|
| `orders/create` | `orders.create` | `{"storeId":"store_1","channel":"IN_STORE","orderDate":"2026-12-09","customerName":"Walk-in","customerPhone":"","lines":[{"stockItemId":"item_1","quantity":1,"unitPrice":"1000.00"}]}` | `{id,code}`. Existing pricing, customer, reservation, stock, and idempotency rules apply. |
| `orders/update` | `orders.edit`; `orders.edit_after_dispatch` additionally required for restricted progressed/booked orders | `{"orderId":"order_1","expectedVersion":1,"customerName":"Amina Rahman","customerPhone":"01712345678","deliveryAddress":"12 Example Road","deliveryDistrict":"Bogura","lines":[{"stockItemId":"item_1","quantity":1,"unitPrice":"1000.00"}]}` | `{id}`. Revalidates lifecycle, pricing, reservations, store, and version. |
| `orders/change-status` | `orders.view` plus the permission for the requested transition; override requires `orders.status.override` | `{"orderId":"order_1","status":"CONFIRMED","reason":null,"override":false}` | `{status}`. Status matrix, stock override (`orders.stock_override`), reasons, and audits are enforced. `PACKAGED` is system-owned and can only be set by Ready Parcel batch confirmation; it cannot be selected through this action. Dispatch from Packaged records courier handoff without a second inventory movement. Direct cancellation of an exchange replacement is refused; use `returns/cancel-exchange-order`. |
| `orders/cancel` | `orders.cancel` | `{"orderId":"order_1","reason":"Customer cancelled"}` | `{id}`. Existing transition and reservation-release rules apply. Exchange replacements must use the linked exchange cancellation workflow. |
| `orders/delete-cancelled` | `orders.delete` | `{"orderId":"order_1","reason":"Duplicate record"}` | `{id}`. Cancelled-only; refuses orders with money, courier consignments, return/exchange history, or immutable inventory movements (`HAS_INVENTORY_HISTORY`). Keep such orders cancelled so ledger references remain intact. |
| `orders/stock-shortages` | `orders.view` | `{"orderId":"order_1"}` | `{shortages:[...]}`. Checks order-store visibility and current availability. |
| `orders/change-line-status` | `orders.view`; each change also needs the granular permission for its target **in the order's own store**: `orders.lines.mark_delivered` for `DELIVERED`, `returns.lines.start_processing` for `RETURN_PROCESSING`, `returns.lines.mark_returned` / `returns.lines.mark_damaged` / `returns.lines.mark_lost` for `RETURNED` / `DAMAGED` / `LOST`. The same rule applies to every line of a bulk submission. | `{"orderId":"order_1","expectedVersion":2,"idempotencyKey":"line-status-0001","reason":"Courier confirmed delivery","changes":[{"orderLineId":"line_1","quantity":1,"status":"DELIVERED"}]}` | `{orderId,orderStatus,lines}` where `lines` lists `{lineId,from,to,quantity}`. Targets are `DELIVERED`, `RETURN_PROCESSING`, `RETURNED`, `DAMAGED` or `LOST` — never `EXCHANGE_PROCESSING` or `EXCHANGED`, which are refused here because exchange processing begins only in the exchange creation workflow and `Exchanged` is recorded only in the exchange receipt workflow; `physicallyReceivedAndInspected:true` is required to record a direct `DISPATCHED → RETURNED` receipt. The header status is re-derived from line outcomes. Booking and dispatch have their own actions. |
| `orders/change-line-allocation` | `orders.view` plus the granular permission for the target status (`orders.lines.mark_delivered`, `returns.lines.start_processing`, `returns.lines.mark_returned`, `returns.lines.mark_damaged` or `returns.lines.mark_lost`), enforced in the order's own store | `{"orderId":"order_1","orderLineId":"line_1","expectedVersion":2,"idempotencyKey":"allocation-0001","quantity":1,"targetStatus":"DELIVERED","storeId":"store_1"}` | Existing allocation-transition result. Checks order/store access, target-specific permission, quantities, and version. Exchange-processing lines cannot be changed here; receive or cancel them through the linked exchange workflow. |
| `orders/resolve-delivery-attention` | `orders.view` and any of `orders.mark_dispatched`, `orders.lines.mark_delivered`, `returns.lines.start_processing`, `returns.lines.mark_returned`, `returns.lines.mark_damaged`, `returns.lines.mark_lost`, held in the order's own store | `{"orderId":"order_1","reason":"Courier discrepancy reviewed"}` | `{orderId}`. Resolves only an accessible order’s current attention flag after delivery quantities and linked return/exchange receipts are reconciled. |
| `orders/record-collected` | `payments.match` and `orders.edit` | `{"orderId":"order_1","collectedAmount":"1000.00","note":"Cash received"}` | `{id}`. Appends a `MANUAL` `OrderCollection` for the additional amount; it is additive only and refuses a target below the amount already recorded. Settlement status is re-derived; a payment-batch snapshot of the order is flagged stale. |
| `orders/override-preview` | `orders.view` and `orders.status.override` | `{"orderId":"order_1","target":"DELIVERED"}` | Existing override preview; the override permission and workflow preview are enforced. |
| `orders/bulk-status-preview` | `orders.view`; override preview additionally needs `orders.status.override` | `{"orderIds":["order_1"],"target":"CONFIRMED","override":false}` | Existing per-order eligibility preview. Maximum 100 IDs. |
| `orders/bulk-change-status` | `orders.view` plus target transition permission; override requires `orders.status.override` | `{"orderIds":["order_1"],"target":"CONFIRMED","reason":null,"override":false}` | Existing bulk transition result. Maximum 100 IDs; cancellation/override reason and stock overrides remain enforced. |
| `orders/bulk-book-courier` | `orders.courier` | `{"orderIds":["order_1"],"provider":"steadfast"}` | `{updated,failed}`. Existing store and courier-booking checks apply. |
| `orders/bulk-book-confirmed` | `orders.courier` | `{"provider":"steadfast","filterQ":"","district":"Bogura","limit":100}` | Existing booking summary. Uses the active store context and existing upper bound (200). |
| `orders/refresh-version` | `orders.view` | `{"orderId":"order_1"}` | `{version}`; the existing action returns `0` if the order ID is missing. |
| `courier/save-account` | `settings.manage` | `{"provider":"steadfast","isActive":true,"isDefault":true,"apiKey":"<key>","secretKey":"<secret>","baseUrl":null,"webhookUrl":null,"webhookSecret":null,"paymentApiPath":null}` | `{id}`. Secrets remain masked in settings reads; provider configuration validation is unchanged. |
| `courier/clear-account` | `settings.manage` | `{"provider":"steadfast"}` | `{id}`. Provider must be `steadfast`, `demo`, or `manual`. |
| `courier/book-consignment` | `orders.courier` | `{"orderId":"order_1","provider":"steadfast","recipientName":"Amina Rahman","recipientPhone":"01712345678","recipientAddress":"12 Example Road, Bogura","codAmount":"1000.00"}` | Existing consignment result. Reuses provider integration, order/store checks, transactions, and activity logging. |
| `courier/record-manual-tracking` | `orders.courier` | `{"orderId":"order_1","trackingCode":"TRACK-123","consignmentId":"C-123","reason":"Booked outside the integration"}` | `{id}`. Manual tracking requires a reason. |
| `courier/cancel-consignment` | `orders.courier` | `{"orderId":"order_1","reason":"Courier booking duplicated"}` | `{id}`. Existing provider and status rules apply. |
| `courier/sync-status` | `orders.courier` | `{"orderId":"order_1"}` | `{status,rawStatus,changed,needsSync,note,lastSyncedAt}`. Uses existing provider adapter. |
| `courier/retry-webhook-event` | `settings.manage` | `{"eventId":"event_1"}` | `{orderId}`. Reprocesses an existing event via existing courier service. |
| `courier/simulate-demo-tick` | `orders.courier` | `{"orderId":"order_1"}` | `{status,applied}`. Demo-provider behavior remains environment-gated. |

### Customers, returns, exchanges, and refunds

| Action | Permission | Request body example | Successful `data` / relevant rules |
|---|---|---|---|
| `customers/create` | `customers.create` | `{"name":"Amina Rahman","primaryPhone":"01712345678","addresses":[{"addressLine":"12 Example Road","district":"Bogura","isDefault":true}]}` | `{id,code}`. Phone matching never auto-merges customers. |
| `customers/update` | `customers.edit` | `{"id":"customer_1","name":"Amina Rahman","primaryPhone":"01712345678","addresses":[]}` | `{id}`. Updates saved addresses using existing validation. |
| `customers/archive` | `customers.archive` | `{"id":"customer_1","reason":"Requested by customer"}` | `{id}`. |
| `customers/restore` | `customers.restore` | `{"id":"customer_1"}` | `{id}`. |
| `customers/delete` | `customers.delete` | `{"id":"customer_1","reason":"Duplicate profile removed"}` | `{id}`. Existing order-history protections apply. |
| `customers/bulk-status` | `customers.edit` | `{"ids":["customer_1"],"status":"INACTIVE","reason":"Review complete"}` | `{updated}`. Maximum 200 IDs; batch changes are transactional. |
| `customers/lookup-by-phone` | Both `customers.view` and `orders.create` | `{"phone":"01712345678"}` | Array of matches; invalid lookup input follows the existing action behavior and returns an empty array. |
| `customers/pending-orders-by-phone` | Both `customers.view` and `orders.create` | `{"phone":"01712345678","excludeOrderId":"order_1"}` | Existing pending-order matches; invalid search input returns an empty array. |
| `customers/search` | Both `customers.view` and `orders.create` | `{"query":"01712345678"}` | Existing customer search results; invalid search input returns an empty array. |
| `customers/get` | `customers.view` | `{"id":"customer_1"}` | Existing customer detail result, including order-history hints. |
| `returns/record-refund` | `refunds.record`; `refunds.override` additionally required if cumulative refunds exceed collected | `{"orderId":"order_1","amount":"500.00","method":"CASH","reasonKind":"RETURNED_ITEM","refundDate":"2026-12-09","note":"Customer refunded at the counter","orderLineId":null,"overrideReason":null,"idempotencyKey":"refund-0001"}` | `{id,code,amount,refundedTotal}`. Refund amount caps, override reason, collected amounts, audit, and idempotency remain enforced. |
| `returns/create-exchange-order` | `exchanges.view` and `exchanges.create` in the original order's store, plus `orders.create` in the replacement store | `{"originalOrderId":"order_1","selections":[{"orderLineId":"line_1","quantity":1}],"storeId":"store_1","channel":"FACEBOOK","customerName":"Amina Rahman","customerPhone":"01712345678","deliveryAddress":"12 Example Road","deliveryDistrict":"Bogura","lines":[{"stockItemId":"item_2","quantity":1,"unitPrice":"1200.00","discountType":null}],"deliveryCharge":"0.00","idempotencyKey":"exchange-0001"}` | `{orderId,code,collectable,originalOrderId,originalOrderCode}`. Replacement order and links are committed together after eligibility is rechecked. |
| `returns/cancel-exchange-link` | `exchanges.view`, `exchanges.cancel` and `orders.cancel`, each in the stores the exchange touches | `{"exchangeLinkId":"exchange_1","reason":"Exchange request withdrawn"}` | `{id,orderId}`. Backward-compatible link selector; because replacement lines are not mapped one-to-one to original links, it cancels the entire linked replacement order, releases its reservations, and reverses every pending original link in one transaction. Refused after receipt or replacement dispatch. A live courier booking is left untouched and flagged for separate cancellation. |
| `returns/receive-return` | One granular permission per requested target in the order's own store: `returns.lines.mark_returned`, `returns.lines.mark_damaged` or `returns.lines.mark_lost` | `{"orderId":"order_1","storeId":"store_1","changes":[{"lineId":"line_1","quantity":1,"targetStatus":"RETURNED"}],"reason":"Customer sent it back","idempotencyKey":"return-receipt-0001"}` | `{orderId,entries}`. Requires one top-level `storeId`; each change has `lineId`, `quantity` and `targetStatus` (`RETURNED`, `DAMAGED` or `LOST`) and cannot specify its own store. Records the physical disposition and matching ledger movement for each order line; quantities are revalidated against the open return and the header status is re-derived. |
| `returns/cancel-exchange-order` | `exchanges.view`, `exchanges.cancel` and `orders.cancel`, each in the replacement and original order's stores | `{"exchangeOrderId":"order_2","reason":"Replacement cancelled"}` | `{originalOrderId}`. Cancels the replacement order and releases reserved stock; each pending original link is restored to Delivered using a ledger-linked movement reversal. Refused after receipt or replacement dispatch. Any live courier booking remains active and is flagged. |
| `returns/receive-exchange-goods` | `exchanges.view` and `exchanges.receive` in the receiving store, the original order's store and the replacement order's store | `{"exchangeLinkId":"exchange_1","storeId":"store_1","note":"Original pair received","idempotencyKey":"exchange-goods-0001"}` | `{orderId,units}`. Accepts one link only at its designated receiving store (`Incoming transit` → `Available`) and finalizes it atomically. The action is available from Return & Delivery. A second receipt raises `EXCHANGE_SETTLED`. |

### Payments and reports

| Action | Permission | Request body example | Successful `data` / relevant rules |
|---|---|---|---|
| `payments/record-courier-payment` | `payments.create` | `{"provider":"steadfast","paymentId":"PMT-123","paidAt":"2026-12-09","amount":"5000.00","deliveryCharge":"100.00","idempotencyKey":"payment-0001"}` | `{id}`. Existing payment fields, idempotency, and audit apply. |
| `payments/unallocate` | `payments.match` | `{"paymentId":"payment_1","associationId":"association_1","reason":"Courier corrected the statement","confirmed":true}` | `{paymentId,orderId}`. Legacy inclusion toggle: excludes the association from payout totals without deactivating it. Prefer `payments/remove-order`. |
| `payments/remove-order` | `payments.match` | `{"paymentId":"payment_1","associationId":"association_1","reason":"Wrong consignment matched","confirmed":true}` | `{paymentId,orderId,removedAmounts}`. Deactivates the association (kept as history, automatic rematch suppressed), withdraws only this provider payment's courier records, recomputes summaries and totals, and leaves the order, its other collections and its payment-batch membership untouched. |
| `payments/add-delivery-charge` | `payments.match` | `{"paymentId":"payment_1","associationId":"association_1","amount":"550.00","note":"Statement omitted it","confirmed":true}` | `{paymentId,orderId,chargeId,money}`. Records a provisional `COURIER_DELIVERY` charge when the courier reported none, derives the COD charge/net received, and marks the order's payment-batch snapshot stale. A later courier sync overrides the value on the same row. |
| `payments/import-provider-payment` | `payments.create` | `{"provider":"steadfast","paymentId":"PMT-123"}` | `{id,verified,message}`. Fetches exactly the submitted payment ID (never the provider payment list), imports the complete snapshot atomically, and matches only by exact provider plus consignment ID. Payment-level figures keep their reported source (`PAYMENT_API`, the documented `CONSIGNMENT_ROWS` fallback, `CARRIED_FORWARD` or `NOT_REPORTED`); no matched-order sum is substituted. |
| `payments/resync-provider-payment` | `payments.sync` | `{"paymentId":"payment_1"}` | `{id,verified,message}`. Re-fetches that one payment. An incomplete response is rejected (`PAYMENT_SNAPSHOT_INCOMPLETE`) and leaves the saved snapshot untouched. |
| `payments/verify-provider-payment` | `payments.create` | `{"paymentId":"payment_1"}` | `{verified,message}`. |
| `reports/queue-export` | `reports.export`; export execution also needs `reports.view`, profit reports need `reports.profit`, and `purchase-costs` needs `costs.view` | `{"slug":"sales-by-date","format":"csv","from":"2026-12-01","to":"2026-12-09","query":"storeIds=store_1"}` | `{token,queued}`. The v1 wrapper restricts requested store IDs to accessible active stores; omitted scope defaults to the current store for non-admins, while `storeIds=all` is administrator-only. Existing export queue, user ownership, report permissions, and notification behavior apply. |
| `reports/process-export-queue` | `reports.export` | `{}` | `{processed}`. Runs the existing bounded queue drain; queued reports are still executed using each requester’s current permissions. |

### Suppliers, settings, administration, notifications

| Action | Permission | Request body example | Successful `data` / relevant rules |
|---|---|---|---|
| `suppliers/create` | `suppliers.manage` | `{"name":"ABC Supply","contactPerson":"Sam","phone":"01712345678","isActive":true}` | `{id,code}`. |
| `suppliers/update` | `suppliers.manage` | `{"id":"supplier_1","name":"ABC Supply","isActive":true}` | `{id}`. Existing purchase snapshots are not rewritten. |
| `suppliers/toggle-active` | `suppliers.manage` | `{"id":"supplier_1","isActive":false}` | `{id}`. |
| `suppliers/delete` | `suppliers.manage` | `{"id":"supplier_1"}` | `{id}`. A supplier with purchase history cannot be deleted and must be archived. |
| `settings/save-general` | `settings.manage` | `{"businessName":"ROMS","address":"Bogura","phone":"01712345678","email":"","logoUrl":"","dateFormat":"DD MMM YYYY","timeFormat":"12h","numberFormat":"en-IN","lowStockThreshold":5,"orderAttentionHours":24,"defaultDeliveryCharge":"80.00"}` | `{saved:true}`. Existing settings validation and defaults apply. |
| `settings/create-category` | `catalog_settings.manage` | `{"name":"Footwear","parentId":null,"isActive":true}` | Existing category result. |
| `settings/toggle-category` | `catalog_settings.manage` | `{"id":"category_1","isActive":false}` | `{id}`. |
| `settings/create-brand` | `catalog_settings.manage` | `{"name":"Example Brand"}` | Existing brand result. |
| `settings/toggle-brand` | `catalog_settings.manage` | `{"id":"brand_1","isActive":false}` | `{id}`. |
| `settings/create-attribute` | `catalog_settings.manage` | `{"name":"Size","values":["40","41"]}` | Existing attribute result. |
| `settings/add-attribute-value` | `catalog_settings.manage` | `{"attributeId":"attribute_1","value":"42"}` | Existing attribute-value result. |
| `settings/toggle-attribute` | `catalog_settings.manage` | `{"id":"attribute_1","isActive":false}` | `{id}`. |
| `settings/toggle-attribute-value` | `catalog_settings.manage` | `{"id":"value_1","isActive":false}` | `{id}`. |
| `admin/create-user` | `users.manage` | `{"name":"Amina Staff","email":"amina@example.test","username":"amina.staff","roleId":"role_1","storeIds":["store_1"],"primaryStoreId":"store_1","password":"Welcome123","mustChangePassword":true}` | Existing user creation result. Validates role/stores, password rules, audit, and last-admin protections. |
| `admin/update-user` | `users.manage` | `{"userId":"user_1","name":"Amina Staff","phone":null,"roleId":"role_1","storeIds":["store_1"],"isActive":true}` | `{id}`. Existing self-lockout/last-administrator rules apply. |
| `admin/reset-user-password` | `users.manage` | `{"userId":"user_1","password":"Welcome456","mustChangePassword":true}` | `{id}`. Hashes password and revokes sessions using existing service. |
| `admin/create-role` | `roles.manage` | `{"name":"Cashier","description":"Counter team","permissions":["orders.view","orders.create"]}` | Existing role result. Permission keys are normalized by the existing role service. |
| `admin/update-role` | `roles.manage` | `{"roleId":"role_1","expectedVersion":1,"name":"Cashier","description":"Counter team","permissions":["orders.view"]}` | `{id}`. Administrator-role/version constraints remain enforced. |
| `admin/save-employee` | `employees.manage` | `{"name":"Amina Rahman","phone":"01712345678","designation":"Sales","isActive":true}` | Existing employee result. |
| `admin/toggle-employee` | `employees.manage` | `{"id":"employee_1","isActive":false}` | `{id}`. |
| `notifications/mark-read` | Authenticated; notification visibility is user/store/permission-scoped | `{"id":"notification_1"}` | `null`; out-of-scope IDs are a no-op, matching the existing action. |
| `notifications/mark-all-read` | Authenticated; only visible notifications are changed | `{}` | `{count}`. |

## Existing non-versioned API routes (unchanged)

These routes predate `/api/v1`, retain their existing response formats, and remain available for existing consumers. They do not use the v1 `{ok,data}` envelope unless their individual handler already does.

| Route | Authentication / permission | Purpose and request/response |
|---|---|---|
| `GET, POST /api/auth/*` | Better Auth session/sign-in handlers | Existing auth catch-all. Use `POST /api/auth/sign-in/email` with an email/password, `GET /api/auth/get-session` to inspect the session, and `POST /api/auth/sign-out` to revoke it. Responses use Better Auth’s format; successful sign-in returns a `set-auth-token` header for bearer clients. |
| `GET /api/courier/status?trackingCode=...` | Public | Returns limited parcel status (`trackingCode`, `orderCode`, `provider`, `status`, `courierStatus`, `bookedAt`) or 400/404. |
| `POST /api/courier/webhook/{provider}` | Public endpoint; provider-specific webhook signature is validated against the exact raw body | Receives JSON courier events; raw body is capped at 256 KiB. Returns `{accepted,duplicate,reason}` with the provider-processing status. |
| `GET /api/reports/export?report=sales-by-date&format=csv&from=2026-12-01&to=2026-12-09` | Cookie/Bearer session via shared guard; requires `reports.view` and `reports.export`; `reports.profit` for profit reports | Streams CSV/XLSX/PDF, or returns 202 JSON with a queued export token for large reports. Honors current store scope and existing report filters. |
| `GET /api/reports/download?token=...` | Requires `reports.view`; export owner or administrator | Streams a ready export as a download. The export token belongs to its requester except for administrator access. |
| `POST /api/uploads` | Cookie/Bearer session; requires both `products.create` and `products.edit` | Multipart form field `file`; enforces the configured upload size (default 5 MiB) and image signature. Returns `{url,bytes}`. |
| `GET /api/uploads/{path}` | Any authenticated user | Serves locally stored uploaded images with private immutable caching; invalid/missing paths return 404. |

## Scope notes

- Exposed business modules include catalogue/products, inventory adjustments and movements, inter-store transfers, purchases/receipts, orders and delivery/courier lifecycle, customers and suppliers, returns/inspection, exchanges, refunds, courier payments and reconciliation, reports/exports, settings, staff/roles/employees, and notifications.
- Financial and cost visibility continues to use existing `costs.view`, `reports.profit`, refund/payment permissions, and feature-level checks. Purchase/product costs are explicitly redacted in the API read models where the existing UI does so.
- No separate accounting API is listed because the repository has no independent accounting feature/read model; current accounting-related workflows are the existing payment reconciliation and financial report routes above.
- There is no extra `/api/v1` route for arbitrary database access, theme changes, or file deletion. Existing auth, upload, report-export/download, courier callback, and public tracking routes are intentionally preserved rather than duplicated under v1.
