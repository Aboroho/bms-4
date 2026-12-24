const jsonResponse = {
  '200': { description: 'Successful JSON response', content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessEnvelope' } } } },
};
const apiKey = [{ bearerAuth: [] }];
const apiAndCustomer = [{ bearerAuth: [], customerSession: [] }];
const feedKey = [{ feedToken: [] }, { feedTokenHeader: [] }];
const idempotency = [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 120 } }];

export const ECOMMERCE_OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'BMS Ecommerce API',
    version: '1.1.0',
    description: 'Site-scoped API at /api/ecommerce/v1. Every storefront request is bound to the site of its API key, except Meta feeds which use a dedicated feed token, and the public OpenAPI document. Inventory exposes only the sum of AVAILABLE across active associated stores. Store identities and per-store balances are never returned. Orders always use the configured order-creation store; the request cannot select one. Internal Pre-order is represented as PROCESSING to customers.',
  },
  servers: [{ url: '/api/ecommerce/v1' }],
  security: apiKey,
  tags: [
    { name: 'System' }, { name: 'Storefront' }, { name: 'Catalogue' }, { name: 'Inventory' },
    { name: 'Carts' }, { name: 'Checkout' }, { name: 'Shipping and payment' },
    { name: 'Customer accounts' }, { name: 'Orders' }, { name: 'Tracking' }, { name: 'Feeds' },
  ],
  paths: {
    '/openapi.json': { get: { security: [], tags: ['System'], summary: 'Fetch the public OpenAPI 3.1 document', responses: { '200': { description: 'OpenAPI document' } } } },
    '/health': { get: { tags: ['System'], summary: 'Site-scoped API health check', responses: jsonResponse } },
    '/site': { get: { tags: ['Storefront'], summary: 'Read public storefront configuration for the credential-bound site', responses: jsonResponse } },
    '/config': { get: { tags: ['Storefront'], summary: 'Alias for /site', responses: jsonResponse } },
    '/locations': { get: { tags: ['Storefront'], summary: 'List Bangladesh divisions and districts, or upazilas for a district', parameters: [{ name: 'district', in: 'query', schema: { type: 'string' } }], responses: jsonResponse } },
    '/catalog/categories': { get: { tags: ['Catalogue'], summary: 'List active categories with site-published product counts', responses: jsonResponse } },
    '/catalog/brands': { get: { tags: ['Catalogue'], summary: 'List brands represented in the published catalogue', responses: jsonResponse } },
    '/catalog/products': { get: { tags: ['Catalogue'], summary: 'List published products with public filters and aggregated availability', parameters: [
      { name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 } }, { name: 'category', in: 'query', schema: { type: 'string' } },
      { name: 'brand', in: 'query', schema: { type: 'string' } }, { name: 'featured', in: 'query', schema: { type: 'boolean' } },
      { name: 'inStock', in: 'query', schema: { type: 'boolean' } }, { name: 'minPrice', in: 'query', schema: { type: 'number', minimum: 0 } },
      { name: 'maxPrice', in: 'query', schema: { type: 'number', minimum: 0 } }, { name: 'sort', in: 'query', schema: { enum: ['title', 'newest', 'price_asc', 'price_desc'] } },
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } }, { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ], responses: jsonResponse } },
    '/catalog/products/{productId}': { get: { tags: ['Catalogue'], summary: 'Read a site-published product by ID or slug', description: 'Returns the CatalogueProduct object with live per-variant availability.', parameters: [{ $ref: '#/components/parameters/productId' }], responses: { ...jsonResponse, '404': { description: 'Product is not published for this site' } } } },
    '/catalog/products/{productId}/related': { get: { tags: ['Catalogue'], summary: 'List related published products', parameters: [{ $ref: '#/components/parameters/productId' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 20 } }], responses: jsonResponse } },
    '/catalog/search/suggestions': { get: { tags: ['Catalogue'], summary: 'Return site-scoped product search suggestions', parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 100 } }], responses: jsonResponse } },
    '/inventory/availability': { get: { tags: ['Inventory'], summary: 'Read aggregated Available quantity for one published stock item', parameters: [{ name: 'stockItemId', in: 'query', schema: { type: 'string' } }, { name: 'sku', in: 'query', schema: { type: 'string' } }], responses: jsonResponse } },
    '/inventory/availability/bulk': { post: { tags: ['Inventory'], summary: 'Read aggregated Available quantities for up to 100 published items', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/BulkInventory' } } } }, responses: jsonResponse } },
    '/carts': { post: { tags: ['Carts'], summary: 'Create a token-protected site cart', responses: { '201': { description: 'Created cart and one-time cart token' } } } },
    '/carts/{cartId}': {
      get: { tags: ['Carts'], summary: 'Read an owned cart and its current quote', parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], responses: jsonResponse },
      patch: { tags: ['Carts'], summary: 'Replace cart lines or coupon', parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CartPatch' } } } }, responses: jsonResponse },
      delete: { tags: ['Carts'], summary: 'Delete an owned cart', parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], responses: jsonResponse },
    },
    '/carts/{cartId}/validate': { post: { tags: ['Carts'], summary: 'Validate current prices, aggregate availability, and coupon', parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], responses: jsonResponse } },
    '/carts/{cartId}/coupon': {
      post: { tags: ['Carts'], summary: 'Apply a valid site coupon', parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['code'], properties: { code: { type: 'string' } } } } } }, responses: jsonResponse },
      delete: { tags: ['Carts'], summary: 'Remove the cart coupon', parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], responses: jsonResponse },
    },
    '/carts/{cartId}/merge': { post: { tags: ['Carts'], summary: 'Merge a guest cart into the signed-in customer cart', security: apiAndCustomer, parameters: [{ $ref: '#/components/parameters/cartId' }, { $ref: '#/components/parameters/cartToken' }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['sourceCartId', 'sourceCartToken'], properties: { sourceCartId: { type: 'string' }, sourceCartToken: { type: 'string' } } } } } }, responses: jsonResponse } },
    '/cart/quote': { post: { tags: ['Checkout'], summary: 'Quote line prices, shipping, coupon and aggregate availability', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CartQuote' } } } }, responses: jsonResponse } },
    '/checkout/quote': { post: { tags: ['Checkout'], summary: 'Checkout quote alias', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CartQuote' } } } }, responses: jsonResponse } },
    '/checkout/validate': { post: { tags: ['Checkout'], summary: 'Validate current checkout lines', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CartQuote' } } } }, responses: jsonResponse } },
    '/checkout': { post: { tags: ['Checkout'], summary: 'Create a site order with the required idempotency key', parameters: idempotency, requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/PlaceOrder' } } } }, responses: { ...jsonResponse, '409': { description: 'Idempotency or external order reference conflict' } } } },
    '/shipping/methods': { get: { tags: ['Shipping and payment'], summary: 'List the connected store\'s default delivery charge and district groups', responses: jsonResponse } },
    '/shipping/quote': { post: { tags: ['Shipping and payment'], summary: 'Quote delivery for a Bangladesh district from the connected order store (highest-priority district group, else the store default)', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['subtotal', 'district'], properties: { subtotal: { type: ['string', 'number'] }, district: { type: 'string' } } } } } }, responses: jsonResponse } },
    '/payments/methods': { get: { tags: ['Shipping and payment'], summary: 'List enabled payment methods from the order-creation store (COD, bKash, SSLCommerz)', responses: jsonResponse } },
    '/payments/sslcommerz': { post: { tags: ['Shipping and payment'], summary: 'Place an order and start a server-side SSLCommerz hosted checkout (Idempotency-Key required)', responses: jsonResponse } },
    '/payments/sslcommerz/status': { post: { tags: ['Shipping and payment'], summary: 'Poll SSLCommerz payment status; re-validates with the provider server-side', responses: jsonResponse } },
    '/payments/sslcommerz/callback': { get: { tags: ['Shipping and payment'], summary: 'Gateway redirect return — settlement always re-validates server-side (never trusted alone)', responses: { '200': { description: 'JSON fallback when no safe storefront redirect exists.' }, '202': { description: 'Payment not final yet.' }, '303': { description: 'Redirect to the configured storefront return URL.' } } } },
    '/payments/sslcommerz/ipn': { post: { tags: ['Shipping and payment'], summary: 'SSLCommerz server-to-server IPN — validated against the stored payment before settlement', responses: jsonResponse } },
    '/catalog/products/{id}/reviews': {
      get: { tags: ['Reviews'], summary: 'List approved reviews with the rating summary for a published product', responses: jsonResponse },
      post: { tags: ['Reviews'], summary: 'Submit a review (moderated). Verified purchase is derived server-side from delivered order lines; guests may review with a display name', responses: jsonResponse },
    },
    '/reviews/eligibility/{productId}': { get: { tags: ['Reviews'], summary: 'Whether the signed-in customer already reviewed / has a verified delivered purchase', responses: jsonResponse } },
    '/catalog/ratings': { post: { tags: ['Reviews'], summary: 'Batch rating summaries for product cards (approved reviews only)', responses: jsonResponse } },
    '/wishlist': { get: { tags: ['Wishlist'], summary: 'The caller wishlist (customer session or x-ecommerce-wishlist-token header)', responses: jsonResponse } },
    '/wishlist/items': { post: { tags: ['Wishlist'], summary: 'Add a published product to the wishlist (idempotent; guests receive an opaque wishlist token)', responses: jsonResponse } },
    '/wishlist/items/{productId}': { delete: { tags: ['Wishlist'], summary: 'Remove a product from the caller wishlist', responses: jsonResponse } },
    '/wishlist/merge': { post: { tags: ['Wishlist'], summary: 'Merge a guest wishlist into the signed-in customer wishlist (union, no duplicates; guest token consumed)', responses: jsonResponse } },
    '/customers/password-reset/request': { post: { tags: ['Customer accounts'], summary: 'Request a password-reset email. Always answers 202 identically whether or not the account exists', responses: jsonResponse } },
    '/customers/password-reset/confirm': { post: { tags: ['Customer accounts'], summary: 'Complete a reset with the emailed single-use token; all sessions are invalidated', responses: jsonResponse } },
    '/pages': { get: { tags: ['Content'], summary: 'Published static CMS pages for this site', responses: jsonResponse } },
    '/pages/{slug}': { get: { tags: ['Content'], summary: 'One published static page (sanitized HTML content)', responses: jsonResponse } },
    '/banners': { get: { tags: ['Content'], summary: 'Active banners inside their schedule window, ordered by placement', responses: jsonResponse } },
    '/payments/bkash': { post: { tags: ['Shipping and payment'], summary: 'Create a site order with server-calculated totals and start bKash Tokenized Checkout', parameters: idempotency, requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/BkashCheckout' } } } }, responses: { '201': { description: 'Order and pending payment created; redirect the customer to the validated bKash URL' }, '409': { description: 'Idempotency conflict or a payment attempt already exists for this order' } } } },
    '/payments/bkash/status': { post: { tags: ['Shipping and payment'], summary: 'Read and reconcile a site payment using its one-time status capability', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/BkashPaymentStatus' } } } }, responses: jsonResponse } },
    '/payments/bkash/callback': { get: { security: [], 'x-requires-confirmation': true, tags: ['Shipping and payment'], summary: 'Provider-only bKash callback; validates state and signature, then executes/queries before recording success', parameters: [
      { name: 'state', in: 'query', required: true, schema: { type: 'string' } }, { name: 'paymentID', in: 'query', required: true, schema: { type: 'string' } },
      { name: 'status', in: 'query', required: true, schema: { enum: ['success', 'failure', 'cancel'] } }, { name: 'signature', in: 'query', required: true, schema: { type: 'string' } },
    ], responses: { '303': { description: 'Redirect to the configured storefront return URL with a non-sensitive payment status' }, '202': { description: 'Payment remains under review if a safe storefront redirect cannot be constructed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/PaymentCallbackResult' } } } } } } },
    '/coupons': { get: { tags: ['Checkout'], summary: 'List currently active public coupons', responses: jsonResponse } },
    '/coupons/validate': { post: { tags: ['Checkout'], summary: 'Validate a site coupon against a subtotal', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['code', 'subtotal'], properties: { code: { type: 'string' }, subtotal: { type: ['string', 'number'] } } } } } }, responses: jsonResponse } },
    '/orders': {
      get: { tags: ['Orders'], summary: 'List the signed-in customer’s site orders', security: apiAndCustomer, parameters: [{ name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } }, { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }], responses: jsonResponse },
      post: { tags: ['Orders'], summary: 'Create a Website order with required idempotency; site order store is server-selected', parameters: idempotency, requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/PlaceOrder' } } } }, responses: { ...jsonResponse, '409': { description: 'Idempotency or external order reference conflict' } } },
    },
    '/orders/{orderId}': { get: { tags: ['Orders'], summary: 'Read one customer-owned order', security: apiAndCustomer, parameters: [{ $ref: '#/components/parameters/orderId' }], responses: jsonResponse } },
    '/orders/{orderId}/tracking': { get: { tags: ['Orders'], summary: 'Read customer-owned public tracking information', security: apiAndCustomer, parameters: [{ $ref: '#/components/parameters/orderId' }], responses: jsonResponse } },
    '/orders/{orderId}/cancel': { post: { tags: ['Orders'], summary: 'Request cancellation using existing BMS order transition rules', security: apiAndCustomer, parameters: [{ $ref: '#/components/parameters/orderId' }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 5, maxLength: 500 } } } } } }, responses: jsonResponse } },
    '/orders/track': { get: { tags: ['Orders'], summary: 'Guest order tracking by order code and customer phone', parameters: [{ name: 'code', in: 'query', required: true, schema: { type: 'string' } }, { name: 'phone', in: 'query', required: true, schema: { type: 'string' } }], responses: jsonResponse } },
    '/customers/register': { post: { tags: ['Customer accounts'], summary: 'Register a site-scoped customer account', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RegisterCustomer' } } } }, responses: { ...jsonResponse, '409': { description: 'Email or phone already exists for this site' } } } },
    '/customers/login': { post: { tags: ['Customer accounts'], summary: 'Sign in and receive a site customer session token', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['login', 'password'], properties: { login: { type: 'string' }, password: { type: 'string', format: 'password' } } } } } }, responses: jsonResponse } },
    '/customers/auth/register': { post: { tags: ['Customer accounts'], deprecated: true, summary: 'Compatibility alias for /customers/register', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RegisterCustomer' } } } }, responses: jsonResponse } },
    '/customers/auth/login': { post: { tags: ['Customer accounts'], deprecated: true, summary: 'Compatibility alias for /customers/login', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['login', 'password'], properties: { login: { type: 'string' }, password: { type: 'string', format: 'password' } } } } } }, responses: jsonResponse } },
    '/customers/logout': { post: { tags: ['Customer accounts'], summary: 'Revoke the current customer session', security: apiAndCustomer, responses: jsonResponse } },
    '/customers/me': {
      get: { tags: ['Customer accounts'], summary: 'Read the authenticated customer profile and addresses', security: apiAndCustomer, responses: jsonResponse },
      patch: { tags: ['Customer accounts'], summary: 'Update customer profile and/or addresses', security: apiAndCustomer, requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: jsonResponse },
    },
    '/customers/me/password': { post: { tags: ['Customer accounts'], summary: 'Change the current customer password and revoke other sessions', security: apiAndCustomer, requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: { type: 'string', format: 'password' }, newPassword: { type: 'string', format: 'password', minLength: 10 } } } } } }, responses: jsonResponse } },
    '/customers/me/addresses': {
      get: { tags: ['Customer accounts'], summary: 'List saved addresses', security: apiAndCustomer, responses: jsonResponse },
      post: { tags: ['Customer accounts'], summary: 'Add a saved address (maximum ten)', security: apiAndCustomer, requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Address' } } } }, responses: jsonResponse },
    },
    '/customers/me/addresses/{addressId}': {
      put: { tags: ['Customer accounts'], summary: 'Replace a saved address', security: apiAndCustomer, parameters: [{ $ref: '#/components/parameters/addressId' }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Address' } } } }, responses: jsonResponse },
      delete: { tags: ['Customer accounts'], summary: 'Delete a saved address', security: apiAndCustomer, parameters: [{ $ref: '#/components/parameters/addressId' }], responses: jsonResponse },
    },
    '/tracking/config': { get: { tags: ['Tracking'], summary: 'Read only public browser pixel IDs and event toggles; provider secrets are never returned', responses: jsonResponse } },
    '/tracking/guest': { get: { tags: ['Tracking'], summary: 'Guest order tracking by order code and customer phone', parameters: [{ name: 'code', in: 'query', required: true, schema: { type: 'string' } }, { name: 'phone', in: 'query', required: true, schema: { type: 'string' } }], responses: jsonResponse } },
    '/tracking/orders/{orderCode}': { get: { tags: ['Tracking'], summary: 'Guest order tracking by order code and customer phone', parameters: [{ name: 'orderCode', in: 'path', required: true, schema: { type: 'string' } }, { name: 'phone', in: 'query', required: true, schema: { type: 'string' } }], responses: jsonResponse } },
    '/tracking/heartbeat': { post: { security: [{ publicTrackingKey: [] }], tags: ['Tracking'], summary: 'Record a five-minute, privacy-minimized live visitor heartbeat; requires the configured storefront Origin', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/VisitorHeartbeat' } } } }, responses: { '202': { description: 'Heartbeat accepted; random visitor/session IDs are stored only as hashes' } } } },
    '/tracking/events': { post: { security: [{ bearerAuth: [] }, { publicTrackingKey: [] }], tags: ['Tracking'], summary: 'Queue a site event; public browser key is origin-checked and cannot claim Purchase or include customer/order identifiers', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/TrackingEvent' } } } }, responses: { '202': { description: 'Queued, deduplicated, or disabled event' } } } },
    '/tracking/events/batch': { post: { security: [{ bearerAuth: [] }, { publicTrackingKey: [] }], tags: ['Tracking'], summary: 'Record up to 100 events; public browser key is origin-checked and restricted to non-purchase browser events', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['events'], properties: { events: { type: 'array', minItems: 1, maxItems: 100, items: { $ref: '#/components/schemas/TrackingEvent' } } } } } } }, responses: { '202': { description: 'Batch accepted' } } } },
    '/feeds/meta': { get: { tags: ['Feeds'], security: feedKey, summary: 'Download a Meta Commerce CSV using the dedicated one-time feed token in the query or X-Ecommerce-Feed-Token header', responses: { '200': { description: 'Aggregated Meta catalog CSV', content: { 'text/csv': { schema: { type: 'string' } } } } } } },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'BMS Ecommerce API key' },
      customerSession: { type: 'apiKey', in: 'header', name: 'X-Ecommerce-Customer-Token' },
      cartToken: { type: 'apiKey', in: 'header', name: 'X-Ecommerce-Cart-Token' },
      publicTrackingKey: { type: 'apiKey', in: 'header', name: 'X-Ecommerce-Public-Tracking-Key' },
      feedToken: { type: 'apiKey', in: 'query', name: 'token' },
      feedTokenHeader: { type: 'apiKey', in: 'header', name: 'X-Ecommerce-Feed-Token' },
    },
    parameters: {
      productId: { name: 'productId', in: 'path', required: true, schema: { type: 'string' } },
      orderId: { name: 'orderId', in: 'path', required: true, schema: { type: 'string' } },
      cartId: { name: 'cartId', in: 'path', required: true, schema: { type: 'string' } },
      cartToken: { name: 'X-Ecommerce-Cart-Token', in: 'header', required: true, schema: { type: 'string' } },
      addressId: { name: 'addressId', in: 'path', required: true, schema: { type: 'string' } },
    },
    schemas: {
      SuccessEnvelope: { type: 'object', required: ['ok', 'data'], properties: { ok: { const: true }, data: { description: 'Route-specific success payload. See the operation summary and request/response examples; values are site-scoped.', additionalProperties: true } } },
      ErrorEnvelope: { type: 'object', required: ['ok', 'error'], properties: { ok: { const: false }, error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' }, fieldErrors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }, details: {} } } } },
      IdempotencyKey: { type: 'string', minLength: 8, maxLength: 120, description: 'Required on order creation and bKash checkout; replays the same request safely.' },
      // Published product contract. Only public catalogue fields are described:
      // there is deliberately no cost, supplier, store balance or internal user.
      CatalogueProduct: {
        type: 'object',
        description: 'A site-published product. Amounts are decimal strings; availability is live and not cached.',
        required: ['id', 'title', 'slug', 'variants'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          slug: { type: 'string' },
          shortDescription: { type: ['string', 'null'] },
          description: { type: ['string', 'null'], description: 'Long description (same text as longDescription).' },
          longDescription: { type: ['string', 'null'] },
          descriptionHtml: { type: ['string', 'null'], description: 'Server-rendered, allowlist-sanitized HTML of the rich product description. Render this (never raw user HTML); fall back to description when null.' },
          imageUrl: { type: ['string', 'null'], description: 'The explicit primary image. Never auto-derived from the gallery.' },
          productDimensions: { type: 'object', description: 'Customer-facing product dimensions — distinct from the shipping package dimensions.', required: ['lengthMm', 'widthMm', 'heightMm', 'capacityMl', 'strapDropMm'], properties: { lengthMm: { type: ['integer', 'null'] }, widthMm: { type: ['integer', 'null'] }, heightMm: { type: ['integer', 'null'] }, capacityMl: { type: ['integer', 'null'] }, strapDropMm: { type: ['integer', 'null'] } } },
          countryOfOrigin: { type: ['string', 'null'], description: 'Made-in country — distinct from brand country and supplier.' },
          warranty: { type: ['object', 'null'], description: 'Optional warranty. Null when none applies; no tax or statutory policy is implied.', properties: { months: { type: ['integer', 'null'] }, details: { type: ['string', 'null'] } } },
          sizeGuide: { type: ['object', 'null'], description: 'Informational size chart — product override, else the category guide. Purchasable sizes remain variant attributes.', properties: { source: { type: 'string', enum: ['PRODUCT', 'CATEGORY'] }, title: { type: ['string', 'null'] }, notes: { type: ['string', 'null'] }, chart: { type: 'object', required: ['columns', 'rows'], properties: { columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } } }, categoryName: { type: 'string' } } },
          productAttributes: { type: 'array', description: 'Structured category-specific product attributes (e.g. Material, Closure) — distinct from variant attributes and free-form specifications.', items: { type: 'object', required: ['name', 'value', 'isFilterable'], properties: { name: { type: 'string' }, value: { type: 'string' }, isFilterable: { type: 'boolean' } } } },
          images: { type: 'array', items: { type: 'object', required: ['url', 'position'], properties: { url: { type: 'string' }, alt: { type: ['string', 'null'] }, position: { type: 'integer' } } } },
          category: { type: 'string' },
          categorySlug: { type: ['string', 'null'] },
          brand: { type: ['string', 'null'] },
          brandSlug: { type: ['string', 'null'] },
          featured: { type: 'boolean' },
          seo: { type: 'object', properties: { title: { type: ['string', 'null'] }, description: { type: ['string', 'null'] } } },
          social: { type: 'object', properties: { title: { type: ['string', 'null'] }, description: { type: ['string', 'null'] }, image: { type: ['string', 'null'] } } },
          specifications: { type: 'array', items: { type: 'object', required: ['label', 'value'], properties: { label: { type: 'string' }, value: { type: 'string' } } } },
          tags: { type: 'array', items: { type: 'string' } },
          variants: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'sku', 'price', 'listPrice', 'sellingPrice'],
              properties: {
                id: { type: 'string', description: 'Stock item id — the identifier carts and orders use.' },
                sku: { type: 'string' },
                title: { type: 'string' },
                variant: { type: ['string', 'null'] },
                price: { type: 'string', description: 'Effective pay price (discount when it applies).' },
                listPrice: { type: 'string' },
                sellingPrice: { type: 'string' },
                discountPrice: { type: ['string', 'null'] },
                onSale: { type: 'boolean' },
                imageUrl: { type: ['string', 'null'], description: 'Resolved variant image: variant, then image-capable attribute value, then product.' },
                attributes: { type: 'array', items: { type: 'object', required: ['attributeId', 'attribute', 'valueId', 'value'], properties: { attributeId: { type: 'string' }, attribute: { type: 'string' }, attributeSlug: { type: 'string' }, valueId: { type: 'string' }, value: { type: 'string' } } } },
                available: { type: 'integer', description: 'Sum of AVAILABLE across the site’s active stores.' },
                inStock: { type: 'boolean' },
              },
            },
          },
        },
      },
      PaymentCallbackResult: { type: 'object', required: ['paymentId', 'status'], properties: { paymentId: { type: 'string' }, status: { type: 'string', enum: ['paid', 'pending', 'failed', 'cancelled', 'review'] } } },
      ApiError: { $ref: '#/components/schemas/ErrorEnvelope' },
      CartItem: { type: 'object', additionalProperties: false, required: ['stockItemId', 'quantity'], properties: { stockItemId: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } } },
      CartQuote: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/CartItem' } }, couponCode: { type: 'string' }, deliveryDistrict: { type: 'string' } } },
      CartPatch: { type: 'object', additionalProperties: false, properties: { items: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/CartItem' } }, couponCode: { type: ['string', 'null'] } } },
      BulkInventory: { type: 'object', additionalProperties: false, properties: { stockItemIds: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } }, skus: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } } } },
      PlaceOrder: { type: 'object', additionalProperties: false, required: ['items', 'customerName', 'customerPhone', 'deliveryAddress', 'deliveryDistrict'], properties: { customerName: { type: 'string', minLength: 2 }, customerPhone: { type: 'string' }, customerAltPhone: { type: ['string', 'null'] }, deliveryAddress: { type: 'string', minLength: 3 }, deliveryDistrict: { type: 'string' }, deliveryUpazila: { type: ['string', 'null'] }, deliveryNote: { type: ['string', 'null'] }, paymentMethod: { const: 'COD' }, externalOrderId: { type: 'string', maxLength: 120 }, purchaseEventId: { type: 'string', maxLength: 160 }, couponCode: { type: 'string' }, items: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/CartItem' } } } },
      BkashCheckout: { type: 'object', additionalProperties: false, required: ['items', 'customerName', 'customerPhone', 'deliveryAddress', 'deliveryDistrict', 'returnUrl'], properties: { customerName: { type: 'string', minLength: 2 }, customerPhone: { type: 'string' }, customerAltPhone: { type: ['string', 'null'] }, deliveryAddress: { type: 'string', minLength: 3 }, deliveryDistrict: { type: 'string' }, deliveryUpazila: { type: ['string', 'null'] }, deliveryNote: { type: 'string' }, paymentMethod: { const: 'BKASH' }, returnUrl: { type: 'string', format: 'uri', maxLength: 500, description: 'Must be HTTPS and use the credential-bound site’s configured storefront origin.' }, externalOrderId: { type: 'string', maxLength: 120 }, purchaseEventId: { type: 'string', maxLength: 160 }, couponCode: { type: 'string' }, items: { type: 'array', minItems: 1, maxItems: 50, items: { $ref: '#/components/schemas/CartItem' } } } },
      BkashPaymentStatus: { type: 'object', additionalProperties: false, required: ['paymentId', 'paymentToken'], properties: { paymentId: { type: 'string', maxLength: 60 }, paymentToken: { type: 'string', minLength: 20, maxLength: 200 } } },
      VisitorHeartbeat: { type: 'object', additionalProperties: false, required: ['visitorId', 'sessionId'], properties: { visitorId: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' }, sessionId: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' } } },
      TrackingEvent: { type: 'object', additionalProperties: false, required: ['platform', 'event_name', 'event_id'], properties: {
        platform: { enum: ['meta', 'google', 'tiktok'] }, event_name: { enum: ['PageView', 'ViewContent', 'Search', 'AddToCart', 'RemoveFromCart', 'ViewCart', 'InitiateCheckout', 'AddPaymentInfo', 'AddShippingInfo', 'Purchase', 'Login', 'Lead', 'CompleteRegistration'] },
        event_id: { type: 'string', minLength: 1, maxLength: 160 }, event_time: { type: ['integer', 'string'] }, page_url: { type: 'string', format: 'uri' }, referrer: { type: 'string', format: 'uri' },
        search_string: { type: 'string', maxLength: 200 }, value: { type: ['string', 'number'], minimum: 0 }, currency: { const: 'BDT' },
        customer: { type: 'object', additionalProperties: false, properties: { email: { type: 'string', format: 'email' }, phone: { type: 'string' } } },
        order: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, code: { type: 'string' }, value: { type: ['string', 'number'], minimum: 0 }, currency: { const: 'BDT' }, items: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false, required: ['sku', 'quantity', 'price'], properties: { sku: { type: 'string', maxLength: 80 }, quantity: { type: 'integer', minimum: 1 }, price: { type: ['string', 'number'] } } } } } },
      } },
      RegisterCustomer: { type: 'object', additionalProperties: false, required: ['name', 'email', 'phone', 'password'], properties: { name: { type: 'string', minLength: 2 }, email: { type: 'string', format: 'email' }, phone: { type: 'string' }, password: { type: 'string', format: 'password', minLength: 10 } } },
      Address: { type: 'object', required: ['addressLine', 'district'], properties: { label: { type: ['string', 'null'] }, addressLine: { type: 'string', minLength: 3 }, district: { type: 'string' }, upazila: { type: ['string', 'null'] }, postCode: { type: ['string', 'null'] }, isDefault: { type: 'boolean' } } },
    },
  },
} as const;

