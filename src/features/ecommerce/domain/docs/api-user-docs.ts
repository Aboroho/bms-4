/**
 * Content for the Ecommerce API **user** documentation.
 *
 * Audience: an external storefront or integration developer who wants to
 * consume the API. Everything here describes how to *use* the API — never how
 * BMS implements it. No internal file paths, table names, service names or
 * stack details appear anywhere in this module.
 *
 * The per-endpoint reference is not written here: it is generated from the
 * canonical route contract, so the documentation can never drift from what the
 * dispatcher actually serves.
 */

export type DocSection = { id: string; title: string; summary: string };

export const ECOMMERCE_USER_DOC_SECTIONS: DocSection[] = [
  { id: 'getting-started', title: 'Getting started', summary: 'Base URL, version, credentials, headers and your first request.' },
  { id: 'authentication', title: 'Authentication and authorization', summary: 'API keys, customer sessions, scopes and site isolation.' },
  { id: 'behavior', title: 'Common API behaviour', summary: 'Envelopes, status codes, pagination, idempotency, rate limits, formats.' },
  { id: 'endpoints', title: 'Endpoint reference', summary: 'Every supported endpoint, with parameters, schemas and examples.' },
  { id: 'guides', title: 'Integration guides', summary: 'End-to-end examples for the common storefront flows.' },
  { id: 'errors', title: 'Error reference', summary: 'Every externally observable error code and how to recover.' },
];

/** Getting started. */
export const GETTING_STARTED = {
  baseUrl: '/api/ecommerce/v1',
  version: 'v1',
  versionNote: 'The version is part of the path. Breaking changes ship under a new version prefix; within v1, new optional fields may be added to responses at any time, so parse defensively and ignore unknown fields.',
  intro: 'The Ecommerce API is a site-scoped HTTP JSON API. One credential belongs to exactly one storefront site, and every request you make is answered from that site’s data only.',
  headers: [
    { name: 'Authorization', required: 'Required for almost all endpoints', value: 'Bearer ec_live_…', note: 'Your site API key. The site is resolved from the key — never from the request body or query.' },
    { name: 'Content-Type', required: 'Required when sending a body', value: 'application/json', note: 'Any other content type is rejected with 415 UNSUPPORTED_MEDIA_TYPE.' },
    { name: 'Accept', required: 'Optional', value: 'application/json', note: 'All responses are JSON except the Meta feed, which is CSV.' },
    { name: 'X-Ecommerce-Customer-Token', required: 'Customer endpoints only', value: 'the token from login/register', note: 'Identifies the signed-in shopper. Required whenever an endpoint reads or changes customer-owned data.' },
    { name: 'X-Ecommerce-Cart-Token', required: 'Cart endpoints only', value: 'the token from POST /carts', note: 'Proves you own the cart you are reading or changing.' },
    { name: 'Idempotency-Key', required: 'Order creation and gateway checkout', value: 'your own unique key, 8–120 characters', note: 'Makes a retried request safe. Replaying the same key with the same body returns the original result.' },
    { name: 'X-Ecommerce-Public-Tracking-Key', required: 'Browser tracking events only', value: 'ec_track_…', note: 'The publishable browser key. Origin-checked and restricted to non-purchase browser events.' },
    { name: 'X-Ecommerce-Feed-Token', required: 'Meta feed only (alternative to ?token=)', value: 'ec_feed_…', note: 'Dedicated feed credential; an API key will not work for the feed.' },
    { name: 'X-Ecommerce-Wishlist-Token', required: 'Guest wishlist only', value: 'the token from POST /wishlist/items', note: 'Identifies a guest’s wishlist when they are not signed in.' },
  ],
  firstRequest: `curl -s \\
  -H 'Authorization: Bearer ec_live_REPLACE_WITH_YOUR_API_KEY' \\
  'https://your-bms-host.example/api/ecommerce/v1/health'`,
  firstResponse: `{
  "ok": true,
  "data": {
    "status": "ok",
    "site": "main-online-store",
    "checkedAt": "2026-01-05T09:00:00.000Z"
  }
}`,
  baseUrlNote: 'Replace `https://your-bms-host.example` with the host your BMS installation is served from. The same value is shown in your site’s dashboard under Integrations → API documentation, with the host already filled in.',
};

