/**
 * The canonical OpenAPI 3.1 document for the public Ecommerce API.
 *
 * The document is **generated from the route contract** in `./api-routes`, not
 * hand-maintained. That means:
 *
 *   • an operation that is not implemented cannot appear here, and
 *   • an implemented public operation cannot be missing here,
 * because the same declaration drives the dispatcher, the playground catalog
 * and the consumer-facing API reference. Do not add a path directly to this
 * file — add it to `ECOMMERCE_API_OPERATIONS` instead.
 *
 * It is served unauthenticated at `GET /api/ecommerce/v1/openapi.json`.
 */
import {
  ECOMMERCE_API_OPERATIONS,
  ECOMMERCE_API_VERSION,
  ECOMMERCE_COMMON_ERRORS,
  ECOMMERCE_OPENAPI_VERSION,
  type EcommerceAuthKind,
  type EcommerceOperation,
  type EcommerceRequestField,
} from './api-routes';

type JsonObject = Record<string, unknown>;

/** Security requirement objects, one per auth kind, referencing the schemes below. */
function securityFor(auth: EcommerceAuthKind): JsonObject[] {
  switch (auth) {
    case 'none': return [];
    case 'provider': return [];
    case 'feedToken': return [{ feedToken: [] }, { feedTokenHeader: [] }];
    case 'publicTracking': return [{ bearerAuth: [] }, { publicTrackingKey: [] }];
    case 'apiKeyCustomer': return [{ bearerAuth: [], customerSession: [] }];
    case 'apiKey': return [{ bearerAuth: [] }];
  }
}

/** OpenAPI description of how a request authenticates, in the operation body. */
const AUTH_DESCRIPTION: Record<EcommerceAuthKind, string> = {
  none: 'No authentication. This operation returns only public contract information.',
  apiKey: 'Authentication: a site-bound API key sent as `Authorization: Bearer ec_live_…`. The site is resolved from the key itself — a `siteId` in the request is never used.',
  apiKeyCustomer: 'Authentication: a site-bound API key (`Authorization: Bearer ec_live_…`) **and** a customer session token (`X-Ecommerce-Customer-Token`). The resource is always resolved from the customer session, so another customer’s identifiers cannot be used.',
  publicTracking: 'Authentication: either a site-bound API key or the publishable browser tracking key (`X-Ecommerce-Public-Tracking-Key`). The browser key is origin-checked against the configured storefront and is restricted to non-Purchase browser events.',
  feedToken: 'Authentication: the dedicated Meta feed token (`ec_feed_…`) in the `token` query parameter or the `X-Ecommerce-Feed-Token` header. API keys are not accepted here.',
  provider: 'Authentication: **provider callback**. Not called by a storefront. Guarded by the per-payment callback state and, for bKash, the provider signature, and always verified server-side against the provider before anything is recorded. Browser-supplied parameters alone can never settle an order.',
};

/** Human-readable scope requirement, rendered into the operation description. */
function scopeSentence(operation: EcommerceOperation): string {
  if (!operation.scopes.length) {
    return operation.auth === 'provider'
      ? 'Scopes: none — this endpoint uses provider-specific verification instead of API-key scopes.'
      : 'Scopes: none required.';
  }
  const list = operation.scopes.map((scope) => `\`${scope}\``).join(' + ');
  return `Required API-key scopes: ${list}.`;
}

/** Path parameters declared by the operation's template. */
function pathParameters(operation: EcommerceOperation): JsonObject[] {
  const names = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  return names.map((name) => ({
    name,
    in: 'path',
    required: true,
    description: PATH_PARAMETER_DESCRIPTIONS[name] ?? `The ${name} of the resource.`,
    schema: { type: 'string', minLength: 1, maxLength: 60 },
    example: PATH_PARAMETER_EXAMPLES[name] ?? undefined,
  }));
}

const PATH_PARAMETER_DESCRIPTIONS: Record<string, string> = {
  productId: 'A published product id, or its slug.',
  cartId: 'The cart id returned when the cart was created.',
  orderId: 'The order id. Must belong to the authenticated customer on this site.',
  orderCode: 'The order code shown to the customer, e.g. ORD-001042.',
  addressId: 'The saved address id. Must belong to the authenticated customer.',
  slug: 'The page slug, lowercase letters, digits and hyphens.',
};
const PATH_PARAMETER_EXAMPLES: Record<string, string> = {
  productId: 'leather-tote',
  cartId: 'cart_1',
  orderId: 'ord_1',
  orderCode: 'ORD-001042',
  addressId: 'addr_1',
  slug: 'about-us',
};

