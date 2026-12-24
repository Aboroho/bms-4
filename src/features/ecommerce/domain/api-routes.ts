/**
 * The canonical Ecommerce public API route contract.
 *
 * This module is the single source of truth for the public API surface. Every
 * supported operation is declared exactly once here, and the dispatcher, the
 * OpenAPI document, the API user documentation, the manager documentation and
 * the playground operation catalog are all derived from it. There is no second,
 * hand-maintained endpoint list anywhere in the Ecommerce module.
 *
 * Each declaration carries the facts the rest of the system needs:
 *
 *   • `match`     — the exact path shape the dispatcher resolves, so the
 *                   contract can never document a route the handler does not
 *                   implement (and vice versa).
 *   • `auth`      — the security model, which is also what the OpenAPI
 *                   `security` field and the playground's authentication panel
 *                   render.
 *   • `scopes`    — the API-key scope the dispatcher enforces.
 *   • `docs`      — the consumer-facing description used by the API reference.
 *   • `body`      — the request-body builder, which produces BOTH the OpenAPI
 *                   request schema and the playground's editable template from
 *                   one definition.
 *
 * Operations that are intentionally NOT part of the public storefront contract
 * (provider callbacks, the public OpenAPI document itself) declare
 * `visibility: 'internal'` or `'provider'` and are excluded from the playground
 * catalog and the consumer reference accordingly.
 */

export type EcommerceHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * How a caller proves who it is.
 *
 *  • `apiKey`         — a site-bound `ec_live_…`/`ec_test_…` Bearer key.
 *  • `apiKeyCustomer` — an API key PLUS a customer session token; the resource
 *                       is always resolved from the session, never from input.
 *  • `publicTracking` — a publishable `ec_track_…` browser key, origin-checked
 *                       and restricted to non-Purchase browser events.
 *  • `feedToken`      — a dedicated `ec_feed_…` Meta feed token.
 *  • `provider`       — a payment provider callback guarded by provider-specific
 *                       state/signature plus server-side verification.
 *  • `none`           — deliberately unauthenticated public data.
 */
export type EcommerceAuthKind = 'apiKey' | 'apiKeyCustomer' | 'publicTracking' | 'feedToken' | 'provider' | 'none';

export type EcommerceScope = 'read' | 'write' | 'customer';

/** How the site is resolved for a request. */
export type EcommerceSiteResolution =
  | 'credential' // from the API key's own site
  | 'feedToken' // from the feed token's own site
  | 'publicTrackingKey' // from the browser tracking key's own site
  | 'paymentState' // from the stored payment matched by the callback state hash
  | 'none'; // no site is resolved (public OpenAPI document)

export type EcommerceOperationVisibility =
  /** Documented in the consumer reference and selectable in the playground. */
  | 'public'
  /** Implemented and documented, but driven by a payment provider, not a storefront. */
  | 'provider'
  /** Implemented but deliberately outside the public storefront contract. */
  | 'internal';

export type EcommercePathSegment = { literal: string } | { parameter: string; example: string; pattern?: string };

export type EcommerceOperationMatch = {
  /** Path segments after `/api/ecommerce/v1`, e.g. `['catalog','products',{productId}]`. */
  segments: EcommercePathSegment[];
  /**
   * Additional concrete path shapes accepted for this operation. Used for the
   * documented compatibility aliases (`/config` for `/site`, `/checkout/quote`
   * for `/cart/quote`) so the dispatcher and the contract agree on every path
   * that actually resolves.
   */
  aliases?: EcommercePathSegment[][];
};

export type EcommerceRequestField = {
  name: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  required: boolean;
  description: string;
  example: unknown;
  constraints?: Record<string, unknown>;
};

export type EcommerceOperation = {
  /** Stable id used by the playground and tests: `${method} ${pathTemplate}`. */
  id: string;
  method: EcommerceHttpMethod;
  /** Public path template, e.g. `/catalog/products/{productId}`. */
  path: string;
  /** The concrete paths the dispatcher resolves for this operation. */
  match: EcommerceOperationMatch;
  /** OpenAPI tag / documentation group. */
  group: string;
  summary: string;
  /** Longer consumer-facing description. */
  description: string;
  auth: EcommerceAuthKind;
  siteResolution: EcommerceSiteResolution;
  /** API-key scopes enforced by the dispatcher. Empty when none apply. */
  scopes: EcommerceScope[];
  /** True when the customer must own the resource being read or changed. */
  customerOwnsResource: boolean;
  /** False for read-only operations; true when state changes. */
  stateChanging: boolean;
  visibility: EcommerceOperationVisibility;
  /** Query parameters this operation accepts. Anything else is rejected. */
  query?: Array<{ name: string; required: boolean; description: string; schema: Record<string, unknown>; example?: string }>;
  /** Request body description, shared by OpenAPI and the playground template. */
  body?: { description: string; fields: EcommerceRequestField[] };
  /** Response description and a realistic example for the consumer reference. */
  response: { description: string; example: unknown; successStatus: number };
  /** Error status codes this operation can return, beyond the common set. */
  errors: Array<{ status: number; code: string; when: string }>;
  /** Requires an `Idempotency-Key` request header. */
  idempotencyKey?: boolean;
  /** Rate-limit rule name applied by the handler, when one applies. */
  rateLimit?: string;
  /** Requires an `Origin` header matching the configured storefront. */
  originChecked?: boolean;
  /** Requires the playground to warn harder before sending. */
  requiresConfirmation?: boolean;
  /** True when the operation is unavailable with a temporary playground test credential. */
  unavailableWithTestCredential?: boolean;
  /** Marked deprecated but still implemented, so still documented. */
  deprecated?: boolean;
};

const P = (parameter: string, example: string, pattern?: string): EcommercePathSegment => ({ parameter, example, ...(pattern ? { pattern } : {}) });
const L = (literal: string): EcommercePathSegment => ({ literal });

const ID = (name: string, example: string) => P(name, example, '[A-Za-z0-9_-]{1,60}');

const COMMON_ERRORS = [
  { status: 401, code: 'UNAUTHENTICATED', when: 'The API credential is missing, malformed, revoked, expired, or the site is inactive.' },
  { status: 403, code: 'FORBIDDEN', when: 'The credential is valid but does not carry the required scope.' },
  { status: 422, code: 'VALIDATION', when: 'A path, query or body value failed validation. `error.fieldErrors` names the fields.' },
] as const;

const NOT_FOUND = { status: 404, code: 'NOT_FOUND', when: 'The resource does not exist or is not visible to this site.' };

/**
 * Common error responses every API-key operation can produce. Handlers may add
 * more (declared per operation); the OpenAPI document merges both.
 */