/** Authentication and authorization. */
export const AUTHENTICATION = {
  methods: [
    {
      id: 'api-key',
      title: 'Site API key',
      summary: 'The main credential. Belongs to exactly one site.',
      how: 'Send it as `Authorization: Bearer ec_live_…` on every request except the public OpenAPI document, the Meta feed and provider callbacks.',
      details: [
        'A live key starts with `ec_live_`. A test key starts with `ec_test_` and is used by the staff playground.',
        'The key is shown once when it is created and cannot be retrieved afterwards — store it in your server’s secret store, never in browser code.',
        'The site is resolved from the key. There is no way to address another site by changing a path, query parameter or body field.',
        'A revoked or expired key immediately answers 401 UNAUTHENTICATED. So does a key whose site has been deactivated.',
      ],
    },
    {
      id: 'customer',
      title: 'Customer session token',
      summary: 'Identifies a shopper, on top of the site API key.',
      how: 'Issued by `POST /customers/register` and `POST /customers/login`. Send it as `X-Ecommerce-Customer-Token`.',
      details: [
        'A session token is valid for 30 days and is scoped to the site that issued it.',
        'Send both the API key and the customer token on customer endpoints; the API key alone is not enough.',
        'Customer-owned resources are always resolved from the session. Supplying another customer’s order id or address id returns 404 — it is never honoured.',
        '`POST /customers/logout` revokes the current session. Changing the password revokes every other session.',
        'Password reset (`POST /customers/password-reset/confirm`) revokes all sessions for that account.',
      ],
    },
    {
      id: 'cart',
      title: 'Cart token',
      summary: 'Proves ownership of one cart.',
      how: 'Returned once by `POST /carts`. Send it as `X-Ecommerce-Cart-Token` for every read or write of that cart.',
      details: [
        'The token is unguessable and shown only once; keep it with the cart id in your storefront state.',
        'A cart created while signed in is bound to that account and additionally requires that customer’s session token.',
        'Merging a guest cart into an account cart consumes the guest cart.',
      ],
    },
    {
      id: 'browser-tracking',
      title: 'Publishable browser tracking key',
      summary: 'A non-secret key for browser-side analytics only.',
      how: 'Send it as `X-Ecommerce-Public-Tracking-Key` from your storefront’s browser code.',
      details: [
        'This key is meant to be visible in browser code, so it is deliberately limited.',
        'Requests using it must carry an `Origin` header matching the storefront URL configured for the site.',
        'It can only send non-purchase browser events. A `Purchase` event, or any event carrying order or customer identifiers, is rejected.',
        'Use a full API key from your server for Purchase events so they cannot be forged.',
      ],
    },
    {
      id: 'feed',
      title: 'Meta feed token',
      summary: 'A separate credential for the product feed URL.',
      how: 'Append `?token=ec_feed_…` to the feed URL, or send `X-Ecommerce-Feed-Token`.',
      details: [
        'The feed URL is normally pasted into Meta Commerce Manager, which cannot send custom headers — hence the query form.',
        'Anyone holding the feed URL can download your published catalogue. Treat it like a password and rotate it if it leaks.',
      ],
    },
    {
      id: 'provider',
      title: 'Payment provider callbacks',
      summary: 'Called by bKash / SSLCommerz, never by you.',
      how: 'You never call these. The gateway redirects the shopper and notifies the server directly.',
      details: [
        'They are guarded by a per-payment state value and by verifying the payment with the provider directly.',
        'You can poll payment status safely from your storefront with `POST /payments/bkash/status` or `POST /payments/sslcommerz/status`, which use the one-time payment token returned at checkout.',
        'Never treat a browser redirect back to your return URL as proof of payment — always poll the status endpoint server-side before fulfilling.',
      ],
    },
  ],
  scopes: [
    { name: 'read', meaning: 'Read public storefront data: catalogue, categories, brands, availability, content, banners, delivery and payment methods, quotes, reviews, and the credential’s own configuration.', assignTo: 'Any storefront. A read-only catalogue feed or a static-site build needs only this.' },
    { name: 'write', meaning: 'Change state: create and modify carts, place orders, start payment checkouts, submit reviews, write wishlists, update customer profile and addresses, and send analytics events.', assignTo: 'Your storefront backend — the only place that should be able to create orders.' },
    { name: 'customer', meaning: 'Operate on customer accounts: register, sign in, sign out, read and update the profile and addresses, change the password, request and confirm a password reset, and access the customer’s own orders.', assignTo: 'Your storefront backend, whenever you offer customer accounts.' },
  ],
  scopeNote: 'Every endpoint in the reference below lists the scopes it needs. If your key is missing one, the request is refused with 403 FORBIDDEN and the message names the missing scope. Grant the narrowest set that works: a browser-facing build step should normally be `read` only.',
  publicEndpoints: 'Nothing except the OpenAPI document is fully unauthenticated. `GET /openapi.json` returns only the contract and no site data. Everything else needs a credential of some kind — but note that the *data* returned by read endpoints is intentionally public: published products, categories, brands, approved reviews, published pages, active banners, delivery charges and enabled payment methods are what a storefront is supposed to display.',
};