// Keep response envelopes present for every documented operation, including
// routes whose domain-specific payload is intentionally represented by a
// shared success envelope. The OpenAPI response tree is also consumed by the
// generated playground catalog and docs page.
type MutableResponse = { description?: string; content?: Record<string, unknown>; headers?: Record<string, unknown> };
type MutableOperation = { responses?: Record<string, MutableResponse>; security?: unknown };
const mutableDocument = ECOMMERCE_OPENAPI as unknown as { paths: Record<string, Record<string, MutableOperation>> };
for (const [path, operations] of Object.entries(mutableDocument.paths)) {
  for (const operation of Object.values(operations)) {
    const responses = operation.responses ?? (operation.responses = {});
    for (const [status, response] of Object.entries(responses)) {
      if (status.startsWith('2') && !response.content) {
        response.content = path === '/openapi.json'
          ? { 'application/json': { schema: { type: 'object', description: 'OpenAPI 3.1 document.' } } }
          : { 'application/json': { schema: { $ref: '#/components/schemas/SuccessEnvelope' } } };
      } else if ((status.startsWith('4') || status.startsWith('5')) && !response.content) {
        response.content = { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } };
      }
      if (status === '303') {
        response.headers ??= { Location: { description: 'Validated storefront return URL.', schema: { type: 'string', format: 'uri' } } };
      }
    }
    responses.default ??= {
      description: 'An API error envelope. See ErrorEnvelope for the stable error shape; status codes depend on validation, authorization, resource state and provider response.',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
    };
  }
}