export const ECOMMERCE_COMMON_ERRORS: ReadonlyArray<{ status: number; code: string; when: string }> = [
  ...COMMON_ERRORS,
  { status: 400, code: 'INVALID_JSON', when: 'The request body was not valid JSON.' },
  { status: 413, code: 'PAYLOAD_TOO_LARGE', when: 'The JSON request body exceeded 1 MiB.' },
  { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', when: 'The request body was not sent as application/json.' },
  { status: 429, code: 'RATE_LIMITED', when: 'A rate limit for this site and operation was exceeded. Retry after the window resets.' },
  { status: 500, code: 'INTERNAL', when: 'An unexpected server error occurred. The response never contains internal details.' },
];

export const ECOMMERCE_API_VERSION = 'v1';
export const ECOMMERCE_API_BASE_PATH = '/api/ecommerce/v1';
export const ECOMMERCE_OPENAPI_VERSION = '1.2.0';

/**
 * Every supported operation, grouped by functional area in documentation order.
 *
 * NOTE: `GET /reviews/eligibility/{productId}` and `POST /catalog/ratings` were
 * removed from the supported surface. They are deliberately absent from this
 * list, from the OpenAPI document and from the playground, and the dispatcher
 * no longer resolves them.
 */
const DECLARED_OPERATIONS: readonly EcommerceOperation[] = [
  // ------------------------------------------------------------- System
  {
    id: 'GET /openapi.json',
    method: 'GET',
    path: '/openapi.json',
    match: { segments: [L('openapi.json')] },
    group: 'System',
    summary: 'Download the OpenAPI 3.1 contract for this API',
    description: 'Returns the complete machine-readable contract describing every supported public operation. No authentication is required because the document contains no site data.',
    auth: 'none',
    siteResolution: 'none',
    scopes: [],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The OpenAPI 3.1 document.', example: { openapi: '3.1.0', info: { title: 'BMS Ecommerce API' }, paths: {} }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /health',
    method: 'GET',
    path: '/health',
    match: { segments: [L('health')] },
    group: 'System',
    summary: 'Check that the credential resolves to an active site',
    description: 'Confirms the API key is valid and its site is active. Useful as a first request when setting up an integration.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The credential is valid and the site is active.', example: { ok: true, data: { status: 'ok', site: 'main-online-store', checkedAt: '2026-01-05T09:00:00.000Z' } }, successStatus: 200 },
    errors: [],
  },

  // ---------------------------------------------------------- Storefront
  {
    id: 'GET /site',
    method: 'GET',
    path: '/site',
    match: { segments: [L('site')], aliases: [[L('config')]] },
    group: 'Storefront',
    summary: 'Read the public storefront configuration for this site',
    description: 'Returns the branding, currency, checkout toggles and public tracking identifiers for the site the credential belongs to. `GET /config` is an accepted alias with identical behaviour.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: {
      description: 'Public storefront configuration plus public tracking configuration. Provider secrets are never returned.',
      example: { ok: true, data: { name: 'Main online store', slug: 'main-online-store', publicBaseUrl: 'https://shop.example.com', currency: 'BDT', codEnabled: true, guestCheckoutEnabled: true, logoUrl: null, contactEmail: 'shop@example.com', contactPhone: '01711000001', seoTitle: 'Main online store', seoDescription: null, tracking: { metaPixelId: '1234567890', googleMeasurementId: null, tiktokPixelId: null } } },
      successStatus: 200,
    },
    errors: [],
  },
  {
    id: 'GET /locations',
    method: 'GET',
    path: '/locations',
    match: { segments: [L('locations')] },
    group: 'Storefront',
    summary: 'List Bangladesh divisions and districts, or the upazilas of one district',
    description: 'Without `district`, returns every division and district. With `district`, returns that district’s upazilas. Used to build delivery address forms and to match the district names the API expects at checkout.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [{ name: 'district', required: false, description: 'English district name, case-insensitive.', schema: { type: 'string', maxLength: 100 }, example: 'Bogura' }],
    response: {
      description: 'Divisions and districts, or one district with its upazilas.',
      example: { ok: true, data: { district: 'Bogura', division: 'Rajshahi', upazilas: ['Bogura Sadar', 'Sherpur', 'Shibganj'] } },
      successStatus: 200,
    },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The supplied `district` is not a recognised Bangladesh district.' }],
  },

  // ----------------------------------------------------------- Catalogue
  {
    id: 'GET /catalog/categories',
    method: 'GET',
    path: '/catalog/categories',
    match: { segments: [L('catalog'), L('categories')] },
    group: 'Catalogue',
    summary: 'List active categories with published product counts',
    description: 'Only categories that contain at least one product published on this site are returned, together with the number of published products in each.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Active categories for this site.', example: { ok: true, data: { categories: [{ id: 'cat_1', name: 'Bags', slug: 'bags', productCount: 12 }] } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /catalog/brands',
    method: 'GET',
    path: '/catalog/brands',
    match: { segments: [L('catalog'), L('brands')] },
    group: 'Catalogue',
    summary: 'List brands represented in the published catalogue',
    description: 'Returns only brands that have at least one product published on this site, for use in storefront filters.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Brands present in this site’s published catalogue.', example: { ok: true, data: { brands: [{ id: 'brand_1', name: 'Acme', slug: 'acme', productCount: 4 }] } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /catalog/products',
    method: 'GET',
    path: '/catalog/products',
    match: { segments: [L('catalog'), L('products')] },
    group: 'Catalogue',
    summary: 'List published products with filters, sorting and paginated aggregated availability',
    description: 'Returns products published on this site. Availability is the sum of the `AVAILABLE` stock bucket across the site’s active associated stores — per-store balances, booked stock, costs and suppliers are never returned. Free-text `q` searches are never cached because a shopper may type personal data into them.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [
      { name: 'q', required: false, description: 'Free-text search across title and SKU. Never cached.', schema: { type: 'string', maxLength: 100 }, example: 'leather bag' },
      { name: 'category', required: false, description: 'Category slug to filter by.', schema: { type: 'string', maxLength: 180 }, example: 'bags' },
      { name: 'brand', required: false, description: 'Brand slug to filter by.', schema: { type: 'string', maxLength: 180 }, example: 'acme' },
      { name: 'featured', required: false, description: '`true` returns only featured products.', schema: { type: 'boolean' }, example: 'true' },
      { name: 'inStock', required: false, description: '`true` returns only products with aggregated availability above zero.', schema: { type: 'boolean' }, example: 'true' },
      { name: 'minPrice', required: false, description: 'Minimum effective price, BDT decimal.', schema: { type: 'string', pattern: '^\\d{1,10}(\\.\\d{1,2})?$' }, example: '500' },
      { name: 'maxPrice', required: false, description: 'Maximum effective price, BDT decimal.', schema: { type: 'string', pattern: '^\\d{1,10}(\\.\\d{1,2})?$' }, example: '5000' },
      { name: 'sort', required: false, description: 'Sort order.', schema: { type: 'string', enum: ['title', 'newest', 'price_asc', 'price_desc'] }, example: 'newest' },
      { name: 'page', required: false, description: '1-based page number.', schema: { type: 'integer', minimum: 1, maximum: 100000 }, example: '1' },
      { name: 'pageSize', required: false, description: 'Items per page.', schema: { type: 'integer', minimum: 1, maximum: 100 }, example: '20' },
    ],
    response: {
      description: 'A page of published products with pagination metadata.',
      example: { ok: true, data: { products: [{ id: 'prod_1', title: 'Leather tote', slug: 'leather-tote', category: 'Bags', brand: 'Acme', featured: true, imageUrl: 'https://cdn.example.com/tote.jpg', priceFrom: '1450.00', inStock: true, variants: [{ id: 'si_1', sku: 'TOTE-BLK', title: 'Leather tote — Black', price: '1450.00', listPrice: '1600.00', sellingPrice: '1600.00', discountPrice: '1450.00', onSale: true, available: 7, inStock: true }] }], pagination: { page: 1, pageSize: 20, total: 42, totalPages: 3 } } },
      successStatus: 200,
    },
    errors: [],
  },
  {
    id: 'GET /catalog/products/{productId}',
    method: 'GET',
    path: '/catalog/products/{productId}',
    match: { segments: [L('catalog'), L('products'), ID('productId', 'leather-tote')] },
    group: 'Catalogue',
    summary: 'Read one published product by ID or slug',
    description: 'Returns the full published product including descriptions, sanitized HTML, gallery, structured attributes, size guide, specifications and live per-variant availability.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: {
      description: 'The published product.',
      example: { ok: true, data: { product: { id: 'prod_1', title: 'Leather tote', slug: 'leather-tote', category: 'Bags', brand: 'Acme', descriptionHtml: '<p>Full-grain leather.</p>', imageUrl: 'https://cdn.example.com/tote.jpg', images: [{ url: 'https://cdn.example.com/tote.jpg', alt: 'Leather tote', position: 0 }], specifications: [{ label: 'Material', value: 'Full-grain leather' }], variants: [{ id: 'si_1', sku: 'TOTE-BLK', title: 'Leather tote — Black', variant: 'Black', price: '1450.00', listPrice: '1600.00', sellingPrice: '1600.00', discountPrice: '1450.00', onSale: true, attributes: [{ attributeId: 'attr_1', attribute: 'Colour', valueId: 'val_1', value: 'Black' }], available: 7, inStock: true }] } } },
      successStatus: 200,
    },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The product does not exist or is not published on this site.' }],
  },
  {
    id: 'GET /catalog/products/{productId}/related',
    method: 'GET',
    path: '/catalog/products/{productId}/related',
    match: { segments: [L('catalog'), L('products'), ID('productId', 'leather-tote'), L('related')] },
    group: 'Catalogue',
    summary: 'List products related to a published product',
    description: 'Returns published products related by category, for product-detail carousels.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [{ name: 'limit', required: false, description: 'How many related products to return.', schema: { type: 'integer', minimum: 1, maximum: 20 }, example: '8' }],
    response: { description: 'Related published products.', example: { ok: true, data: { products: [{ id: 'prod_2', title: 'Leather wallet', slug: 'leather-wallet', imageUrl: 'https://cdn.example.com/wallet.jpg', priceFrom: '900.00', inStock: true }] } }, successStatus: 200 },
    errors: [NOT_FOUND],
  },
  {
    id: 'GET /catalog/search/suggestions',
    method: 'GET',
    path: '/catalog/search/suggestions',
    match: { segments: [L('catalog'), L('search'), L('suggestions')] },
    group: 'Catalogue',
    summary: 'Return quick product search suggestions',
    description: 'Type-ahead suggestions for a storefront search box. The query is never cached.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [{ name: 'q', required: true, description: 'Search text.', schema: { type: 'string', maxLength: 100 }, example: 'tote' }],
    response: { description: 'Matching product suggestions.', example: { ok: true, data: { suggestions: [{ id: 'prod_1', title: 'Leather tote', slug: 'leather-tote', imageUrl: 'https://cdn.example.com/tote.jpg' }] } }, successStatus: 200 },
    errors: [],
  },

  // ----------------------------------------------------------- Inventory
  {
    id: 'GET /inventory/availability',
    method: 'GET',
    path: '/inventory/availability',
    match: { segments: [L('inventory'), L('availability')] },
    group: 'Inventory',
    summary: 'Read aggregated Available quantity for one published item',
    description: 'Returns the aggregated `AVAILABLE` quantity across the site’s active associated stores. Store identities and per-store balances are never returned.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [
      { name: 'stockItemId', required: false, description: 'Stock item id. Provide this or `sku`.', schema: { type: 'string' }, example: 'si_1' },
      { name: 'sku', required: false, description: 'SKU. Provide this or `stockItemId`.', schema: { type: 'string' }, example: 'TOTE-BLK' },
    ],
    response: { description: 'Aggregated availability for the item.', example: { ok: true, data: { stockItemId: 'si_1', sku: 'TOTE-BLK', available: 7, inStock: true } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'No published item matches the supplied identifier.' }],
  },
  {
    id: 'POST /inventory/availability/bulk',
    method: 'POST',
    path: '/inventory/availability/bulk',
    match: { segments: [L('inventory'), L('availability'), L('bulk')] },
    group: 'Inventory',
    summary: 'Read aggregated Available quantities for up to 100 items',
    description: 'Batch availability lookup for listing and cart pages. Items that are not published on this site are omitted from the result.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    body: {
      description: 'Provide `stockItemIds` or `skus` (or both), up to 100 entries each.',
      fields: [
        { name: 'stockItemIds', type: 'array', required: false, description: 'Stock item ids to look up.', example: ['si_1', 'si_2'], constraints: { maxItems: 100 } },
        { name: 'skus', type: 'array', required: false, description: 'SKUs to look up.', example: ['TOTE-BLK'], constraints: { maxItems: 100 } },
      ],
    },
    response: { description: 'Aggregated availability for each published item found.', example: { ok: true, data: { items: [{ stockItemId: 'si_1', sku: 'TOTE-BLK', available: 7, inStock: true }, { stockItemId: 'si_2', sku: 'WAL-BRN', available: 0, inStock: false }] } }, successStatus: 200 },
    errors: [],
  },

  // --------------------------------------------------------------- Carts
  {
    id: 'POST /carts',
    method: 'POST',
    path: '/carts',
    match: { segments: [L('carts')] },
    group: 'Carts',
    summary: 'Create a cart and receive its one-time cart token',
    description: 'Creates an empty site-scoped cart. The returned `cartToken` is the only credential for later cart calls — store it securely, it cannot be retrieved again. When a customer session token is supplied, the cart is bound to that account.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    response: { description: 'The created cart and its one-time token.', example: { ok: true, data: { id: 'cart_1', items: [], couponCode: null, expiresAt: '2026-02-04T09:00:00.000Z', cartToken: 'REPLACE_WITH_RETURNED_CART_TOKEN' } }, successStatus: 201 },
    errors: [{ status: 401, code: 'UNAUTHENTICATED', when: 'A customer token was supplied but is invalid or expired.' }],
  },
  {
    id: 'GET /carts/{cartId}',
    method: 'GET',
    path: '/carts/{cartId}',
    match: { segments: [L('carts'), ID('cartId', 'cart_1')] },
    group: 'Carts',
    summary: 'Read an owned cart and its current quote',
    description: 'Returns the cart contents plus a freshly calculated quote. Requires the cart token that was issued when the cart was created. A cart bound to a customer account additionally requires that customer’s session token.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The cart with its current quote.', example: { ok: true, data: { id: 'cart_1', items: [{ stockItemId: 'si_1', quantity: 2 }], couponCode: null, expiresAt: '2026-02-04T09:00:00.000Z', quote: { currency: 'BDT', subtotal: '2900.00', discount: '0.00', items: [{ stockItemId: 'si_1', quantity: 2, unitPrice: '1450.00', lineTotal: '2900.00', available: 7, sufficient: true }] } } }, successStatus: 200 },
    errors: [{ status: 401, code: 'CART_TOKEN_REQUIRED', when: 'The `X-Ecommerce-Cart-Token` header is missing or malformed.' }, { status: 404, code: 'NOT_FOUND', when: 'The cart does not exist on this site, has expired, or the token does not match.' }],
  },
  {
    id: 'PATCH /carts/{cartId}',
    method: 'PATCH',
    path: '/carts/{cartId}',
    match: { segments: [L('carts'), ID('cartId', 'cart_1')] },
    group: 'Carts',
    summary: 'Replace the cart lines and/or coupon',
    description: 'Replaces the whole `items` array when supplied — this is a replace, not a merge. Every item must be published on this site and purchasable.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: {
      description: 'Send `items` to replace the lines, `couponCode` to set (or `null` to clear) the coupon.',
      fields: [
        { name: 'items', type: 'array', required: false, description: 'Replacement cart lines.', example: [{ stockItemId: 'si_1', quantity: 2 }], constraints: { maxItems: 50 } },
        { name: 'couponCode', type: 'string', required: false, description: 'Coupon code, or `null` to remove the applied coupon.', example: 'EID10' },
      ],
    },
    response: { description: 'The updated cart.', example: { ok: true, data: { id: 'cart_1', items: [{ stockItemId: 'si_1', quantity: 2 }], couponCode: 'EID10', expiresAt: '2026-02-04T09:00:00.000Z' } }, successStatus: 200 },
    errors: [{ status: 401, code: 'CART_TOKEN_REQUIRED', when: 'The `X-Ecommerce-Cart-Token` header is missing or malformed.' }, { status: 404, code: 'NOT_FOUND', when: 'The cart is unknown, expired, or not owned by this token.' }],
  },
  {
    id: 'DELETE /carts/{cartId}',
    method: 'DELETE',
    path: '/carts/{cartId}',
    match: { segments: [L('carts'), ID('cartId', 'cart_1')] },
    group: 'Carts',
    summary: 'Delete an owned cart',
    description: 'Permanently deletes the cart. Requires the cart token.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    response: { description: 'The cart was deleted.', example: { ok: true, data: { deleted: true } }, successStatus: 200 },
    errors: [{ status: 401, code: 'CART_TOKEN_REQUIRED', when: 'The `X-Ecommerce-Cart-Token` header is missing or malformed.' }, NOT_FOUND],
  },
  {
    id: 'POST /carts/{cartId}/validate',
    method: 'POST',
    path: '/carts/{cartId}/validate',
    match: { segments: [L('carts'), ID('cartId', 'cart_1'), L('validate')] },
    group: 'Carts',
    summary: 'Re-validate cart prices, availability and coupon',
    description: 'Recalculates the quote against live prices and live aggregated availability, and re-checks the applied coupon. Call this immediately before checkout.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The recalculated quote.', example: { ok: true, data: { currency: 'BDT', subtotal: '2900.00', discount: '290.00', coupon: { code: 'EID10', valid: true }, items: [{ stockItemId: 'si_1', quantity: 2, unitPrice: '1450.00', lineTotal: '2900.00', available: 7, sufficient: true }] } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The cart is empty.' }, NOT_FOUND],
  },
  {
    id: 'POST /carts/{cartId}/coupon',
    method: 'POST',
    path: '/carts/{cartId}/coupon',
    match: { segments: [L('carts'), ID('cartId', 'cart_1'), L('coupon')] },
    group: 'Carts',
    summary: 'Apply a coupon code to the cart',
    description: 'Applies a site coupon to the owned cart. Invalid, expired or ineligible codes are rejected with a validation error.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: { description: 'The coupon code to apply.', fields: [{ name: 'code', type: 'string', required: true, description: 'Coupon code.', example: 'EID10', constraints: { minLength: 1, maxLength: 80 } }] },
    response: { description: 'The updated cart with the coupon applied.', example: { ok: true, data: { id: 'cart_1', items: [{ stockItemId: 'si_1', quantity: 2 }], couponCode: 'EID10', expiresAt: '2026-02-04T09:00:00.000Z' } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The coupon is unknown, expired, or does not apply to this cart.' }, { status: 401, code: 'CART_TOKEN_REQUIRED', when: 'The `X-Ecommerce-Cart-Token` header is missing or malformed.' }],
  },
  {
    id: 'DELETE /carts/{cartId}/coupon',
    method: 'DELETE',
    path: '/carts/{cartId}/coupon',
    match: { segments: [L('carts'), ID('cartId', 'cart_1'), L('coupon')] },
    group: 'Carts',
    summary: 'Remove the coupon from the cart',
    description: 'Clears any applied coupon from the owned cart.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    response: { description: 'The updated cart with no coupon.', example: { ok: true, data: { id: 'cart_1', items: [{ stockItemId: 'si_1', quantity: 2 }], couponCode: null, expiresAt: '2026-02-04T09:00:00.000Z' } }, successStatus: 200 },
    errors: [{ status: 401, code: 'CART_TOKEN_REQUIRED', when: 'The `X-Ecommerce-Cart-Token` header is missing or malformed.' }],
  },
  {
    id: 'POST /carts/{cartId}/merge',
    method: 'POST',
    path: '/carts/{cartId}/merge',
    match: { segments: [L('carts'), ID('cartId', 'cart_1'), L('merge')] },
    group: 'Carts',
    summary: 'Merge a guest cart into the signed-in customer’s cart',
    description: 'Adds the lines of an owned guest cart into the signed-in customer’s cart, summing duplicate quantities, then deletes the guest cart. Requires a customer session token and both cart tokens.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: {
      description: 'Identify the guest cart to merge in.',
      fields: [
        { name: 'sourceCartId', type: 'string', required: true, description: 'The guest cart to merge from.', example: 'cart_guest_1' },
        { name: 'sourceCartToken', type: 'string', required: true, description: 'The guest cart’s token.', example: 'REPLACE_WITH_GUEST_CART_TOKEN' },
      ],
    },
    response: { description: 'The merged customer cart.', example: { ok: true, data: { id: 'cart_1', items: [{ stockItemId: 'si_1', quantity: 3 }], couponCode: null, expiresAt: '2026-02-04T09:00:00.000Z', merged: true } }, successStatus: 200 },
    errors: [{ status: 403, code: 'FORBIDDEN', when: 'The source cart belongs to a different customer.' }, { status: 404, code: 'NOT_FOUND', when: 'The source cart is unknown, expired, or not owned by the supplied token.' }],
  },

  // ------------------------------------------------------------ Checkout
  {
    id: 'POST /cart/quote',
    method: 'POST',
    path: '/cart/quote',
    match: { segments: [L('cart'), L('quote')], aliases: [[L('checkout'), L('quote')], [L('checkout'), L('validate')]] },
    group: 'Checkout',
    summary: 'Quote prices, delivery, coupon and live availability for a set of lines',
    description: 'Calculates a full quote without creating anything: line prices, coupon discount, delivery charge for the supplied district, and per-line aggregated availability. Use it to render checkout totals. `POST /checkout/quote` and `POST /checkout/validate` are accepted aliases.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    body: {
      description: 'The lines to quote, plus optional coupon and delivery district.',
      fields: [
        { name: 'items', type: 'array', required: true, description: 'Lines to quote.', example: [{ stockItemId: 'si_1', quantity: 2 }], constraints: { minItems: 1, maxItems: 50 } },
        { name: 'couponCode', type: 'string', required: false, description: 'Coupon code to evaluate.', example: 'EID10' },
        { name: 'deliveryDistrict', type: 'string', required: false, description: 'Bangladesh district used to calculate delivery. See `GET /locations`.', example: 'Dhaka' },
      ],
    },
    response: { description: 'A full quote including delivery.', example: { ok: true, data: { currency: 'BDT', subtotal: '2900.00', discount: '290.00', deliveryCharge: '120.00', total: '2730.00', coupon: { code: 'EID10', valid: true }, items: [{ stockItemId: 'si_1', quantity: 2, unitPrice: '1450.00', lineTotal: '2900.00', available: 7, sufficient: true }] } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'A line is not published on this site, or the district is not recognised.' }],
  },
  {
    id: 'GET /coupons',
    method: 'GET',
    path: '/coupons',
    match: { segments: [L('coupons')] },
    group: 'Checkout',
    summary: 'List currently active public coupons',
    description: 'Returns coupons that are active, inside their date window and flagged as public for this site.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Active public coupons.', example: { ok: true, data: { coupons: [{ code: 'EID10', discountType: 'PERCENT', discountValue: '10', minimumOrderAmount: '1000.00', endsAt: '2026-03-31T23:59:59.000Z' }] } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'POST /coupons/validate',
    method: 'POST',
    path: '/coupons/validate',
    match: { segments: [L('coupons'), L('validate')] },
    group: 'Checkout',
    summary: 'Validate a coupon code against a subtotal',
    description: 'Checks whether a coupon can be applied to the given subtotal and returns the discount it would produce.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    body: {
      description: 'The coupon code and the subtotal to evaluate it against.',
      fields: [
        { name: 'code', type: 'string', required: true, description: 'Coupon code.', example: 'EID10' },
        { name: 'subtotal', type: 'string', required: true, description: 'Order subtotal in BDT.', example: '2900.00' },
      ],
    },
    response: { description: 'Whether the coupon applies and what it discounts.', example: { ok: true, data: { valid: true, code: 'EID10', discountType: 'PERCENT', discountValue: '10', discountAmount: '290.00' } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The coupon does not apply to this subtotal.' }],
  },

  // ----------------------------------------------------------- Shipping
  {
    id: 'GET /shipping/methods',
    method: 'GET',
    path: '/shipping/methods',
    match: { segments: [L('shipping'), L('methods')] },
    group: 'Shipping and payment',
    summary: 'List the delivery charge configuration this site inherits',
    description: 'Delivery is owned by the site’s order-creation store. This returns that store’s default charge and its district groups, and states the source explicitly. There is no separate site-level delivery configuration.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The inherited store delivery configuration.', example: { ok: true, data: { currency: 'BDT', deliveryChargeSource: 'STORE', defaultDeliveryCharge: '120.00', groups: [{ id: 'grp_1', name: 'Dhaka city', priority: 1, deliveryCharge: '60.00', districts: ['Dhaka'] }] } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'POST /shipping/quote',
    method: 'POST',
    path: '/shipping/quote',
    match: { segments: [L('shipping'), L('quote')] },
    group: 'Shipping and payment',
    summary: 'Quote delivery for a Bangladesh district',
    description: 'Calculates the delivery charge from the order-creation store’s configuration: the highest-priority matching district group, otherwise the store default.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    body: {
      description: 'The subtotal and destination district.',
      fields: [
        { name: 'subtotal', type: 'string', required: true, description: 'Order subtotal in BDT.', example: '2900.00' },
        { name: 'district', type: 'string', required: true, description: 'Bangladesh district name.', example: 'Dhaka' },
      ],
    },
    response: { description: 'The delivery charge for that district.', example: { ok: true, data: { deliveryCharge: '60.00', district: 'Dhaka', source: 'STORE_GROUP', groupName: 'Dhaka city', currency: 'BDT' } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The district is not recognised.' }],
  },
  {
    id: 'GET /payments/methods',
    method: 'GET',
    path: '/payments/methods',
    match: { segments: [L('payments'), L('methods')] },
    group: 'Shipping and payment',
    summary: 'List the payment methods this storefront can offer',
    description: 'Returns only the methods that are actually enabled and fully configured for the site’s order-creation store: cash on delivery, bKash and SSLCommerz. Never returns provider credentials or secrets.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Enabled payment methods.', example: { ok: true, data: { currency: 'BDT', methods: [{ id: 'COD', name: 'Cash on delivery', enabled: true }, { id: 'BKASH', name: 'bKash', enabled: true }] } }, successStatus: 200 },
    errors: [],
  },

  // -------------------------------------------------------------- Orders
  {
    id: 'POST /orders',
    method: 'POST',
    path: '/orders',
    match: { segments: [L('orders')], aliases: [[L('checkout')]] },
    group: 'Orders',
    summary: 'Create an order (cash on delivery)',
    description: 'Creates a Website-channel order in the site’s configured order-creation store. Prices, delivery and availability are all recalculated server-side — the client cannot supply them or choose a store. Replaying the same `Idempotency-Key` with the same body returns the original order; reusing it with a different body is a conflict. `POST /checkout` is an accepted alias. Internal `PRE_ORDER` is reported to customers as `PROCESSING`.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    idempotencyKey: true,
    rateLimit: 'checkout',
    requiresConfirmation: true,
    body: {
      description: 'The customer, delivery address and lines. Prices are never accepted from the client.',
      fields: [
        { name: 'items', type: 'array', required: true, description: 'Order lines.', example: [{ stockItemId: 'si_1', quantity: 2 }], constraints: { minItems: 1, maxItems: 50 } },
        { name: 'customerName', type: 'string', required: true, description: 'Customer name.', example: 'Rahim Uddin', constraints: { minLength: 2 } },
        { name: 'customerPhone', type: 'string', required: true, description: 'Customer mobile number.', example: '01712345678' },
        { name: 'customerAltPhone', type: 'string', required: false, description: 'Alternative phone number.', example: null },
        { name: 'deliveryAddress', type: 'string', required: true, description: 'Delivery address line.', example: 'House 12, Road 3, Satmatha', constraints: { minLength: 3 } },
        { name: 'deliveryDistrict', type: 'string', required: true, description: 'Bangladesh district. Must match `GET /locations`.', example: 'Bogura' },
        { name: 'deliveryUpazila', type: 'string', required: false, description: 'Upazila within the district.', example: 'Bogura Sadar' },
        { name: 'deliveryNote', type: 'string', required: false, description: 'Delivery instructions.', example: null },
        { name: 'paymentMethod', type: 'string', required: false, description: 'Only `COD` is accepted here; use the gateway endpoints for online payment.', example: 'COD', constraints: { enum: ['COD'] } },
        { name: 'externalOrderId', type: 'string', required: false, description: 'Your own order reference, for reconciliation.', example: 'WEB-10021', constraints: { maxLength: 120 } },
        { name: 'purchaseEventId', type: 'string', required: false, description: 'Stable purchase event id shared with your browser-side analytics.', example: 'pur_10021', constraints: { maxLength: 160 } },
        { name: 'couponCode', type: 'string', required: false, description: 'Coupon to apply.', example: 'EID10' },
      ],
    },
    response: {
      description: 'The created order.',
      example: { ok: true, data: { id: 'ord_1', code: 'ORD-001042', status: 'PROCESSING', statusLabel: 'Order processing', paymentMethod: 'COD', paymentStatus: 'UNPAID', currency: 'BDT', subtotal: '2900.00', discount: '290.00', deliveryCharge: '60.00', customerCollectable: '2670.00', purchaseEventId: 'pur_10021', createdAt: '2026-01-05T09:00:00.000Z', items: [{ id: 'ol_1', title: 'Leather tote', variant: 'Black', sku: 'TOTE-BLK', quantity: 2, unitPrice: '1450.00', lineTotal: '2900.00', status: 'PROCESSING' }] } },
      successStatus: 201,
    },
    errors: [
      { status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED', when: 'The `Idempotency-Key` header was missing or not 8–120 characters.' },
      { status: 409, code: 'CONFLICT', when: 'The `Idempotency-Key` was already used with a different request body.' },
      { status: 422, code: 'VALIDATION', when: 'Stock is insufficient and low-stock orders are disabled, guest checkout is disabled, COD is disabled, or a line is not published.' },
      { status: 429, code: 'RATE_LIMITED', when: 'Too many checkout attempts from this site in the current window.' },
    ],
  },
  {
    id: 'GET /orders',
    method: 'GET',
    path: '/orders',
    match: { segments: [L('orders')] },
    group: 'Orders',
    summary: 'List the signed-in customer’s orders on this site',
    description: 'Returns only orders that belong to the customer identified by the session token. There is no way to ask for another customer’s orders.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['read', 'customer'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    query: [
      { name: 'page', required: false, description: '1-based page number.', schema: { type: 'integer', minimum: 1, maximum: 100000 }, example: '1' },
      { name: 'pageSize', required: false, description: 'Items per page.', schema: { type: 'integer', minimum: 1, maximum: 100 }, example: '20' },
    ],
    response: { description: 'A page of the customer’s orders.', example: { ok: true, data: { orders: [{ id: 'ord_1', code: 'ORD-001042', status: 'PROCESSING', statusLabel: 'Order processing', paymentStatus: 'UNPAID', createdAt: '2026-01-05T09:00:00.000Z', total: '2670.00' }], pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 } } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /orders/{orderId}',
    method: 'GET',
    path: '/orders/{orderId}',
    match: { segments: [L('orders'), ID('orderId', 'ord_1')] },
    group: 'Orders',
    summary: 'Read one of the signed-in customer’s orders',
    description: 'Returns one order in full. The order must belong to the authenticated customer on this site; any other order id answers 404.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['read', 'customer'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The customer’s order.', example: { ok: true, data: { id: 'ord_1', code: 'ORD-001042', status: 'PROCESSING', statusLabel: 'Order processing', paymentMethod: 'COD', paymentStatus: 'UNPAID', currency: 'BDT', customerCollectable: '2670.00', deliveryCharge: '60.00', createdAt: '2026-01-05T09:00:00.000Z', items: [{ id: 'ol_1', title: 'Leather tote', variant: 'Black', sku: 'TOTE-BLK', quantity: 2, unitPrice: '1450.00', lineTotal: '2900.00', status: 'PROCESSING' }] } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The order does not exist, is on another site, or belongs to another customer.' }],
  },
  {
    id: 'GET /orders/{orderId}/tracking',
    method: 'GET',
    path: '/orders/{orderId}/tracking',
    match: { segments: [L('orders'), ID('orderId', 'ord_1'), L('tracking')] },
    group: 'Orders',
    summary: 'Read tracking detail and timeline for a customer-owned order',
    description: 'Returns the customer-facing status, per-item statuses, courier tracking link and a status timeline. Internal BMS statuses and staff notes never appear.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['read', 'customer'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Tracking detail with timeline.', example: { ok: true, data: { id: 'ord_1', code: 'ORD-001042', status: 'SHIPPED', statusLabel: 'Shipped', courierStatus: 'IN_TRANSIT', paymentMethod: 'COD', paymentStatus: 'UNPAID', createdAt: '2026-01-05T09:00:00.000Z', updatedAt: '2026-01-06T11:20:00.000Z', items: [{ id: 'ol_1', title: 'Leather tote', variant: 'Black', sku: 'TOTE-BLK', quantity: 2, status: 'SHIPPED', statusLabel: 'Shipped' }], tracking: { provider: 'Steadfast', trackingCode: 'SF123456', trackingUrl: 'https://track.example.com/SF123456', status: 'IN_TRANSIT', submittedAt: '2026-01-06T10:00:00.000Z' }, timeline: [{ status: 'PROCESSING', label: 'Order processing', scope: 'ORDER', at: '2026-01-05T09:00:00.000Z' }, { status: 'SHIPPED', label: 'Shipped', scope: 'ORDER', at: '2026-01-06T11:20:00.000Z' }] } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The order does not exist or is not owned by this customer.' }],
  },
  {
    id: 'POST /orders/{orderId}/cancel',
    method: 'POST',
    path: '/orders/{orderId}/cancel',
    match: { segments: [L('orders'), ID('orderId', 'ord_1'), L('cancel')] },
    group: 'Orders',
    summary: 'Request cancellation of a customer-owned order',
    description: 'Cancels the order through the existing BMS order transition rules, so an order that can no longer be cancelled is refused. The reason is recorded on the order.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: { description: 'Why the customer is cancelling.', fields: [{ name: 'reason', type: 'string', required: true, description: 'Cancellation reason, stored on the order.', example: 'Ordered by mistake', constraints: { minLength: 5, maxLength: 500 } }] },
    response: { description: 'The cancelled order.', example: { ok: true, data: { id: 'ord_1', code: 'ORD-001042', status: 'CANCELLED', statusLabel: 'Cancelled' } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The order has already been dispatched or delivered and can no longer be cancelled.' }, { status: 404, code: 'NOT_FOUND', when: 'The order does not exist or is not owned by this customer.' }],
  },
  {
    id: 'GET /orders/track',
    method: 'GET',
    path: '/orders/track',
    match: { segments: [L('orders'), L('track')], aliases: [[L('tracking'), L('guest')]] },
    group: 'Orders',
    summary: 'Guest order tracking by order code and phone number',
    description: 'Lets a guest track one order using the order code and the exact phone number on the order, within this site. Rate limited, and a wrong code and a wrong phone number answer identically, so orders cannot be enumerated. `GET /tracking/guest` is an accepted alias.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    rateLimit: 'guest-tracking',
    query: [
      { name: 'code', required: true, description: 'The order code shown to the customer.', schema: { type: 'string' }, example: 'ORD-001042' },
      { name: 'phone', required: true, description: 'The phone number used on the order.', schema: { type: 'string' }, example: '01712345678' },
    ],
    response: { description: 'The order’s public tracking detail and timeline.', example: { ok: true, data: { id: 'ord_1', code: 'ORD-001042', status: 'SHIPPED', statusLabel: 'Shipped', courierStatus: 'IN_TRANSIT', paymentMethod: 'COD', paymentStatus: 'UNPAID', items: [{ id: 'ol_1', title: 'Leather tote', variant: 'Black', sku: 'TOTE-BLK', quantity: 2, status: 'SHIPPED', statusLabel: 'Shipped' }], tracking: { provider: 'Steadfast', trackingCode: 'SF123456', trackingUrl: 'https://track.example.com/SF123456', status: 'IN_TRANSIT', submittedAt: '2026-01-06T10:00:00.000Z' }, timeline: [{ status: 'PROCESSING', label: 'Order processing', scope: 'ORDER', at: '2026-01-05T09:00:00.000Z' }] } }, successStatus: 200 },
    errors: [{ status: 404, code: 'ORDER_NOT_FOUND', when: 'No order on this site matches that order code and phone number. The same answer is returned whether the code or the phone was wrong.' }, { status: 429, code: 'RATE_LIMITED', when: 'Too many tracking lookups for this site and code/phone pair.' }],
  },

  // ----------------------------------------------------- Customer accounts
  {
    id: 'POST /customers/register',
    method: 'POST',
    path: '/customers/register',
    match: { segments: [L('customers'), L('register')], aliases: [[L('customers'), L('auth'), L('register')]] },
    group: 'Customer accounts',
    summary: 'Register a customer account on this site',
    description: 'Creates a site-scoped customer account and returns a session token. An account registered on one site cannot sign in to another. `POST /customers/auth/register` is a deprecated alias.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['customer'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'register',
    body: {
      description: 'The new customer’s details. The password is never returned.',
      fields: [
        { name: 'name', type: 'string', required: true, description: 'Full name.', example: 'Rahim Uddin', constraints: { minLength: 2 } },
        { name: 'email', type: 'string', required: true, description: 'Email address, unique on this site.', example: 'rahim@example.com', constraints: { format: 'email' } },
        { name: 'phone', type: 'string', required: true, description: 'Mobile number, unique on this site.', example: '01712345678' },
        { name: 'password', type: 'string', required: true, description: 'Password.', example: 'ChangeThisPassword123', constraints: { minLength: 10 } },
      ],
    },
    response: { description: 'The created customer and a session token.', example: { ok: true, data: { customer: { id: 'cus_1', name: 'Rahim Uddin', email: 'rahim@example.com', phone: '01712345678', altPhone: null, addresses: [] }, customerToken: 'REPLACE_WITH_RETURNED_CUSTOMER_TOKEN', expiresAt: '2026-02-04T09:00:00.000Z' } }, successStatus: 201 },
    errors: [{ status: 409, code: 'CONFLICT', when: 'An account with that email or phone already exists on this site.' }, { status: 429, code: 'RATE_LIMITED', when: 'Too many registration attempts.' }],
  },
  {
    id: 'POST /customers/login',
    method: 'POST',
    path: '/customers/login',
    match: { segments: [L('customers'), L('login')], aliases: [[L('customers'), L('auth'), L('login')]] },
    group: 'Customer accounts',
    summary: 'Sign in and receive a customer session token',
    description: 'Authenticates a customer against this site and issues a session token. Wrong credentials and unknown accounts answer identically. `POST /customers/auth/login` is a deprecated alias.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['customer'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'login',
    body: {
      description: 'Email or phone, plus the password.',
      fields: [
        { name: 'login', type: 'string', required: true, description: 'Email address or mobile number registered on this site.', example: 'rahim@example.com' },
        { name: 'password', type: 'string', required: true, description: 'The account password.', example: 'ChangeThisPassword123' },
      ],
    },
    response: { description: 'The customer and a new session token.', example: { ok: true, data: { customer: { id: 'cus_1', name: 'Rahim Uddin', email: 'rahim@example.com', phone: '01712345678', altPhone: null, addresses: [] }, customerToken: 'REPLACE_WITH_RETURNED_CUSTOMER_TOKEN', expiresAt: '2026-02-04T09:00:00.000Z' } }, successStatus: 200 },
    errors: [{ status: 401, code: 'INVALID_CREDENTIALS', when: 'The email/phone or password is incorrect. The same answer is returned for an unknown account.' }, { status: 429, code: 'RATE_LIMITED', when: 'Too many sign-in attempts for this site and identifier.' }],
  },
  {
    id: 'POST /customers/logout',
    method: 'POST',
    path: '/customers/logout',
    match: { segments: [L('customers'), L('logout')] },
    group: 'Customer accounts',
    summary: 'Revoke the current customer session',
    description: 'Invalidates the supplied customer session token. Idempotent: calling it without a valid token still reports success so a storefront can always clear local state.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    response: { description: 'The session is revoked.', example: { ok: true, data: { loggedOut: true } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /customers/me',
    method: 'GET',
    path: '/customers/me',
    match: { segments: [L('customers'), L('me')] },
    group: 'Customer accounts',
    summary: 'Read the signed-in customer’s profile and addresses',
    description: 'Returns the profile of the customer identified by the session token, including saved addresses.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['customer'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The customer profile.', example: { ok: true, data: { id: 'cus_1', name: 'Rahim Uddin', email: 'rahim@example.com', phone: '01712345678', altPhone: null, addresses: [{ id: 'addr_1', label: 'Home', addressLine: 'House 12, Road 3, Satmatha', district: 'Bogura', upazila: 'Bogura Sadar', postCode: '5800', isDefault: true }] } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'PATCH /customers/me',
    method: 'PATCH',
    path: '/customers/me',
    match: { segments: [L('customers'), L('me')] },
    group: 'Customer accounts',
    summary: 'Update the signed-in customer’s profile',
    description: 'Updates name, contact details and/or the full address list. When `addresses` is supplied it replaces the saved list (maximum ten).',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: {
      description: 'Only the supplied fields are changed.',
      fields: [
        { name: 'name', type: 'string', required: false, description: 'Full name.', example: 'Rahim Uddin' },
        { name: 'phone', type: 'string', required: false, description: 'Mobile number.', example: '01712345678' },
        { name: 'altPhone', type: 'string', required: false, description: 'Alternative phone, or `null` to clear.', example: null },
        { name: 'email', type: 'string', required: false, description: 'Email address, or `null` to clear.', example: 'rahim@example.com' },
        { name: 'addresses', type: 'array', required: false, description: 'Replacement address list (maximum ten).', example: [{ label: 'Home', addressLine: 'House 12, Road 3, Satmatha', district: 'Bogura', upazila: 'Bogura Sadar', postCode: '5800', isDefault: true }] },
      ],
    },
    response: { description: 'The updated profile.', example: { ok: true, data: { id: 'cus_1', name: 'Rahim Uddin', email: 'rahim@example.com', phone: '01712345678', altPhone: null, addresses: [{ id: 'addr_1', label: 'Home', addressLine: 'House 12, Road 3, Satmatha', district: 'Bogura', upazila: 'Bogura Sadar', postCode: '5800', isDefault: true }] } }, successStatus: 200 },
    errors: [{ status: 409, code: 'CONFLICT', when: 'That email or phone is already used by another account on this site.' }],
  },
  {
    id: 'POST /customers/me/password',
    method: 'POST',
    path: '/customers/me/password',
    match: { segments: [L('customers'), L('me'), L('password')] },
    group: 'Customer accounts',
    summary: 'Change the signed-in customer’s password',
    description: 'Changes the password after verifying the current one, and revokes the customer’s other sessions. The session used for this call stays signed in.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: {
      description: 'Current and new password.',
      fields: [
        { name: 'currentPassword', type: 'string', required: true, description: 'The password in use now.', example: 'ChangeThisPassword123' },
        { name: 'newPassword', type: 'string', required: true, description: 'The new password.', example: 'AnotherStrongPassword456', constraints: { minLength: 10 } },
      ],
    },
    response: { description: 'The password was changed.', example: { ok: true, data: { passwordUpdated: true, otherSessionsRevoked: true } }, successStatus: 200 },
    errors: [{ status: 401, code: 'INVALID_CREDENTIALS', when: 'The current password is incorrect.' }],
  },
  {
    id: 'GET /customers/me/addresses',
    method: 'GET',
    path: '/customers/me/addresses',
    match: { segments: [L('customers'), L('me'), L('addresses')] },
    group: 'Customer accounts',
    summary: 'List the signed-in customer’s saved addresses',
    description: 'Returns only the addresses of the authenticated customer.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['customer'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Saved addresses.', example: { ok: true, data: [{ id: 'addr_1', label: 'Home', addressLine: 'House 12, Road 3, Satmatha', district: 'Bogura', upazila: 'Bogura Sadar', postCode: '5800', isDefault: true }] }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'POST /customers/me/addresses',
    method: 'POST',
    path: '/customers/me/addresses',
    match: { segments: [L('customers'), L('me'), L('addresses')] },
    group: 'Customer accounts',
    summary: 'Add a saved address',
    description: 'Adds one address to the signed-in customer’s profile. A customer can keep at most ten addresses.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: {
      description: 'The address to save.',
      fields: [
        { name: 'label', type: 'string', required: false, description: 'A label such as Home or Office.', example: 'Home' },
        { name: 'addressLine', type: 'string', required: true, description: 'Street address.', example: 'House 12, Road 3, Satmatha', constraints: { minLength: 3 } },
        { name: 'district', type: 'string', required: true, description: 'Bangladesh district.', example: 'Bogura' },
        { name: 'upazila', type: 'string', required: false, description: 'Upazila within the district.', example: 'Bogura Sadar' },
        { name: 'postCode', type: 'string', required: false, description: 'Post code.', example: '5800' },
        { name: 'isDefault', type: 'boolean', required: false, description: 'Make this the default address.', example: true },
      ],
    },
    response: { description: 'The updated profile with the new address.', example: { ok: true, data: { id: 'cus_1', name: 'Rahim Uddin', email: 'rahim@example.com', phone: '01712345678', addresses: [{ id: 'addr_1', label: 'Home', addressLine: 'House 12, Road 3, Satmatha', district: 'Bogura', upazila: 'Bogura Sadar', postCode: '5800', isDefault: true }] } }, successStatus: 201 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The customer already has ten saved addresses.' }],
  },
  {
    id: 'PUT /customers/me/addresses/{addressId}',
    method: 'PUT',
    path: '/customers/me/addresses/{addressId}',
    match: { segments: [L('customers'), L('me'), L('addresses'), ID('addressId', 'addr_1')] },
    group: 'Customer accounts',
    summary: 'Replace one saved address',
    description: 'Replaces a saved address in full. The address must belong to the authenticated customer.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    body: {
      description: 'The replacement address.',
      fields: [
        { name: 'label', type: 'string', required: false, description: 'A label such as Home or Office.', example: 'Office' },
        { name: 'addressLine', type: 'string', required: true, description: 'Street address.', example: 'Level 2, House 5, Road 3', constraints: { minLength: 3 } },
        { name: 'district', type: 'string', required: true, description: 'Bangladesh district.', example: 'Dhaka' },
        { name: 'upazila', type: 'string', required: false, description: 'Upazila within the district.', example: null },
        { name: 'postCode', type: 'string', required: false, description: 'Post code.', example: '1213' },
        { name: 'isDefault', type: 'boolean', required: false, description: 'Make this the default address.', example: false },
      ],
    },
    response: { description: 'The updated profile.', example: { ok: true, data: { id: 'cus_1', name: 'Rahim Uddin', addresses: [{ id: 'addr_1', label: 'Office', addressLine: 'Level 2, House 5, Road 3', district: 'Dhaka', upazila: null, postCode: '1213', isDefault: false }] } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The address does not exist or belongs to another customer.' }],
  },
  {
    id: 'DELETE /customers/me/addresses/{addressId}',
    method: 'DELETE',
    path: '/customers/me/addresses/{addressId}',
    match: { segments: [L('customers'), L('me'), L('addresses'), ID('addressId', 'addr_1')] },
    group: 'Customer accounts',
    summary: 'Delete a saved address',
    description: 'Removes one saved address belonging to the authenticated customer.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    response: { description: 'The updated profile without the deleted address.', example: { ok: true, data: { id: 'cus_1', name: 'Rahim Uddin', addresses: [] } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The address does not exist or belongs to another customer.' }],
  },
  {
    id: 'POST /customers/password-reset/request',
    method: 'POST',
    path: '/customers/password-reset/request',
    match: { segments: [L('customers'), L('password-reset'), L('request')] },
    group: 'Customer accounts',
    summary: 'Request a password-reset email',
    description: 'Sends a reset link when an account exists for that email on this site. The response is identical whether or not the account exists, so the endpoint cannot be used to discover registered emails.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'password-reset',
    body: {
      description: 'The email address to send the reset link to.',
      fields: [
        { name: 'email', type: 'string', required: true, description: 'The account email.', example: 'rahim@example.com', constraints: { format: 'email' } },
        { name: 'resetPath', type: 'string', required: false, description: 'Site-relative path your storefront handles the token on.', example: '/reset-password' },
      ],
    },
    response: { description: 'Always the same acknowledgement.', example: { ok: true, data: { requested: true, message: 'If that email is registered, a reset link has been sent.' } }, successStatus: 202 },
    errors: [{ status: 429, code: 'RATE_LIMITED', when: 'Too many reset requests for this email and site.' }],
  },
  {
    id: 'POST /customers/password-reset/confirm',
    method: 'POST',
    path: '/customers/password-reset/confirm',
    match: { segments: [L('customers'), L('password-reset'), L('confirm')] },
    group: 'Customer accounts',
    summary: 'Complete a password reset with the emailed token',
    description: 'Sets a new password using the single-use emailed token and invalidates every existing session for that account.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'password-reset-confirm',
    body: {
      description: 'The emailed token and the new password.',
      fields: [
        { name: 'token', type: 'string', required: true, description: 'The single-use token from the reset link.', example: 'REPLACE_WITH_EMAILED_RESET_TOKEN', constraints: { minLength: 20 } },
        { name: 'password', type: 'string', required: true, description: 'The new password.', example: 'AnotherStrongPassword456', constraints: { minLength: 10 } },
      ],
    },
    response: { description: 'The password was reset.', example: { ok: true, data: { passwordReset: true } }, successStatus: 200 },
    errors: [{ status: 422, code: 'VALIDATION', when: 'The token is unknown, already used, or expired.' }],
  },

  // ------------------------------------------------------------- Reviews
  {
    id: 'GET /catalog/products/{productId}/reviews',
    method: 'GET',
    path: '/catalog/products/{productId}/reviews',
    match: { segments: [L('catalog'), L('products'), ID('productId', 'leather-tote'), L('reviews')] },
    group: 'Reviews',
    summary: 'List approved reviews and the rating summary for a product',
    description: 'Returns only APPROVED reviews for a product published on this site, together with the average rating and the 1–5 star breakdown.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [
      { name: 'page', required: false, description: '1-based page number.', schema: { type: 'integer', minimum: 1, maximum: 100000 }, example: '1' },
      { name: 'pageSize', required: false, description: 'Reviews per page.', schema: { type: 'integer', minimum: 1, maximum: 50 }, example: '10' },
    ],
    response: { description: 'Rating summary plus a page of approved reviews.', example: { ok: true, data: { summary: { productId: 'prod_1', averageRating: 4.5, reviewCount: 2, breakdown: { '1': 0, '2': 0, '3': 0, '4': 1, '5': 1 } }, reviews: [{ id: 'rev_1', rating: 5, title: 'Great quality', body: 'Sturdy and well made.', authorName: 'Rahim Uddin', verifiedPurchase: true, createdAt: '2026-01-10T08:00:00.000Z' }], pagination: { page: 1, pageSize: 10, total: 2, totalPages: 1 } } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The product is not published on this site.' }],
  },
  {
    id: 'POST /catalog/products/{productId}/reviews',
    method: 'POST',
    path: '/catalog/products/{productId}/reviews',
    match: { segments: [L('catalog'), L('products'), ID('productId', 'leather-tote'), L('reviews')] },
    group: 'Reviews',
    summary: 'Submit a review for a product',
    description: 'Submits a moderated review. Reviews always start as PENDING and appear publicly only after a moderator approves them. `verifiedPurchase` is derived server-side from the signed-in customer’s delivered order lines — it can never be claimed by the caller. Guests may review with a display name. When a customer session token is supplied, the review is attributed to that account and limited to one per product.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'review-submit',
    body: {
      description: 'The review. `authorName` is required for guests.',
      fields: [
        { name: 'rating', type: 'integer', required: true, description: 'Star rating.', example: 5, constraints: { minimum: 1, maximum: 5 } },
        { name: 'title', type: 'string', required: false, description: 'Short headline.', example: 'Great quality', constraints: { maxLength: 200 } },
        { name: 'body', type: 'string', required: true, description: 'Review text. Markup is stripped server-side.', example: 'Sturdy and well made, delivered quickly.', constraints: { minLength: 3, maxLength: 2000 } },
        { name: 'authorName', type: 'string', required: false, description: 'Display name. Required when no customer session token is supplied.', example: 'Rahim Uddin', constraints: { minLength: 2, maxLength: 150 } },
      ],
    },
    response: { description: 'The accepted review.', example: { ok: true, data: { id: 'rev_2', status: 'PENDING', verifiedPurchase: true, createdAt: '2026-01-10T08:00:00.000Z', message: 'Thank you! Your review was received and will appear once it has been approved.' } }, successStatus: 201 },
    errors: [{ status: 409, code: 'ALREADY_REVIEWED', when: 'This customer already submitted a review for this product.' }, { status: 404, code: 'NOT_FOUND', when: 'The product is not published on this site.' }, { status: 429, code: 'RATE_LIMITED', when: 'Too many review submissions.' }],
  },

  // ------------------------------------------------------------ Wishlist
  {
    id: 'GET /wishlist',
    method: 'GET',
    path: '/wishlist',
    match: { segments: [L('wishlist')] },
    group: 'Wishlist',
    summary: 'Read the caller’s wishlist',
    description: 'Returns the wishlist for the signed-in customer, or for a guest identified by `X-Ecommerce-Wishlist-Token`. Returns `null` when the caller has no wishlist yet.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: true,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The caller’s wishlist, or null.', example: { ok: true, data: { wishlist: { id: 'wl_1', items: [{ productId: 'prod_1', title: 'Leather tote', imageUrl: 'https://cdn.example.com/tote.jpg', addedAt: '2026-01-08T07:00:00.000Z' }] }, guestToken: null } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The supplied wishlist token does not exist on this site.' }, { status: 410, code: 'WISHLIST_EXPIRED', when: 'The guest wishlist has expired.' }],
  },
  {
    id: 'POST /wishlist/items',
    method: 'POST',
    path: '/wishlist/items',
    match: { segments: [L('wishlist'), L('items')] },
    group: 'Wishlist',
    summary: 'Add a product to the wishlist',
    description: 'Adds a published product to the caller’s wishlist. Idempotent — adding a product that is already saved succeeds without duplicating it. A guest without a wishlist token receives a new one, which must be stored and sent back on later calls.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'wishlist-write',
    body: { description: 'The product to save.', fields: [{ name: 'productId', type: 'string', required: true, description: 'A product id published on this site.', example: 'prod_1' }] },
    response: { description: 'The updated wishlist, plus a guest token when one was created.', example: { ok: true, data: { wishlist: { id: 'wl_1', items: [{ productId: 'prod_1', title: 'Leather tote', imageUrl: 'https://cdn.example.com/tote.jpg', addedAt: '2026-01-08T07:00:00.000Z' }] }, guestToken: 'REPLACE_WITH_RETURNED_WISHLIST_TOKEN' } }, successStatus: 201 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The product is not published on this site.' }],
  },
  {
    id: 'DELETE /wishlist/items/{productId}',
    method: 'DELETE',
    path: '/wishlist/items/{productId}',
    match: { segments: [L('wishlist'), L('items'), ID('productId', 'prod_1')] },
    group: 'Wishlist',
    summary: 'Remove a product from the wishlist',
    description: 'Removes a product from the caller’s wishlist. Idempotent — removing a product that is not saved still succeeds.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'wishlist-write',
    response: { description: 'The updated wishlist.', example: { ok: true, data: { wishlist: { id: 'wl_1', items: [] } } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'POST /wishlist/merge',
    method: 'POST',
    path: '/wishlist/merge',
    match: { segments: [L('wishlist'), L('merge')] },
    group: 'Wishlist',
    summary: 'Merge a guest wishlist into the signed-in customer’s wishlist',
    description: 'Unions a guest wishlist into the authenticated customer’s wishlist, dropping duplicates and products that are no longer published, and consumes the guest token. Call it right after a customer signs in.',
    auth: 'apiKeyCustomer',
    siteResolution: 'credential',
    scopes: ['write', 'customer'],
    customerOwnsResource: true,
    stateChanging: true,
    visibility: 'public',
    rateLimit: 'wishlist-write',
    body: { description: 'The guest wishlist token to merge.', fields: [{ name: 'guestToken', type: 'string', required: true, description: 'The `guestToken` returned when the guest wishlist was created.', example: 'REPLACE_WITH_RETURNED_WISHLIST_TOKEN', constraints: { minLength: 20 } }] },
    response: { description: 'The merged account wishlist.', example: { ok: true, data: { merged: true, wishlist: { id: 'wl_2', items: [{ productId: 'prod_1', title: 'Leather tote', imageUrl: 'https://cdn.example.com/tote.jpg', addedAt: '2026-01-08T07:00:00.000Z' }] } } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'The guest token does not exist on this site.' }],
  },

  // ------------------------------------------------------------- Content
  {
    id: 'GET /pages',
    method: 'GET',
    path: '/pages',
    match: { segments: [L('pages')] },
    group: 'Content',
    summary: 'List the published static pages for this site',
    description: 'Returns published CMS pages such as About, Terms and Returns policy. Responses carry an `ETag`; send it back as `If-None-Match` to get `304 Not Modified`.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Published pages for this site.', example: { ok: true, data: { pages: [{ id: 'page_1', slug: 'about-us', title: 'About us', seoTitle: 'About us', seoDescription: null, publishedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z' }] } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /pages/{slug}',
    method: 'GET',
    path: '/pages/{slug}',
    match: { segments: [L('pages'), P('slug', 'about-us', '[a-z0-9-]{1,160}')] },
    group: 'Content',
    summary: 'Read one published static page',
    description: 'Returns a single published page. `content` is server-sanitized HTML rendered from the site’s CMS editor — render it as HTML, never as raw user input.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'The published page.', example: { ok: true, data: { page: { id: 'page_1', slug: 'about-us', title: 'About us', content: '<p>We make leather goods in Bogura.</p>', seoTitle: 'About us', seoDescription: null, publishedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z' } } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'No published page on this site has that slug.' }],
  },
  {
    id: 'GET /banners',
    method: 'GET',
    path: '/banners',
    match: { segments: [L('banners')] },
    group: 'Content',
    summary: 'List active banners inside their schedule window',
    description: 'Returns active banners for this site, ordered by placement and sort order. Optional banners outside their start/end window are excluded.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    query: [{ name: 'placement', required: false, description: 'Filter to one placement, such as `HOME_HERO`.', schema: { type: 'string', maxLength: 60 }, example: 'HOME_HERO' }],
    response: { description: 'Active banners.', example: { ok: true, data: { banners: [{ id: 'ban_1', title: 'Eid sale', description: 'Up to 20% off', imageUrl: 'https://cdn.example.com/banner.jpg', mobileImageUrl: 'https://cdn.example.com/banner-m.jpg', altText: 'Eid sale', ctaText: 'Shop now', ctaUrl: 'https://shop.example.com/sale', placement: 'HOME_HERO', sortOrder: 1 }] } }, successStatus: 200 },
    errors: [],
  },

  // --------------------------------------------------- Payment gateways
  {
    id: 'POST /payments/bkash',
    method: 'POST',
    path: '/payments/bkash',
    match: { segments: [L('payments'), L('bkash')] },
    group: 'Payment gateways',
    summary: 'Create an order and start a bKash tokenized checkout',
    description: 'Creates the order server-side with recalculated totals and returns a validated bKash redirect URL plus a one-time payment status token. Send the customer to `redirectUrl`; the order stays unpaid until bKash is verified server-side. `returnUrl` must be an HTTPS URL on this site’s configured storefront origin.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    idempotencyKey: true,
    rateLimit: 'checkout',
    requiresConfirmation: true,
    unavailableWithTestCredential: true,
    body: {
      description: 'The same fields as `POST /orders`, plus the storefront return URL.',
      fields: [
        { name: 'items', type: 'array', required: true, description: 'Order lines.', example: [{ stockItemId: 'si_1', quantity: 2 }], constraints: { minItems: 1, maxItems: 50 } },
        { name: 'customerName', type: 'string', required: true, description: 'Customer name.', example: 'Rahim Uddin', constraints: { minLength: 2 } },
        { name: 'customerPhone', type: 'string', required: true, description: 'Customer mobile number.', example: '01712345678' },
        { name: 'deliveryAddress', type: 'string', required: true, description: 'Delivery address line.', example: 'House 12, Road 3, Satmatha', constraints: { minLength: 3 } },
        { name: 'deliveryDistrict', type: 'string', required: true, description: 'Bangladesh district.', example: 'Bogura' },
        { name: 'returnUrl', type: 'string', required: true, description: 'HTTPS URL on this site’s configured storefront origin to return the customer to.', example: 'https://shop.example.com/checkout/complete', constraints: { format: 'uri', maxLength: 500 } },
        { name: 'customerAltPhone', type: 'string', required: false, description: 'Alternative phone number.', example: null },
        { name: 'deliveryUpazila', type: 'string', required: false, description: 'Upazila within the district.', example: 'Bogura Sadar' },
        { name: 'deliveryNote', type: 'string', required: false, description: 'Delivery instructions.', example: null },
        { name: 'externalOrderId', type: 'string', required: false, description: 'Your own order reference.', example: 'WEB-10021', constraints: { maxLength: 120 } },
        { name: 'purchaseEventId', type: 'string', required: false, description: 'Stable purchase event id shared with browser analytics.', example: 'pur_10021', constraints: { maxLength: 160 } },
        { name: 'couponCode', type: 'string', required: false, description: 'Coupon to apply.', example: 'EID10' },
      ],
    },
    response: { description: 'The order and the pending bKash payment.', example: { ok: true, data: { order: { id: 'ord_1', code: 'ORD-001042', status: 'PROCESSING', customerCollectable: '2670.00', currency: 'BDT' }, payment: { id: 'pay_1', provider: 'BKASH', status: 'PENDING', redirectUrl: 'https://sandbox.bka.sh/checkout/REPLACE_WITH_PROVIDER_URL', paymentToken: 'REPLACE_WITH_RETURNED_PAYMENT_TOKEN', expiresAt: '2026-01-05T09:15:00.000Z' } } }, successStatus: 201 },
    errors: [
      { status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED', when: 'The `Idempotency-Key` header was missing or not 8–120 characters.' },
      { status: 409, code: 'CONFLICT', when: 'This order already has a payment attempt in progress.' },
      { status: 422, code: 'VALIDATION', when: 'bKash is not enabled for this storefront, `returnUrl` is not on the configured origin, or a temporary test credential was used.' },
      { status: 502, code: 'INTEGRATION', when: 'bKash returned a response that could not be verified. Check the payment status before retrying.' },
    ],
  },
  {
    id: 'POST /payments/bkash/status',
    method: 'POST',
    path: '/payments/bkash/status',
    match: { segments: [L('payments'), L('bkash'), L('status')] },
    group: 'Payment gateways',
    summary: 'Read and reconcile a bKash payment',
    description: 'Returns the current status of one payment and re-queries bKash server-side when it is still pending, so a lost callback cannot strand a paid order. Requires the one-time `paymentToken` returned at checkout — the payment id alone is not enough.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    unavailableWithTestCredential: true,
    body: {
      description: 'The payment id and its one-time status token.',
      fields: [
        { name: 'paymentId', type: 'string', required: true, description: 'The `payment.id` returned at checkout.', example: 'pay_1', constraints: { maxLength: 60 } },
        { name: 'paymentToken', type: 'string', required: true, description: 'The `payment.paymentToken` returned at checkout.', example: 'REPLACE_WITH_RETURNED_PAYMENT_TOKEN', constraints: { minLength: 20 } },
      ],
    },
    response: { description: 'The current payment status.', example: { ok: true, data: { paymentId: 'pay_1', status: 'PAID', orderCode: 'ORD-001042', expiresAt: '2026-01-05T09:15:00.000Z', verifiedAt: '2026-01-05T09:06:12.000Z' } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'No payment on this site matches that id and token.' }],
  },
  {
    id: 'GET /payments/bkash/callback',
    method: 'GET',
    path: '/payments/bkash/callback',
    match: { segments: [L('payments'), L('bkash'), L('callback')] },
    group: 'Payment gateways',
    summary: 'bKash provider callback (provider-only)',
    description: 'The URL bKash redirects the customer back to. It is NOT a storefront API: it is guarded by the per-payment callback state and the provider signature, then verifies the payment with bKash server-side (execute/query) before anything is recorded. Browser-supplied parameters alone can never settle an order. Calling it manually in the playground can execute or settle a real payment.',
    auth: 'provider',
    siteResolution: 'paymentState',
    scopes: [],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'provider',
    requiresConfirmation: true,
    unavailableWithTestCredential: true,
    query: [
      { name: 'state', required: true, description: 'The per-payment callback state issued at checkout.', schema: { type: 'string' }, example: 'REPLACE_WITH_CALLBACK_STATE' },
      { name: 'paymentID', required: true, description: 'The provider payment id.', schema: { type: 'string' }, example: 'TR0011ABCDEFGHIJ' },
      { name: 'status', required: true, description: 'The provider’s result.', schema: { type: 'string', enum: ['success', 'failure', 'cancel'] }, example: 'success' },
      { name: 'signature', required: true, description: 'The provider signature issued at checkout.', schema: { type: 'string' }, example: 'REPLACE_WITH_PROVIDER_SIGNATURE' },
    ],
    response: { description: 'A redirect back to the storefront, or a JSON fallback when no safe storefront redirect exists.', example: { paymentId: 'pay_1', status: 'pending' }, successStatus: 200 },
    errors: [{ status: 400, code: 'VALIDATION', when: 'The callback state is missing or malformed.' }, { status: 404, code: 'NOT_FOUND', when: 'No stored payment matches that state and provider payment id.' }],
  },
  {
    id: 'POST /payments/sslcommerz',
    method: 'POST',
    path: '/payments/sslcommerz',
    match: { segments: [L('payments'), L('sslcommerz')] },
    group: 'Payment gateways',
    summary: 'Create an order and start an SSLCommerz hosted checkout',
    description: 'Creates the order server-side and returns an SSLCommerz hosted payment page URL plus a one-time status token. Settlement always re-validates with SSLCommerz server-side — redirect parameters alone are never accepted as proof of payment.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    idempotencyKey: true,
    rateLimit: 'checkout',
    requiresConfirmation: true,
    unavailableWithTestCredential: true,
    body: {
      description: 'The same fields as `POST /orders`, plus an optional storefront return URL.',
      fields: [
        { name: 'items', type: 'array', required: true, description: 'Order lines.', example: [{ stockItemId: 'si_1', quantity: 2 }], constraints: { minItems: 1, maxItems: 50 } },
        { name: 'customerName', type: 'string', required: true, description: 'Customer name.', example: 'Rahim Uddin', constraints: { minLength: 2 } },
        { name: 'customerPhone', type: 'string', required: true, description: 'Customer mobile number.', example: '01712345678' },
        { name: 'deliveryAddress', type: 'string', required: true, description: 'Delivery address line.', example: 'House 12, Road 3, Satmatha', constraints: { minLength: 3 } },
        { name: 'deliveryDistrict', type: 'string', required: true, description: 'Bangladesh district.', example: 'Bogura' },
        { name: 'customerAltPhone', type: 'string', required: false, description: 'Alternative phone number.', example: null },
        { name: 'deliveryUpazila', type: 'string', required: false, description: 'Upazila within the district.', example: 'Bogura Sadar' },
        { name: 'deliveryNote', type: 'string', required: false, description: 'Delivery instructions.', example: null },
        { name: 'returnUrl', type: 'string', required: false, description: 'HTTPS return URL on the configured storefront origin.', example: 'https://shop.example.com/checkout/complete', constraints: { format: 'uri', maxLength: 500 } },
        { name: 'externalOrderId', type: 'string', required: false, description: 'Your own order reference.', example: 'WEB-10021', constraints: { maxLength: 120 } },
        { name: 'purchaseEventId', type: 'string', required: false, description: 'Stable purchase event id shared with browser analytics.', example: 'pur_10021', constraints: { maxLength: 160 } },
        { name: 'couponCode', type: 'string', required: false, description: 'Coupon to apply.', example: 'EID10' },
      ],
    },
    response: { description: 'The order and the pending SSLCommerz payment.', example: { ok: true, data: { order: { id: 'ord_1', code: 'ORD-001042', status: 'PROCESSING', customerCollectable: '2670.00', currency: 'BDT' }, payment: { id: 'pay_2', provider: 'SSLCOMMERZ', status: 'PENDING', redirectUrl: 'https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?REPLACE_WITH_SESSION', paymentToken: 'REPLACE_WITH_RETURNED_PAYMENT_TOKEN', expiresAt: '2026-01-05T09:30:00.000Z' } } }, successStatus: 201 },
    errors: [
      { status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED', when: 'The `Idempotency-Key` header was missing or not 8–120 characters.' },
      { status: 409, code: 'CONFLICT', when: 'This order already has a payment attempt with a different provider.' },
      { status: 422, code: 'VALIDATION', when: 'SSLCommerz is not enabled for this storefront, or a temporary test credential was used.' },
      { status: 502, code: 'INTEGRATION', when: 'SSLCommerz could not start the session.' },
    ],
  },
  {
    id: 'POST /payments/sslcommerz/status',
    method: 'POST',
    path: '/payments/sslcommerz/status',
    match: { segments: [L('payments'), L('sslcommerz'), L('status')] },
    group: 'Payment gateways',
    summary: 'Read and reconcile an SSLCommerz payment',
    description: 'Returns the current status of one payment and re-queries SSLCommerz server-side when it is still pending, so a lost IPN cannot strand a paid order. Requires the one-time `paymentToken` returned at checkout.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    unavailableWithTestCredential: true,
    body: {
      description: 'The payment id and its one-time status token.',
      fields: [
        { name: 'paymentId', type: 'string', required: true, description: 'The `payment.id` returned at checkout.', example: 'pay_2', constraints: { maxLength: 60 } },
        { name: 'paymentToken', type: 'string', required: true, description: 'The `payment.paymentToken` returned at checkout.', example: 'REPLACE_WITH_RETURNED_PAYMENT_TOKEN', constraints: { minLength: 20 } },
      ],
    },
    response: { description: 'The current payment status.', example: { ok: true, data: { paymentId: 'pay_2', status: 'PAID', orderCode: 'ORD-001042', expiresAt: '2026-01-05T09:30:00.000Z', verifiedAt: '2026-01-05T09:07:41.000Z' } }, successStatus: 200 },
    errors: [{ status: 404, code: 'NOT_FOUND', when: 'No SSLCommerz payment on this site matches that id and token.' }],
  },
  {
    id: 'GET /payments/sslcommerz/callback',
    method: 'GET',
    path: '/payments/sslcommerz/callback',
    match: { segments: [L('payments'), L('sslcommerz'), L('callback')] },
    group: 'Payment gateways',
    summary: 'SSLCommerz redirect return (provider-only)',
    description: 'The URL SSLCommerz redirects the customer to. Guarded by the per-payment callback state, and settlement always re-validates with SSLCommerz’s validation API — the redirect parameters are never trusted alone. Provider-driven, not a storefront API.',
    auth: 'provider',
    siteResolution: 'paymentState',
    scopes: [],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'provider',
    requiresConfirmation: true,
    unavailableWithTestCredential: true,
    query: [
      { name: 'state', required: true, description: 'The per-payment callback state issued at checkout.', schema: { type: 'string' }, example: 'REPLACE_WITH_CALLBACK_STATE' },
      { name: 'val_id', required: false, description: 'The SSLCommerz validation id.', schema: { type: 'string' }, example: 'REPLACE_WITH_PROVIDER_VAL_ID' },
      { name: 'tran_id', required: false, description: 'The merchant transaction id. Must match the stored invoice.', schema: { type: 'string' }, example: 'ECZ0123456789abcdef' },
      { name: 'status', required: false, description: 'The provider status.', schema: { type: 'string' }, example: 'VALID' },
    ],
    response: { description: 'A redirect back to the storefront, or a JSON fallback.', example: { paymentId: 'pay_2', status: 'pending' }, successStatus: 200 },
    errors: [{ status: 400, code: 'VALIDATION', when: 'The callback state is missing or malformed.' }, { status: 404, code: 'NOT_FOUND', when: 'No stored payment matches that state, or the transaction id does not match the stored invoice.' }],
  },
  {
    id: 'POST /payments/sslcommerz/ipn',
    method: 'POST',
    path: '/payments/sslcommerz/ipn',
    match: { segments: [L('payments'), L('sslcommerz'), L('ipn')] },
    group: 'Payment gateways',
    summary: 'SSLCommerz server-to-server IPN (provider-only)',
    description: 'The authoritative server-to-server settlement path. Guarded by the per-payment callback state plus server-side validation with SSLCommerz against the stored payment. Configure this URL in the SSLCommerz merchant panel; it is not called by a storefront.',
    auth: 'provider',
    siteResolution: 'paymentState',
    scopes: [],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'provider',
    requiresConfirmation: true,
    unavailableWithTestCredential: true,
    response: { description: 'Acknowledgement of the notification.', example: { received: true, status: 'PAID' }, successStatus: 200 },
    errors: [{ status: 400, code: 'VALIDATION', when: 'The callback state is missing or malformed.' }, { status: 404, code: 'NOT_FOUND', when: 'No stored payment matches that state.' }],
  },

  // ------------------------------------------------------------ Tracking
  {
    id: 'GET /tracking/config',
    method: 'GET',
    path: '/tracking/config',
    match: { segments: [L('tracking'), L('config')] },
    group: 'Tracking',
    summary: 'Read the public browser tracking configuration',
    description: 'Returns only publishable browser identifiers (Meta pixel id, Google measurement id, TikTok pixel id) and which events are enabled. Provider access tokens and API secrets are never returned.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'Public tracking configuration.', example: { ok: true, data: { metaPixelId: '1234567890', googleMeasurementId: 'G-XXXXXXX', tiktokPixelId: null, enabledEvents: { PageView: true, ViewContent: true, Purchase: true } } }, successStatus: 200 },
    errors: [],
  },
  {
    id: 'GET /tracking/orders/{orderCode}',
    method: 'GET',
    path: '/tracking/orders/{orderCode}',
    match: { segments: [L('tracking'), L('orders'), P('orderCode', 'ORD-001042')] },
    group: 'Tracking',
    summary: 'Guest order tracking by order code and phone number',
    description: 'Path-style variant of guest order tracking: the order code is in the path and the phone number in the query. Behaves identically to `GET /orders/track`.',
    auth: 'apiKey',
    siteResolution: 'credential',
    scopes: ['read'],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    rateLimit: 'guest-tracking',
    query: [{ name: 'phone', required: true, description: 'The phone number used on the order.', schema: { type: 'string' }, example: '01712345678' }],
    response: { description: 'The order’s public tracking detail and timeline.', example: { ok: true, data: { id: 'ord_1', code: 'ORD-001042', status: 'SHIPPED', statusLabel: 'Shipped', courierStatus: 'IN_TRANSIT', items: [{ id: 'ol_1', title: 'Leather tote', variant: 'Black', sku: 'TOTE-BLK', quantity: 2, status: 'SHIPPED', statusLabel: 'Shipped' }], timeline: [{ status: 'PROCESSING', label: 'Order processing', scope: 'ORDER', at: '2026-01-05T09:00:00.000Z' }] } }, successStatus: 200 },
    errors: [{ status: 404, code: 'ORDER_NOT_FOUND', when: 'No order on this site matches that order code and phone number.' }],
  },
  {
    id: 'POST /tracking/heartbeat',
    method: 'POST',
    path: '/tracking/heartbeat',
    match: { segments: [L('tracking'), L('heartbeat')] },
    group: 'Tracking',
    summary: 'Record a privacy-minimized live visitor heartbeat',
    description: 'Records that a visitor is currently active, for the live-visitor counter. Requires the configured storefront `Origin`. Only SHA-256 hashes of the supplied random identifiers are stored — no IP address, user agent or page URL. Sessions expire after five minutes.',
    auth: 'publicTracking',
    siteResolution: 'publicTrackingKey',
    scopes: [],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    originChecked: true,
    body: {
      description: 'Random browser-generated identifiers. Never send a real user id.',
      fields: [
        { name: 'visitorId', type: 'string', required: true, description: 'A random, stable-per-visitor identifier from your storefront.', example: 'REPLACE_WITH_RANDOM_VISITOR_ID', constraints: { minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' } },
        { name: 'sessionId', type: 'string', required: true, description: 'A random, per-tab session identifier.', example: 'REPLACE_WITH_RANDOM_SESSION_ID', constraints: { minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' } },
      ],
    },
    response: { description: 'The heartbeat was accepted.', example: { ok: true, data: { accepted: true, expiresInSeconds: 300 } }, successStatus: 202 },
    errors: [{ status: 401, code: 'UNAUTHENTICATED', when: 'The public tracking key is missing or invalid.' }, { status: 422, code: 'VALIDATION', when: 'The `Origin` header is missing or is not this site’s configured storefront origin.' }],
  },
  {
    id: 'POST /tracking/events',
    method: 'POST',
    path: '/tracking/events',
    match: { segments: [L('tracking'), L('events')] },
    group: 'Tracking',
    summary: 'Queue one analytics event',
    description: 'Queues a single event for the configured analytics providers. Two credentials are accepted: a full API key (server-side events, including Purchase with order and customer data) or the publishable browser tracking key, which is origin-checked and restricted — browser events may never claim a Purchase or carry order or customer identifiers, and their `page_url` must be an HTTPS URL on the configured storefront origin. Temporary playground test credentials are refused so the playground can never send live conversions.',
    auth: 'publicTracking',
    siteResolution: 'publicTrackingKey',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    originChecked: true,
    unavailableWithTestCredential: true,
    body: {
      description: 'The event. Which fields are permitted depends on the credential used.',
      fields: [
        { name: 'platform', type: 'string', required: true, description: 'Which provider the event is for.', example: 'meta', constraints: { enum: ['meta', 'google', 'tiktok'] } },
        { name: 'event_name', type: 'string', required: true, description: 'The event name.', example: 'ViewContent', constraints: { enum: ['PageView', 'ViewContent', 'Search', 'AddToCart', 'RemoveFromCart', 'ViewCart', 'InitiateCheckout', 'AddPaymentInfo', 'AddShippingInfo', 'Purchase', 'Login', 'Lead', 'CompleteRegistration'] } },
        { name: 'event_id', type: 'string', required: true, description: 'A stable id you generate, used to deduplicate browser and server copies of the same event.', example: 'evt_10021', constraints: { minLength: 1, maxLength: 160 } },
        { name: 'event_time', type: 'integer', required: false, description: 'Unix timestamp of the event.', example: 1767600000 },
        { name: 'page_url', type: 'string', required: false, description: 'HTTPS page URL. Must be on the configured storefront origin when the browser key is used.', example: 'https://shop.example.com/products/leather-tote' },
        { name: 'referrer', type: 'string', required: false, description: 'HTTPS referrer URL.', example: 'https://shop.example.com/' },
        { name: 'value', type: 'string', required: false, description: 'Monetary value of the event.', example: '1450.00' },
        { name: 'currency', type: 'string', required: false, description: 'Only `BDT` is supported.', example: 'BDT', constraints: { enum: ['BDT'] } },
        { name: 'search_string', type: 'string', required: false, description: 'Search term for a Search event. Dropped when the browser key is used.', example: 'tote', constraints: { maxLength: 200 } },
      ],
    },
    response: { description: 'The event was accepted, deduplicated, or skipped because that event type is disabled.', example: { ok: true, data: { accepted: true, queued: 1, deduplicated: 0, skipped: 0 } }, successStatus: 202 },
    errors: [
      { status: 401, code: 'UNAUTHENTICATED', when: 'Neither a valid API key nor a valid public tracking key was supplied.' },
      { status: 403, code: 'FORBIDDEN', when: 'A temporary playground test credential was used.' },
      { status: 422, code: 'VALIDATION', when: 'A browser key claimed a Purchase, included order/customer identifiers, or sent a page URL off the configured origin.' },
    ],
  },
  {
    id: 'POST /tracking/events/batch',
    method: 'POST',
    path: '/tracking/events/batch',
    match: { segments: [L('tracking'), L('events'), L('batch')] },
    group: 'Tracking',
    summary: 'Queue up to 100 analytics events in one call',
    description: 'Batch form of `POST /tracking/events`. The same credential rules and the same browser-key restrictions apply to every event in the batch.',
    auth: 'publicTracking',
    siteResolution: 'publicTrackingKey',
    scopes: ['write'],
    customerOwnsResource: false,
    stateChanging: true,
    visibility: 'public',
    originChecked: true,
    unavailableWithTestCredential: true,
    body: {
      description: 'Between 1 and 100 events.',
      fields: [{ name: 'events', type: 'array', required: true, description: 'The events to queue.', example: [{ platform: 'meta', event_name: 'ViewContent', event_id: 'evt_10021', page_url: 'https://shop.example.com/products/leather-tote' }], constraints: { minItems: 1, maxItems: 100 } }],
    },
    response: { description: 'The batch result.', example: { ok: true, data: { accepted: true, queued: 1, deduplicated: 0, skipped: 0 } }, successStatus: 202 },
    errors: [{ status: 403, code: 'FORBIDDEN', when: 'A temporary playground test credential was used.' }, { status: 422, code: 'VALIDATION', when: 'The batch was empty, exceeded 100 events, or an event broke the browser-key restrictions.' }],
  },

  // --------------------------------------------------------------- Feeds
  {
    id: 'GET /feeds/meta',
    method: 'GET',
    path: '/feeds/meta',
    match: { segments: [L('feeds'), L('meta')] },
    group: 'Feeds',
    summary: 'Download the Meta Commerce product feed as CSV',
    description: 'Returns a Meta-compatible CSV of the site’s published products. Authenticated with the dedicated `ec_feed_…` token, supplied either as `?token=` or as the `X-Ecommerce-Feed-Token` header — not with an API key. The feed must be enabled for the site. Anyone holding the feed URL can download the catalogue, so treat it like a password.',
    auth: 'feedToken',
    siteResolution: 'feedToken',
    scopes: [],
    customerOwnsResource: false,
    stateChanging: false,
    visibility: 'public',
    response: { description: 'A Meta Commerce CSV document.', example: { contentType: 'text/csv', body: 'id,title,description,availability,condition,price,link,image_link,additional_image_link,brand' }, successStatus: 200 },
    errors: [{ status: 401, code: 'UNAUTHENTICATED', when: 'The feed token is missing, malformed or not enabled for any site.' }, { status: 404, code: 'NOT_FOUND', when: 'The Meta feed is disabled for this site, or the site has no configured storefront URL.' }],
  },
];

/**
 * Every operation, with its externally observable error responses filled in.
 *
 * A declaration only lists the errors that are *specific* to it. The errors
 * every request can produce — 400 INVALID_JSON, 413, 415, 429 RATE_LIMITED and
 * 500 INTERNAL — are added here so that no operation can be published without a
 * documented failure contract. Entries are de-duplicated by status+code, with
 * operation-specific wording winning.
 *
 * Authentication failures are added according to the operation's own security
 * model, which is also what the dispatcher enforces.
 */
function withDocumentedErrors(operation: EcommerceOperation): EcommerceOperation {
  const unauthenticated: Array<{ status: number; code: string; when: string }> =
    operation.auth === 'none' || operation.auth === 'provider'
      ? []
      : [{ status: 401, code: 'UNAUTHENTICATED', when: 'The credential is missing, malformed, revoked, expired, or belongs to a deactivated site.' }];
  const forbidden: Array<{ status: number; code: string; when: string }> =
    operation.scopes.length || operation.auth === 'apiKeyCustomer' || operation.auth === 'publicTracking'
      ? [{
          status: 403,
          code: 'FORBIDDEN',
          when: operation.scopes.length
            ? `The credential does not carry the required ${operation.scopes.map((scope) => `\`${scope}\``).join(' and ')} scope.`
            : 'The credential may not perform this operation.',
        }]
      : [];
  const notFound: Array<{ status: number; code: string; when: string }> =
    operation.path.includes('{') || operation.customerOwnsResource
      ? [{ status: 404, code: 'NOT_FOUND', when: 'The resource does not exist, or does not belong to this site or to the authenticated customer.' }]
      : [];

  const merged = [...operation.errors, ...unauthenticated, ...forbidden, ...notFound, ...ECOMMERCE_COMMON_ERRORS];
  const seen = new Set<string>();
  const errors = merged.filter((error) => {
    const key = `${error.status} ${error.code}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...operation, errors };
}

export const ECOMMERCE_API_OPERATIONS: readonly EcommerceOperation[] = DECLARED_OPERATIONS.map(withDocumentedErrors);

/** Operations the playground may execute: documented public storefront calls. */
export function executableEcommerceOperations(): EcommerceOperation[] {
  return ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility === 'public' || operation.visibility === 'provider');
}

/** Operations documented in the consumer-facing API reference. */
export function documentedEcommerceOperations(): EcommerceOperation[] {
  return ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility !== 'internal');
}

/** Operations the dispatcher implements but the public contract omits. */
export function internalEcommerceOperations(): EcommerceOperation[] {
  return ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility === 'internal');
}

export function findEcommerceOperation(id: string): EcommerceOperation | undefined {
  return ECOMMERCE_API_OPERATIONS.find((operation) => operation.id === id);
}

/** Concrete path strings an operation resolves to, including its aliases. */
export function operationPathTemplates(operation: EcommerceOperation): string[] {
  const render = (segments: EcommercePathSegment[]) =>
    `/${segments.map((segment) => ('literal' in segment ? segment.literal : `{${segment.parameter}}`)).join('/')}`;
  return [operation.path, ...(operation.match.aliases ?? []).map(render)];
}

/** Groups in documentation order. */
export function ecommerceOperationGroups(): string[] {
  const groups: string[] = [];
  for (const operation of ECOMMERCE_API_OPERATIONS) if (!groups.includes(operation.group)) groups.push(operation.group);
  return groups;
}

// ---------------------------------------------------------------------------
// Dispatch resolution
//
// The dispatcher does not hand-roll path matching for every operation. It
// resolves the incoming method + path against this contract first, so a request
// can only reach a handler when the operation is declared here, and the
// authentication model it declares is the one that is enforced.
// ---------------------------------------------------------------------------

/** The result of resolving one incoming request against the contract. */
export type EcommerceResolvedRoute = {
  operation: EcommerceOperation;
  /** Path parameter values captured from the request path. */
  params: Record<string, string>;
};

/**
 * True when every literal position in the pattern equals the supplied segment and
 * the pattern contains at least as many literals as parameters. Used to prefer a
 * fixed route over a parameterised one that happens to match the same path.
 */
function matchesLiterally(segments: EcommercePathSegment[], path: string[]): boolean {
  if (segments.length !== path.length) return false;
  return segments.every((segment, index) => ('literal' in segment ? segment.literal === path[index] : false));
}

function matchSegments(segments: EcommercePathSegment[], path: string[]): Record<string, string> | null {
  if (segments.length !== path.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const actual = path[index];
    if ('literal' in segment) {
      if (segment.literal !== actual) return null;
      continue;
    }
    const pattern = segment.pattern ? new RegExp(`^(?:${segment.pattern})$`) : /^[A-Za-z0-9_.~-]{1,120}$/;
    if (!pattern.test(actual)) return null;
    params[segment.parameter] = actual;
  }
  return params;
}

/**
 * Resolves a request path (the segments after `/api/ecommerce/v1`) to the
 * declared operation and its path parameters, or null when no operation is
 * declared for that method and path.
 *
 * `GET /reviews/eligibility/{productId}` and `POST /catalog/ratings` resolve to
 * null: they are not declared and are therefore not served.
 */
/**
 * Split a caller-supplied path into segments.
 *
 * The dispatcher already receives `path: string[]` from the Next.js catch-all
 * route, but the playground proxy, tests and any other caller naturally hold a
 * string. Both forms are accepted so there is exactly one resolver and no second
 * implementation to drift.
 */
export function ecommercePathSegments(path: string | readonly string[]): string[] {
  const raw = Array.isArray(path) ? path : String(path).split('/');
  return raw.filter((segment) => segment.length > 0);
}

/**
 * Resolve an incoming request to a declared operation.
 *
 * Returns `null` for anything that is not declared — including the removed
 * operations `GET /reviews/eligibility/{productId}` and `POST /catalog/ratings`
 * — so the dispatcher can answer 404 without consulting any handler.
 */
export function resolveEcommerceOperation(method: string, path: string | readonly string[]): EcommerceResolvedRoute | null {
  const upper = method.toUpperCase() as EcommerceHttpMethod;
  const segments = ecommercePathSegments(path);
  if (!segments.length) return null;
  /*
   * Two passes, so a literal segment always beats a parameter segment.
   * `GET /orders/track` and `GET /orders/{orderId}` both match the path
   * `orders/track`; without this ordering the parameterised route would shadow
   * the fixed one and guest order tracking would be unreachable. The same rule
   * keeps `/carts/{cartId}` from swallowing any fixed sub-path.
   */
  for (const literalOnly of [true, false]) {
    for (const operation of ECOMMERCE_API_OPERATIONS) {
      if (operation.method !== upper) continue;
      const candidates = [operation.match.segments, ...(operation.match.aliases ?? [])];
      for (const candidate of candidates) {
        if (literalOnly && candidate.every((segment) => 'literal' in segment) === false && !matchesLiterally(candidate, segments)) continue;
        const matched = matchSegments(candidate, segments);
        if (matched) return { operation, params: matched };
      }
    }
  }
  return null;
}

/**
 * Every path shape the dispatcher will resolve, as `METHOD /path` strings with
 * parameter placeholders. Used by the parity tests to prove the contract and
 * the handler agree in both directions.
 */
export function declaredEcommerceRoutes(): string[] {
  const routes: string[] = [];
  for (const operation of ECOMMERCE_API_OPERATIONS) {
    for (const template of operationPathTemplates(operation)) routes.push(`${operation.method} ${template}`);
  }
  return routes;
}

/** True when the given `METHOD /path` is part of the declared public contract. */
export function isDeclaredEcommerceRoute(method: string, path: readonly string[]): boolean {
  return resolveEcommerceOperation(method, path) !== null;
}