/** Common API behaviour. */
export const API_BEHAVIOR = {
  successEnvelope: `{
  "ok": true,
  "data": { … }
}`,
  errorEnvelope: `{
  "ok": false,
  "error": {
    "code": "VALIDATION",
    "message": "Please check the request parameters.",
    "fieldErrors": { "deliveryDistrict": ["Required"] }
  }
}`,
  envelopeNote: 'Every JSON response uses one of these two envelopes. Branch on `ok`, then on the HTTP status and `error.code`. Error messages are safe to show to a developer; they never contain stack traces or internal identifiers.',
  statusCodes: [
    { status: 200, meaning: 'Success.' },
    { status: 201, meaning: 'A resource was created.' },
    { status: 202, meaning: 'Accepted for processing, or a request whose answer is deliberately identical regardless of what exists (password reset, tracking events).' },
    { status: 303, meaning: 'A payment provider callback is redirecting the shopper back to your return URL.' },
    { status: 304, meaning: 'Your `If-None-Match` matched the current `ETag`; your cached copy is still valid.' },
    { status: 400, meaning: 'The request was malformed: invalid JSON, or a required header such as `Idempotency-Key` was missing.' },
    { status: 401, meaning: 'No valid credential. Missing, malformed, revoked, expired, or the site is inactive.' },
    { status: 403, meaning: 'The credential is valid but lacks a required scope, or the action is refused for this credential type.' },
    { status: 404, meaning: 'The resource does not exist, is not visible to this site, or is not owned by the caller. These three cases are deliberately indistinguishable.' },
    { status: 409, meaning: 'A conflict: an idempotency key reused with a different body, a duplicate registration, a duplicate review, or a payment already in progress.' },
    { status: 410, meaning: 'A guest wishlist token has expired.' },
    { status: 413, meaning: 'The JSON body exceeded 1 MiB.' },
    { status: 415, meaning: 'The body was not sent as `application/json`.' },
    { status: 422, meaning: 'Validation failed. `error.fieldErrors` names the offending fields.' },
    { status: 429, meaning: 'Rate limited. Wait for the window to reset and retry.' },
    { status: 500, meaning: 'An unexpected server error. Safe to retry with backoff; the body never contains internal detail.' },
    { status: 502, meaning: 'A payment provider returned something that could not be verified. Check the payment status before retrying.' },
  ],
  pagination: 'List endpoints take `page` (1-based) and `pageSize` and return a `pagination` object with `page`, `pageSize`, `total` and `totalPages`. Defaults are page 1 and 20 items; the maximum `pageSize` is 100 for products and orders and 50 for reviews. Requesting a page beyond the last returns an empty list, not an error.',
  filtering: 'Catalogue filtering is by `category` slug, `brand` slug, `featured`, `inStock`, `minPrice`, `maxPrice` and free-text `q`. Unknown query parameters are ignored; a value that is present but invalid returns 422.',
  sorting: '`GET /catalog/products` accepts `sort` with `title`, `newest`, `price_asc` or `price_desc`. Any other value returns 422. Reviews are always newest first; banners by placement then sort order.',
  caching: 'Read endpoints for catalogue, categories, brands, pages, banners and site configuration return an `ETag`. Send it back as `If-None-Match` and you will receive `304 Not Modified` when nothing has changed — this is the cheapest way to keep a storefront fast. Free-text searches are never cached, because a shopper may type personal data into the search box.',
  idempotency: 'Order creation (`POST /orders`, `POST /checkout`) and both gateway checkouts require an `Idempotency-Key` header of 8–120 characters, scoped to your site. The first request stores the key together with a fingerprint of the request body. Replaying the same key with the same body returns the original result — so a network timeout can be retried safely. Reusing a key with a *different* body returns 409 CONFLICT. Generate a fresh key per checkout attempt, keep it until you have a response, and never reuse it across different carts.',
  rateLimits: [
    { operation: 'Customer sign-in', limit: '10 requests / 5 minutes', key: 'per site and per login identifier' },
    { operation: 'Customer registration', limit: '10 requests / hour', key: 'per site and per email' },
    { operation: 'Password reset request', limit: '5 requests / 15 minutes', key: 'per site and per email' },
    { operation: 'Password reset confirm', limit: '10 requests / 15 minutes', key: 'per site' },
    { operation: 'Review submission', limit: '5 requests / hour', key: 'per site and per account or display name' },
    { operation: 'Wishlist writes', limit: '60 requests / 5 minutes', key: 'per site and per account or guest token' },
    { operation: 'Checkout and gateway checkout', limit: '20 requests / 5 minutes', key: 'per site' },
    { operation: 'Guest order tracking', limit: '30 requests / 5 minutes', key: 'per site and per code/phone pair' },
  ],
  rateLimitNote: 'Limits are per site. When you exceed one you receive 429 RATE_LIMITED. Back off until the window resets; the response does not tell you the remaining budget.',
  formats: [
    { item: 'Dates and times', rule: 'ISO 8601 in UTC with milliseconds, e.g. `2026-01-05T09:00:00.000Z`. Always UTC; convert to the shopper’s timezone for display.' },
    { item: 'Currency', rule: 'Only BDT is supported. Every response that includes an amount also includes a `currency` field of `"BDT"`.' },
    { item: 'Amounts', rule: 'Decimal **strings** with two decimal places, e.g. `"1450.00"`. Never parse them as binary floating point — use a decimal library or integer poisha. Requests accept an amount as a string or a number; responses always return a string.' },
    { item: 'Quantities', rule: 'Integers. Cart line quantities are 1–999; a cart holds at most 50 distinct lines and an order at most 50 lines.' },
    { item: 'Phone numbers', rule: 'Bangladesh mobile numbers. Spaces, brackets and hyphens are normalised server-side, so `01712-345678` and `01712345678` are the same number.' },
    { item: 'Districts', rule: 'English Bangladesh district names as returned by `GET /locations`. The name is matched case-insensitively and canonicalised server-side, but an unrecognised district is rejected.' },
    { item: 'HTML', rule: 'Rich text (`descriptionHtml`, CMS page `content`) is sanitized server-side against an allowlist. Render it as HTML; never re-sanitize or concatenate it with user input.' },
    { item: 'Product images', rule: 'Image fields (`imageUrl`, gallery `url`, variant `imageUrl`, social `image`) are full URLs. Images from the BMS media library are served from the public media domain as `https://<public-host>/media/public/<assetId>` — stable across renames/moves and cacheable; do not rewrite or proxy them. An unpublished (private) library image arrives as `null` (or is omitted from the gallery); external https image URLs pass through unchanged. Never attempt to build library URLs yourself.' },
    { item: 'Identifiers', rule: 'Opaque strings. Never parse them, never construct them, and never assume a format.' },
  ],
  validationErrors: 'A 422 response carries `error.fieldErrors`, an object keyed by the failing field path with an array of human-readable messages per field. Nested fields use dotted paths. Show these next to the matching form fields — they are written to be shown to a shopper. `error.code` is always `VALIDATION`.',
  retryGuidance: [
    { situation: '429 RATE_LIMITED', action: 'Wait for the window to reset (seconds to minutes depending on the limit) and retry. Do not tight-loop.' },
    { situation: '500 INTERNAL', action: 'Retry with exponential backoff. For order creation, retry with the **same** `Idempotency-Key` so you cannot create a duplicate.' },
    { situation: '502 INTEGRATION on a gateway call', action: 'Do not blindly retry the checkout. Poll the payment status endpoint first to learn whether the attempt was created.' },
    { situation: '409 CONFLICT on order creation', action: 'You reused an `Idempotency-Key` with a different body. Generate a new key for a genuinely new attempt, or resend the original body to retrieve the original order.' },
    { situation: '401 UNAUTHENTICATED', action: 'Do not retry. Your credential is revoked, expired or wrong; fix the configuration.' },
    { situation: '422 VALIDATION', action: 'Do not retry unchanged. Correct the request using `error.fieldErrors`.' },
  ],
  webhooks: 'This API does not send webhooks to your storefront. Order status changes are pushed by BMS to an optional server-side webhook URL that your administrator configures for the site — that is an outgoing notification from BMS, not part of this API, and it is documented in the manager guide. For payment, the gateway calls BMS directly and you poll `POST /payments/{gateway}/status`. Your own integration should poll order tracking (`GET /orders/{orderId}/tracking`) at a sensible interval rather than expecting a push.',
};

