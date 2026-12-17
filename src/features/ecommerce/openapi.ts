const jsonResponse = {
  '200': { description: 'Successful JSON response', content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessEnvelope' } } } },
};

const auth = [{ bearerAuth: [] }];
const customerAuth = [{ bearerAuth: [], customerSession: [] }];

export const ECOMMERCE_OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'BMS Ecommerce API',
    version: '1.0.0',
    description: 'Site-scoped storefront API. Every request except the OpenAPI document uses a site-bound API credential. Inventory responses expose Available quantities only. Order writes use the existing BMS order transaction and inventory policy.',
  },
  servers: [{ url: '/api/ecommerce/v1' }],
  security: auth,
  tags: [
    { name: 'Storefront' }, { name: 'Catalogue' }, { name: 'Inventory' }, { name: 'Checkout' },
    { name: 'Customer accounts' }, { name: 'Orders' }, { name: 'Shipping' }, { name: 'Feeds' },
  ],
  paths: {
    '/openapi.json': { get: { security: [], tags: ['Storefront'], summary: 'Fetch this OpenAPI document', responses: { '200': { description: 'OpenAPI 3.1 document' } } } },
    '/config': { get: { tags: ['Storefront'], summary: 'Read public configuration for the credential-bound site', responses: jsonResponse } },
    '/catalog/products': { get: { tags: ['Catalogue'], summary: 'List the site-published active catalogue', parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }, { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } }, { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }], responses: jsonResponse } },
    '/catalog/products/{productId}': { get: { tags: ['Catalogue'], summary: 'Read one site-published product and its variants', parameters: [{ $ref: '#/components/parameters/productId' }], responses: { ...jsonResponse, '404': { description: 'Product is not published to this site' } } } },
    '/inventory/availability': { get: { tags: ['Inventory'], summary: 'Read Available stock by allowed store (read-only)', parameters: [{ name: 'stockItemId', in: 'query', schema: { type: 'string' } }, { name: 'sku', in: 'query', schema: { type: 'string' } }], responses: jsonResponse } },
    '/cart/quote': { post: { tags: ['Checkout'], summary: 'Calculate current prices and delivery; hidden store inventory is returned as null', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CartQuote' } } } }, responses: jsonResponse } },
    '/checkout/quote': { post: { tags: ['Checkout'], summary: 'Checkout quote alias for cart/quote', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/CartQuote' } } } }, responses: jsonResponse } },
    '/shipping/quote': { post: { tags: ['Shipping'], summary: 'Quote delivery by Bangladesh district and subtotal', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['subtotal', 'district'], properties: { subtotal: { type: ['string', 'number'] }, district: { type: 'string' } } } } } }, responses: jsonResponse } },
    '/orders': {
      get: { tags: ['Orders'], summary: 'List orders belonging to the signed-in customer account', security: customerAuth, parameters: [{ name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } }, { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }], responses: jsonResponse },
      post: { tags: ['Checkout'], summary: 'Place a COD order using current site prices and the existing BMS order policy', parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 120 } }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/PlaceOrder' } } } }, responses: { ...jsonResponse, '409': { description: 'Idempotency or external order reference conflict' } } },
    },
    '/orders/{orderId}': { get: { tags: ['Orders'], summary: 'Read one order owned by the signed-in customer account', security: customerAuth, parameters: [{ $ref: '#/components/parameters/orderId' }], responses: jsonResponse } },
    '/orders/{orderId}/cancel': { post: { tags: ['Orders'], summary: 'Request cancellation through existing order transition policy', security: customerAuth, parameters: [{ $ref: '#/components/parameters/orderId' }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 5, maxLength: 500 } } } } } }, responses: jsonResponse } },
    '/orders/{orderId}/tracking': { get: { tags: ['Orders'], summary: 'Read customer-scoped tracking data without internal notes', security: customerAuth, parameters: [{ $ref: '#/components/parameters/orderId' }], responses: jsonResponse } },
    '/customers/register': { post: { tags: ['Customer accounts'], summary: 'Register a site-scoped customer account', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RegisterCustomer' } } } }, responses: { ...jsonResponse, '409': { description: 'Email or phone already exists for this site' } } } },
    '/customers/login': { post: { tags: ['Customer accounts'], summary: 'Sign in and receive a customer session token', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['login', 'password'], properties: { login: { type: 'string' }, password: { type: 'string', format: 'password' } } } } } }, responses: jsonResponse } },
    '/customers/logout': { post: { tags: ['Customer accounts'], summary: 'Revoke the current customer session', security: customerAuth, responses: jsonResponse } },
    '/customers/me': {
      get: { tags: ['Customer accounts'], summary: 'Read the authenticated customer profile and addresses', security: customerAuth, responses: jsonResponse },
      patch: { tags: ['Customer accounts'], summary: 'Update profile and/or the complete address list', security: customerAuth, requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: jsonResponse },
    },
    '/customers/me/addresses': {
      get: { tags: ['Customer accounts'], summary: 'List saved addresses', security: customerAuth, responses: jsonResponse },
      post: { tags: ['Customer accounts'], summary: 'Add a saved address (maximum ten)', security: customerAuth, requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Address' } } } }, responses: jsonResponse },
    },
    '/customers/me/addresses/{addressId}': {
      put: { tags: ['Customer accounts'], summary: 'Replace a saved address', security: customerAuth, parameters: [{ $ref: '#/components/parameters/addressId' }], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Address' } } } }, responses: jsonResponse },
      delete: { tags: ['Customer accounts'], summary: 'Delete a saved address', security: customerAuth, parameters: [{ $ref: '#/components/parameters/addressId' }], responses: jsonResponse },
    },
    '/feeds/meta': { get: { tags: ['Feeds'], summary: 'Download a Meta Commerce-compatible product CSV for this credential-bound site', responses: { '200': { description: 'CSV feed', content: { 'text/csv': { schema: { type: 'string' } } } } } } },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'BMS Ecommerce API key' },
      customerSession: { type: 'apiKey', in: 'header', name: 'X-Ecommerce-Customer-Token' },
    },
    parameters: {
      productId: { name: 'productId', in: 'path', required: true, schema: { type: 'string' } },
      orderId: { name: 'orderId', in: 'path', required: true, schema: { type: 'string' } },
      addressId: { name: 'addressId', in: 'path', required: true, schema: { type: 'string' } },
    },
    schemas: {
      SuccessEnvelope: { type: 'object', required: ['ok', 'data'], properties: { ok: { const: true }, data: {} } },
      CartQuote: { type: 'object', required: ['items'], properties: { storeId: { type: 'string' }, deliveryDistrict: { type: 'string' }, items: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['stockItemId', 'quantity'], properties: { stockItemId: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } } } } } },
      PlaceOrder: { type: 'object', required: ['items', 'customerName', 'customerPhone', 'deliveryAddress', 'deliveryDistrict'], properties: { storeId: { type: 'string', description: 'Optional; must be enabled for fulfilment on this API key site.' }, customerName: { type: 'string', minLength: 2 }, customerPhone: { type: 'string' }, customerAltPhone: { type: ['string', 'null'] }, deliveryAddress: { type: 'string', minLength: 3 }, deliveryDistrict: { type: 'string' }, deliveryUpazila: { type: ['string', 'null'] }, deliveryNote: { type: ['string', 'null'] }, paymentMethod: { const: 'COD' }, externalOrderId: { type: 'string', maxLength: 120 }, items: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', required: ['stockItemId', 'quantity'], properties: { stockItemId: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } } } } } },
      RegisterCustomer: { type: 'object', required: ['name', 'email', 'phone', 'password'], properties: { name: { type: 'string', minLength: 2 }, email: { type: 'string', format: 'email' }, phone: { type: 'string' }, password: { type: 'string', format: 'password', minLength: 10 } } },
      Address: { type: 'object', required: ['addressLine', 'district'], properties: { label: { type: ['string', 'null'] }, addressLine: { type: 'string', minLength: 3 }, district: { type: 'string' }, upazila: { type: ['string', 'null'] }, postCode: { type: ['string', 'null'] }, isDefault: { type: 'boolean' } } },
    },
  },
} as const;