/** Required request headers beyond authentication. */
function headerParameters(operation: EcommerceOperation): JsonObject[] {
  const headers: JsonObject[] = [];
  if (operation.idempotencyKey) {
    headers.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      description: 'Your own unique key for this attempt, 8–120 characters. Replaying the same key with the same body returns the original result; reusing it with a different body is a 409 conflict.',
      schema: { type: 'string', minLength: 8, maxLength: 120 },
      example: 'web-cart-2026-00001',
    });
  }
  if (operation.originChecked) {
    headers.push({
      name: 'Origin',
      in: 'header',
      required: operation.auth === 'publicTracking',
      description: 'The storefront origin. Required and verified against the site’s configured storefront URL when the publishable browser tracking key is used.',
      schema: { type: 'string', format: 'uri' },
      example: 'https://shop.example.com',
    });
  }
  return headers;
}

/** JSON schema for a declared request body, built from the same field list the docs use. */
function requestSchema(fields: EcommerceRequestField[]): JsonObject {
  const properties: JsonObject = {};
  const required: string[] = [];
  for (const field of fields) {
    const schema: JsonObject = {
      type: field.type === 'integer' ? 'integer' : field.type === 'number' ? 'number' : field.type,
      description: field.description,
      ...(field.constraints ?? {}),
    };
    if (field.type === 'array') schema.items = { type: 'object', additionalProperties: true };
    if (field.type === 'object') schema.additionalProperties = true;
    if (field.type === 'string' && field.name.toLowerCase().includes('password')) schema.format = 'password';
    properties[field.name] = schema;
    if (field.required) required.push(field.name);
  }
  return {
    type: 'object',
    required,
    additionalProperties: false,
    properties,
  };
}

/** A realistic request body example built from the same declarations. */
export function requestBodyExample(operation: EcommerceOperation): unknown {
  if (!operation.body) return undefined;
  const example: JsonObject = {};
  for (const field of operation.body.fields) {
    if (field.required) example[field.name] = field.example;
  }
  return example;
}

/** The complete request template including optional fields, used by the playground. */
export function requestBodyTemplate(operation: EcommerceOperation): unknown {
  if (!operation.body) return undefined;
  const example: JsonObject = {};
  for (const field of operation.body.fields) example[field.name] = field.example;
  return example;
}

function errorResponse(status: number, code: string, when: string): JsonObject {
  return {
    description: `${code} — ${when}`,
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorEnvelope' },
        example: { ok: false, error: { code, message: when } },
      },
    },
  };
}

/** The OpenAPI operation object for one declared operation. */
function operationObject(operation: EcommerceOperation): JsonObject {
  const description = [
    operation.description,
    '',
    AUTH_DESCRIPTION[operation.auth],
    scopeSentence(operation),
    operation.customerOwnsResource ? 'Ownership: the resource must belong to the authenticated caller; anything else answers 404.' : '',
    operation.rateLimit ? `Rate limit: \`${operation.rateLimit}\`. Exceeding it returns 429 RATE_LIMITED.` : '',
    operation.idempotencyKey ? 'Idempotency: the `Idempotency-Key` header is required and scoped to this site.' : '',
    operation.unavailableWithTestCredential ? 'Playground: unavailable with a temporary test credential.' : '',
  ].filter(Boolean).join('\n\n');

  const parameters = [
    ...pathParameters(operation),
    ...(operation.query ?? []).map((query) => ({
      name: query.name,
      in: 'query',
      required: query.required,
      description: query.description,
      schema: query.schema,
      ...(query.example ? { example: query.example } : {}),
    })),
    ...headerParameters(operation),
  ];

  const responses: JsonObject = {
    [String(operation.response.successStatus)]: {
      description: operation.response.description,
      content: {
        [operation.path === '/feeds/meta' ? 'text/csv' : 'application/json']: {
          schema: operation.path === '/feeds/meta'
            ? { type: 'string' }
            : { $ref: '#/components/schemas/SuccessEnvelope' },
          example: operation.response.example,
        },
      },
    },
  };
  // Merge operation-specific errors over the common set, one entry per status.
  const byStatus = new Map<number, { code: string; when: string }>();
  if (operation.auth !== 'none' && operation.auth !== 'provider') {
    for (const error of ECOMMERCE_COMMON_ERRORS) {
      if (error.status === 429 && !operation.rateLimit) continue;
      byStatus.set(error.status, { code: error.code, when: error.when });
    }
  }
  for (const error of operation.errors) byStatus.set(error.status, { code: error.code, when: error.when });
  for (const [status, error] of [...byStatus.entries()].sort((a, b) => a[0] - b[0])) {
    responses[String(status)] = errorResponse(status, error.code, error.when);
  }
  responses.default = {
    description: 'Any other error. Every error uses the same envelope; internal details are never included.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
  };

  const object: JsonObject = {
    operationId: operation.id.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, ''),
    tags: [operation.group],
    summary: operation.summary,
    description,
    security: securityFor(operation.auth),
    responses,
    'x-auth-kind': operation.auth,
    'x-required-scopes': operation.scopes,
    'x-site-resolution': operation.siteResolution,
    'x-state-changing': operation.stateChanging,
    'x-customer-owns-resource': operation.customerOwnsResource,
    'x-visibility': operation.visibility,
    'x-executable-in-playground': operation.visibility !== 'internal',
  };
  if (parameters.length) object.parameters = parameters;
  if (operation.body) {
    object.requestBody = {
      required: true,
      description: operation.body.description,
      content: {
        'application/json': {
          schema: requestSchema(operation.body.fields),
          example: requestBodyExample(operation),
        },
      },
    };
  }
  if (operation.deprecated) object.deprecated = true;
  if (operation.requiresConfirmation) object['x-requires-confirmation'] = true;
  if (operation.unavailableWithTestCredential) object['x-unavailable-with-test-credential'] = true;
  if (operation.originChecked) object['x-origin-checked'] = true;
  if (operation.rateLimit) object['x-rate-limit'] = operation.rateLimit;
  return object;
}