/** Externally observable error codes. */
export const ERROR_REFERENCE: Array<{ code: string; status: number; cause: string; retry: string; resolution: string }> = [
  { code: 'UNAUTHENTICATED', status: 401, cause: 'No credential, a malformed credential, a revoked or expired API key, an invalid or expired customer session token, or a site that has been deactivated.', retry: 'No', resolution: 'Check the `Authorization` header is present and correct. For customer endpoints, sign in again to get a fresh session token. If the key was revoked, issue a new one from the site dashboard.' },
  { code: 'INVALID_CREDENTIALS', status: 401, cause: 'Customer sign-in failed, or the current password supplied to a password change was wrong.', retry: 'No', resolution: 'Ask the shopper to check their details. The answer is identical for a wrong password and an unknown account, by design.' },
  { code: 'CART_TOKEN_REQUIRED', status: 401, cause: 'A cart endpoint was called without a usable `X-Ecommerce-Cart-Token` header.', retry: 'No', resolution: 'Send the token returned when the cart was created. If you have lost it, create a new cart.' },
  { code: 'FORBIDDEN', status: 403, cause: 'The credential is valid but lacks a required scope, or the operation is not permitted for this credential type (for example a temporary test credential sending tracking events).', retry: 'No', resolution: 'Grant the named scope to the API key, or use a live credential for the operation. The message names the missing scope.' },
  { code: 'ORDER_NOT_FOUND', status: 404, cause: 'Guest tracking found no order on this site matching that order code and phone number.', retry: 'No', resolution: 'Check both values. The answer is identical whether the code or the phone was wrong, so the endpoint cannot be used to discover orders.' },
  { code: 'NOT_FOUND', status: 404, cause: 'The resource does not exist, is not published on this site, belongs to another site, or belongs to another customer.', retry: 'No', resolution: 'Verify the identifier and that it was obtained from this same site. Cross-site and cross-customer identifiers are never honoured.' },
  { code: 'CONFLICT', status: 409, cause: 'An idempotency key was reused with a different request body, an account with that email or phone already exists on this site, a review already exists for this product, or a payment attempt is already in progress for the order.', retry: 'Only after changing the request', resolution: 'For idempotency, use a new key for a new attempt or resend the original body. For a duplicate account, offer sign-in or password reset. For an existing review, tell the shopper they have already reviewed this product.' },
  { code: 'ALREADY_REVIEWED', status: 409, cause: 'The signed-in customer already submitted a review for this product on this site.', retry: 'No', resolution: 'Tell the shopper their review is already recorded.' },
  { code: 'IDEMPOTENCY_KEY_REQUIRED', status: 400, cause: 'Order creation or a gateway checkout was called without a usable `Idempotency-Key` header.', retry: 'Yes, with the header', resolution: 'Add an `Idempotency-Key` of 8–120 characters that is unique to this checkout attempt.' },
  { code: 'INVALID_JSON', status: 400, cause: 'The request body was not valid JSON.', retry: 'No', resolution: 'Serialize the body correctly and send `Content-Type: application/json`.' },
  { code: 'PAYLOAD_TOO_LARGE', status: 413, cause: 'The JSON request body exceeded 1 MiB.', retry: 'No', resolution: 'Split the request. Batch endpoints accept at most 100 items per call.' },
  { code: 'UNSUPPORTED_MEDIA_TYPE', status: 415, cause: 'A request body was sent without `Content-Type: application/json`.', retry: 'Yes, with the header', resolution: 'Set `Content-Type: application/json`.' },
  { code: 'VALIDATION', status: 422, cause: 'A path, query or body value failed validation, or a business rule refused the operation: insufficient stock, guest checkout disabled, the payment method disabled, an unrecognised district, a coupon that does not apply, an invalid return URL origin, or a browser tracking event that claimed a purchase.', retry: 'Only after changing the request', resolution: 'Read `error.fieldErrors` and correct the named fields. Where the message names a disabled feature, that is a site setting your administrator controls.' },
  { code: 'WISHLIST_EXPIRED', status: 410, cause: 'The guest wishlist token is past its lifetime.', retry: 'No', resolution: 'Create a new guest wishlist, or ask the shopper to sign in so the wishlist is stored on their account.' },
  { code: 'RATE_LIMITED', status: 429, cause: 'Too many requests for this operation from this site within the current window.', retry: 'Yes, after the window resets', resolution: 'Back off. Debounce wishlist and tracking writes, and do not poll tracking in a tight loop.' },
  { code: 'INTEGRATION', status: 502, cause: 'A payment provider could not be reached, or returned a response that could not be verified against the stored payment.', retry: 'Only after checking status', resolution: 'Poll `POST /payments/{gateway}/status` first. If the payment was never created, start a new checkout.' },
  { code: 'INTERNAL', status: 500, cause: 'An unexpected server error.', retry: 'Yes, with backoff', resolution: 'Retry. If it persists, report the time, the endpoint and the `Idempotency-Key` you used to your site administrator.' },
];