function buildPaths(): Record<string, Record<string, JsonObject>> {
  const paths: Record<string, Record<string, JsonObject>> = {};
  for (const operation of ECOMMERCE_API_OPERATIONS) {
    if (operation.visibility === 'internal') continue; // never part of the public contract
    const path = paths[operation.path] ?? {};
    path[operation.method.toLowerCase()] = operationObject(operation);
    paths[operation.path] = path;
  }
  return paths;
}

/** Tags, in documentation order. */
function buildTags(): JsonObject[] {
  const names: string[] = [];
  for (const operation of ECOMMERCE_API_OPERATIONS) {
    if (operation.visibility === 'internal') continue;
    if (!names.includes(operation.group)) names.push(operation.group);
  }
  return names.map((name) => ({ name }));
}

export type EcommerceOpenApiDocument = {
  openapi: string;
  info: JsonObject;
  servers: JsonObject[];
  security: JsonObject[];
  tags: JsonObject[];
  paths: Record<string, Record<string, JsonObject>>;
  components: {
    securitySchemes: Record<string, JsonObject>;
    schemas: Record<string, JsonObject>;
  };
};

export const ECOMMERCE_OPENAPI: EcommerceOpenApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'BMS Ecommerce API',
    version: ECOMMERCE_OPENAPI_VERSION,
    summary: 'Site-scoped storefront API for a BMS-managed Ecommerce site.',
    description: [
      'Every request is scoped to exactly one Ecommerce site. The site is resolved from the credential itself — an API key, a feed token or a public tracking key — and never from a `siteId` supplied by the caller.',
      '',
      '**Scopes.** API keys carry `read`, `write` and/or `customer`. Each operation lists the scopes it requires in its description and in `x-required-scopes`.',
      '',
      '**Availability.** `available` is the sum of the `AVAILABLE` stock bucket across the site’s active associated stores. Store identities, per-store balances, booked stock, costs, suppliers and internal order statuses are never returned.',
      '',
      '**Orders.** New orders are always created in the site’s configured order-creation store. The request cannot select a store. Internal `PRE_ORDER` is reported to customers as `PROCESSING`.',
      '',
      '**Provider callbacks.** The bKash and SSLCommerz callback and IPN paths are provider-driven. They are listed for completeness and are guarded by per-payment state plus server-side provider verification, not by API-key authentication. A storefront never calls them directly.',
      '',
      '**Removed operations.** `GET /reviews/eligibility/{productId}` and `POST /catalog/ratings` are not part of this API and are not served.',
    ].join('\n'),
    license: { name: 'Proprietary' },
  },
  servers: [{ url: '/api/ecommerce/v1', description: 'Ecommerce API v1' }],
  security: [{ bearerAuth: [] }],
  tags: buildTags(),
  paths: buildPaths(),
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'ec_live_… | ec_test_…',
        description: 'A site-bound Ecommerce API credential. The site is resolved from the credential; credentials from one site can never read another site’s data. Revoked and expired credentials are rejected.',
      },
      customerSession: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Ecommerce-Customer-Token',
        description: 'A customer session token issued by `POST /customers/register` or `POST /customers/login`. Site-scoped, valid for 30 days, revoked on logout and on password change.',
      },
      cartToken: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Ecommerce-Cart-Token',
        description: 'The one-time token issued when a cart was created. Required for every read or write of that cart.',
      },
      wishlistToken: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Ecommerce-Wishlist-Token',
        description: 'The opaque token issued when a guest wishlist was created. Alternative to a customer session for wishlist endpoints.',
      },
      publicTrackingKey: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Ecommerce-Public-Tracking-Key',
        description: 'A publishable browser key (`ec_track_…`). Origin-checked against the configured storefront and restricted to non-Purchase browser events. Not a secret, but rotate it if abused.',
      },
      feedToken: {
        type: 'apiKey',
        in: 'query',
        name: 'token',
        description: 'The dedicated Meta feed token (`ec_feed_…`). The same token may be sent as the `X-Ecommerce-Feed-Token` header instead.',
      },
      feedTokenHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Ecommerce-Feed-Token',
        description: 'Header form of the Meta feed token.',
      },
    },
    schemas: {
      SuccessEnvelope: {
        type: 'object',
        required: ['ok', 'data'],
        properties: {
          ok: { type: 'boolean', const: true },
          data: { type: 'object', additionalProperties: true, description: 'The operation-specific payload, described in the operation’s success response example. Values are scoped to the credential’s site.' },
        },
        description: 'Every successful JSON response uses this envelope.',
      },
      ErrorEnvelope: {
        type: 'object',
        required: ['ok', 'error'],
        properties: {
          ok: { type: 'boolean', const: false },
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', description: 'A stable, machine-readable error code.' },
              message: { type: 'string', description: 'A safe, human-readable explanation. Internal details are never included.' },
              fieldErrors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, description: 'Present on 422 VALIDATION errors, keyed by field path.' },
              details: { description: 'Optional additional context for the error, when one applies.' },
            },
          },
        },
        description: 'Every error response uses this envelope, whatever the status code.',
      },
      Pagination: {
        type: 'object',
        required: ['page', 'pageSize', 'total', 'totalPages'],
        properties: {
          page: { type: 'integer', minimum: 1 },
          pageSize: { type: 'integer', minimum: 1 },
          total: { type: 'integer', minimum: 0 },
          totalPages: { type: 'integer', minimum: 1 },
        },
        description: 'Pagination metadata returned by every paginated list.',
      },
      Money: {
        type: 'string',
        pattern: '^\\d{1,10}(\\.\\d{1,2})?$',
        description: 'A BDT amount as a decimal string with exactly two decimal places, e.g. "1450.00". Never a floating-point number.',
      },
      CartItem: {
        type: 'object',
        additionalProperties: false,
        required: ['stockItemId', 'quantity'],
        properties: {
          stockItemId: { type: 'string', description: 'The variant id from `GET /catalog/products`.', example: 'si_1' },
          quantity: { type: 'integer', minimum: 1, maximum: 999, example: 2 },
        },
      },
      Address: {
        type: 'object',
        required: ['addressLine', 'district'],
        properties: {
          id: { type: ['string', 'null'], description: 'Present on saved addresses.' },
          label: { type: ['string', 'null'], description: 'A label such as Home or Office.' },
          addressLine: { type: 'string', minLength: 3 },
          district: { type: 'string', description: 'Bangladesh district. Must match `GET /locations`.' },
          upazila: { type: ['string', 'null'] },
          postCode: { type: ['string', 'null'] },
          isDefault: { type: 'boolean' },
        },
      },
      Customer: {
        type: 'object',
        required: ['id', 'name', 'email', 'phone'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          email: { type: ['string', 'null'] },
          phone: { type: ['string', 'null'] },
          altPhone: { type: ['string', 'null'] },
          addresses: { type: 'array', items: { $ref: '#/components/schemas/Address' } },
        },
        description: 'The customer profile. The password hash is never returned.',
      },
      PaymentCallbackResult: {
        type: 'object',
        required: ['paymentId', 'status'],
        properties: {
          paymentId: { type: 'string' },
          status: { type: 'string', enum: ['paid', 'pending', 'failed', 'cancelled', 'review'], description: 'Non-sensitive payment state. `review` means the provider result could not be reconciled and a staff member must check it.' },
        },
        description: 'Returned by a provider callback when no safe storefront redirect could be constructed.',
      },
      CatalogueProduct: {
        type: 'object',
        description: 'A site-published product. Amounts are decimal strings; availability is live and never cached.',
        required: ['id', 'title', 'slug', 'variants'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          slug: { type: 'string' },
          shortDescription: { type: ['string', 'null'] },
          description: { type: ['string', 'null'] },
          longDescription: { type: ['string', 'null'] },
          descriptionHtml: { type: ['string', 'null'], description: 'Server-rendered, allowlist-sanitized HTML. Render this rather than raw user HTML. Managed <img> sources inside it are rewritten to stable public media URLs for published images; unpublished managed images are removed; external images pass through.' },
          imageUrl: { type: ['string', 'null'], description: 'The explicit primary image. Never auto-derived from the gallery. Managed library images are served as stable public media URLs (https://<public-host>/media/public/<assetId>) when the asset is published; unpublished (private) or unresolvable managed images are null — authenticated BMS URLs are never exposed here.' },
          productDimensions: { type: 'object', description: 'Customer-facing dimensions, distinct from the shipping package dimensions.', properties: { lengthMm: { type: ['integer', 'null'] }, widthMm: { type: ['integer', 'null'] }, heightMm: { type: ['integer', 'null'] }, capacityMl: { type: ['integer', 'null'] }, strapDropMm: { type: ['integer', 'null'] } } },
          countryOfOrigin: { type: ['string', 'null'] },
          warranty: { type: ['object', 'null'], properties: { months: { type: ['integer', 'null'] }, details: { type: ['string', 'null'] } } },
          sizeGuide: { type: ['object', 'null'], description: 'Informational size chart — product override, else the category guide.', properties: { source: { type: 'string', enum: ['PRODUCT', 'CATEGORY'] }, title: { type: ['string', 'null'] }, notes: { type: ['string', 'null'] } } },
          productAttributes: { type: 'array', description: 'Structured category attributes, distinct from variant attributes and free-form specifications.', items: { type: 'object', required: ['name', 'value', 'isFilterable'], properties: { name: { type: 'string' }, value: { type: 'string' }, isFilterable: { type: 'boolean' } } } },
          images: { type: 'array', description: 'Gallery in stored order. Gallery entries whose managed image is not publicly published are omitted (relative order of the rest is preserved); external https images pass through.', items: { type: 'object', required: ['url', 'position'], properties: { url: { type: 'string', description: 'Public media URL for published managed images; unchanged external URL otherwise.' }, alt: { type: ['string', 'null'] }, position: { type: 'integer' } } } },
          category: { type: 'string' },
          categorySlug: { type: ['string', 'null'] },
          brand: { type: ['string', 'null'] },
          brandSlug: { type: ['string', 'null'] },
          featured: { type: 'boolean' },
          seo: { type: 'object', properties: { title: { type: ['string', 'null'] }, description: { type: ['string', 'null'] } } },
          social: { type: 'object', properties: { title: { type: ['string', 'null'] }, description: { type: ['string', 'null'] }, image: { type: ['string', 'null'], description: 'Resolved like imageUrl: stable public URL for published managed images, otherwise null.' } } },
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
                price: { type: 'string', description: 'Effective pay price (the discount when one applies).' },
                listPrice: { type: 'string' },
                sellingPrice: { type: 'string' },
                discountPrice: { type: ['string', 'null'] },
                onSale: { type: 'boolean' },
                imageUrl: { type: ['string', 'null'], description: 'Per-variant effective image with the same public-media resolution as imageUrl (stock item image, else the product primary).' },
                attributes: { type: 'array', items: { type: 'object', required: ['attributeId', 'attribute', 'valueId', 'value'], properties: { attributeId: { type: 'string' }, attribute: { type: 'string' }, attributeSlug: { type: 'string' }, valueId: { type: 'string' }, value: { type: 'string' } } } },
                available: { type: 'integer', description: 'Sum of AVAILABLE across the site’s active stores.' },
                inStock: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
  },
};

export const ECOMMERCE_API_INFO = {
  version: ECOMMERCE_API_VERSION,
  serverPath: '/api/ecommerce/v1',
};
