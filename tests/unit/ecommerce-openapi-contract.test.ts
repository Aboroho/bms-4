import { describe, expect, it } from 'vitest';
import {
  ECOMMERCE_API_OPERATIONS,
  ECOMMERCE_OPENAPI,
  declaredEcommerceRoutes,
  documentedEcommerceOperations,
  findEcommerceOperation,
  getEcommercePlaygroundRoutes,
  internalEcommerceOperations,
  operationPathTemplates,
  playgroundRouteMatchesPath,
  resolveEcommerceOperation,
  type EcommerceOperation,
} from '@/features/ecommerce/shared';

/**
 * The OpenAPI contract is the single source of truth for the public Ecommerce
 * API. These tests pin the invariants that make that claim true:
 *
 *  - the contract, the generated OpenAPI document and the playground catalog all
 *    describe the same set of operations;
 *  - every declared operation resolves through the dispatcher's own resolver,
 *    so the contract never claims an endpoint that is not implemented;
 *  - removed endpoints are absent from all three surfaces and resolve to null;
 *  - every operation carries the security metadata the API reference publishes.
 *
 * Real request/response behaviour against PostgreSQL is covered separately by
 * `tests/integration/ecommerce-api-security.test.ts`.
 */

const REMOVED_OPERATIONS = ['GET /reviews/eligibility/{productId}', 'POST /catalog/ratings'];

describe('Ecommerce route contract ↔ dispatcher resolution', () => {
  it('declares a unique id, method and path for every operation', () => {
    const ids = ECOMMERCE_API_OPERATIONS.map((operation) => operation.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const operation of ECOMMERCE_API_OPERATIONS) {
      expect(operation.id).toBe(`${operation.method} ${operation.path}`);
      expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).toContain(operation.method);
      expect(operation.path.startsWith('/')).toBe(true);
      expect(operation.path.endsWith('/')).toBe(false);
      expect(operation.match.segments.length).toBeGreaterThan(0);
    }
  });

  it('resolves every declared operation through the dispatcher resolver', () => {
    // Substitute a concrete value for each path parameter so the resolver is
    // exercised exactly as a real request would exercise it.
    const concrete = (operation: EcommerceOperation) => operation.match.segments
      .map((segment) => ('literal' in segment ? segment.literal : segment.example))
      .join('/');
    for (const operation of ECOMMERCE_API_OPERATIONS) {
      const resolved = resolveEcommerceOperation(operation.method, concrete(operation));
      expect(resolved, `${operation.id} must resolve`).not.toBeNull();
      expect(resolved?.operation.id).toBe(operation.id);
    }
  });

  it('resolves declared aliases to the same operation', () => {
    const aliases: Array<[string, string, string]> = [
      ['GET', 'config', 'GET /site'],
      ['POST', 'checkout', 'POST /orders'],
      ['POST', 'checkout/quote', 'POST /cart/quote'],
    ];
    for (const [method, path, expectedId] of aliases) {
      expect(resolveEcommerceOperation(method, path)?.operation.id, `${method} ${path}`).toBe(expectedId);
    }
  });

  it('rejects methods that are not declared for a known path', () => {
    expect(resolveEcommerceOperation('DELETE', 'catalog/products')).toBeNull();
    expect(resolveEcommerceOperation('POST', 'site')).toBeNull();
    expect(resolveEcommerceOperation('PATCH', 'orders')).toBeNull();
  });

  it('returns null for unknown and removed paths', () => {
    for (const path of [
      'reviews/eligibility/prod_1',
      'catalog/ratings',
      'definitely/not/a/route',
      'catalog/products/../../etc/passwd',
      '',
    ]) {
      expect(resolveEcommerceOperation('GET', path), path).toBeNull();
      expect(resolveEcommerceOperation('POST', path), path).toBeNull();
    }
  });

  it('never declares the removed operations', () => {
    for (const id of REMOVED_OPERATIONS) {
      expect(findEcommerceOperation(id), `${id} must not exist`).toBeUndefined();
    }
    const declared = declaredEcommerceRoutes();
    expect(declared).not.toContain('GET /reviews/eligibility/{productId}');
    expect(declared).not.toContain('POST /catalog/ratings');
    expect(declared.some((route) => route.includes('reviews/eligibility'))).toBe(false);
    expect(declared.some((route) => route.includes('catalog/ratings'))).toBe(false);
  });

  it('declares more route templates than operations only because of aliases', () => {
    const declared = declaredEcommerceRoutes();
    expect(declared.length).toBeGreaterThanOrEqual(ECOMMERCE_API_OPERATIONS.length);
    expect(new Set(declared).size).toBe(declared.length);
  });
});

describe('Ecommerce OpenAPI document', () => {
  const documentedPaths = Object.entries(ECOMMERCE_OPENAPI.paths);

  it('describes every documented operation exactly once', () => {
    const fromDocument = documentedPaths.flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`));
    const fromContract = documentedEcommerceOperations().map((operation) => `${operation.method} ${operation.path}`);
    expect(new Set(fromDocument)).toEqual(new Set(fromContract));
    expect(fromDocument.length).toBe(fromContract.length);
  });

  it('excludes internal operations from the public document', () => {
    for (const operation of internalEcommerceOperations()) {
      expect(ECOMMERCE_OPENAPI.paths[operation.path]?.[operation.method.toLowerCase()], `${operation.id} must not be public`).toBeUndefined();
    }
  });

  it('does not document the removed endpoints', () => {
    const allPaths = Object.keys(ECOMMERCE_OPENAPI.paths);
    expect(allPaths.some((path) => path.includes('reviews/eligibility'))).toBe(false);
    expect(allPaths.some((path) => path.includes('catalog/ratings'))).toBe(false);
  });

  it('declares a security model, scopes and error responses for every operation', () => {
    for (const operation of ECOMMERCE_API_OPERATIONS) {
      expect(['apiKey', 'apiKeyCustomer', 'publicTracking', 'feedToken', 'provider', 'none'], operation.id).toContain(operation.auth);
      expect(['credential', 'feedToken', 'publicTrackingKey', 'paymentState', 'none'], operation.id).toContain(operation.siteResolution);
      expect(['public', 'provider', 'internal'], operation.id).toContain(operation.visibility);
      expect(typeof operation.stateChanging, operation.id).toBe('boolean');
      expect(typeof operation.customerOwnsResource, operation.id).toBe('boolean');
      expect(Array.isArray(operation.scopes), operation.id).toBe(true);
      if (operation.auth === 'apiKey' || operation.auth === 'apiKeyCustomer') {
        expect(operation.scopes.length, `${operation.id} must declare at least one scope`).toBeGreaterThan(0);
        expect(operation.scopes.every((scope) => ['read', 'write', 'customer'].includes(scope)), `${operation.id} declares an unknown scope`).toBe(true);
        // A read-only operation needs exactly `read`. A state-changing one needs
        // `write` and/or `customer` — customer-account operations are authorised by
        // the customer scope rather than the storefront write scope.
        if (operation.stateChanging) {
          expect(operation.scopes.some((scope) => scope === 'write' || scope === 'customer'), `${operation.id} must require write or customer`).toBe(true);
        } else {
          // A read may additionally need `customer` — that is how "this shopper's
          // own orders" is expressed — but it must never need `write`.
          expect(operation.scopes, `${operation.id} must not require write`).not.toContain('write');
          if (operation.auth === 'apiKeyCustomer') expect(operation.scopes, `${operation.id} must require customer`).toContain('customer');
        }
      }
      expect(operation.response.description.length, operation.id).toBeGreaterThan(10);
      expect(operation.errors.length, `${operation.id} must document its errors`).toBeGreaterThan(0);
    }
  });

  it('publishes an OpenAPI 3.1 document with reusable schemas', () => {
    expect(ECOMMERCE_OPENAPI.openapi.startsWith('3.1')).toBe(true);
    expect(ECOMMERCE_OPENAPI.info.title).toBeTruthy();
    expect(ECOMMERCE_OPENAPI.info.version).toBeTruthy();
    expect(Object.keys(ECOMMERCE_OPENAPI.components.securitySchemes).length).toBeGreaterThan(0);
    for (const schema of ['SuccessEnvelope', 'ErrorEnvelope', 'Pagination', 'Money', 'CartItem', 'Address', 'Customer', 'CatalogueProduct']) {
      expect(ECOMMERCE_OPENAPI.components.schemas[schema], `schema ${schema}`).toBeDefined();
    }
  });

  it('gives every documented operation a success response and the shared error envelope', () => {
    for (const [path, methods] of documentedPaths) {
      for (const [method, operation] of Object.entries(methods)) {
        const responses = (operation as { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }).responses;
        expect(responses, `${method.toUpperCase()} ${path}`).toBeDefined();
        expect(responses && Object.keys(responses).some((status) => status.startsWith('2')), `${method.toUpperCase()} ${path} success response`).toBe(true);
        expect(responses?.default?.content?.['application/json']?.schema, `${method.toUpperCase()} ${path} error envelope`).toEqual({ $ref: '#/components/schemas/ErrorEnvelope' });
      }
    }
  });

  it('marks provider callbacks with provider-specific verification metadata', () => {
    const callbacks = ECOMMERCE_API_OPERATIONS.filter((operation) => operation.auth === 'provider');
    expect(callbacks.length).toBeGreaterThanOrEqual(3);
    for (const callback of callbacks) {
      expect(callback.visibility, callback.id).toBe('provider');
      expect(callback.siteResolution, callback.id).toBe('paymentState');
      expect(callback.stateChanging, callback.id).toBe(true);
      expect(callback.description.toLowerCase(), `${callback.id} must explain its verification`).toMatch(/verif|signature|state|provider/);
    }
  });
});

describe('Ecommerce playground catalog', () => {
  const routes = getEcommercePlaygroundRoutes();

  it('derives entirely from the canonical contract', () => {
    const expected = ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility !== 'internal');
    expect(routes.map((route) => route.id).sort()).toEqual(expected.map((operation) => operation.id).sort());
    expect(new Set(routes.map((route) => route.id)).size).toBe(routes.length);
  });

  it('never offers internal or removed operations', () => {
    const ids = routes.map((route) => route.id);
    for (const operation of internalEcommerceOperations()) expect(ids).not.toContain(operation.id);
    for (const removed of REMOVED_OPERATIONS) expect(ids).not.toContain(removed);
  });

  it('uses relative concrete paths and never exposes a templated or absolute path', () => {
    for (const route of routes) {
      expect(route.path.startsWith('/'), route.id).toBe(false);
      expect(route.path.includes('{'), `${route.id} path must be concrete`).toBe(false);
      expect(route.path, route.id).not.toContain('://');
      expect(route.path, route.id).not.toContain('..');
    }
  });

  it('carries the auth, scope and safety metadata the console displays', () => {
    for (const route of routes) {
      expect(['apiKey', 'apiKeyCustomer', 'publicTracking', 'feedToken', 'provider', 'none'], route.id).toContain(route.auth);
      expect(Array.isArray(route.scopes), route.id).toBe(true);
      expect(typeof route.stateChanging, route.id).toBe('boolean');
      expect(typeof route.requiresConfirmation, route.id).toBe('boolean');
      expect(typeof route.unavailableWithTestCredential, route.id).toBe('boolean');
      expect(typeof route.requiresIdempotencyKey, route.id).toBe('boolean');
      expect(route.responseDescription.length, route.id).toBeGreaterThan(0);
      expect(typeof route.successStatus, route.id).toBe('number');
    }
  });

  it('requires confirmation for state-changing and provider operations', () => {
    for (const route of routes) {
      if (route.method !== 'GET' || route.auth === 'provider') {
        expect(route.requiresConfirmation, `${route.id} must require confirmation`).toBe(true);
      }
    }
  });

  it('marks online payment initiation and analytics delivery unavailable with a test credential', () => {
    for (const id of ['POST /payments/bkash', 'POST /payments/sslcommerz', 'POST /tracking/events']) {
      const route = routes.find((entry) => entry.id === id);
      expect(route, `${id} must be present`).toBeDefined();
      expect(route?.unavailableWithTestCredential, `${id} must be unavailable with a test credential`).toBe(true);
    }
  });

  it('produces a parseable request template for every operation that takes a body', () => {
    for (const route of routes) {
      const operation = findEcommerceOperation(route.id);
      if (operation?.body?.fields?.length) {
        expect(route.body, route.id).not.toBe('');
        expect(() => JSON.parse(route.body), `${route.id} body must be valid JSON`).not.toThrow();
      }
    }
  });

  it('matches concrete request paths back to their route', () => {
    const productRoute = routes.find((route) => route.id === 'GET /catalog/products/{productId}');
    expect(productRoute).toBeDefined();
    expect(playgroundRouteMatchesPath(productRoute!, 'catalog/products/leather-tote')).toBe(true);
    expect(playgroundRouteMatchesPath(productRoute!, 'catalog/products/')).toBe(false);
    expect(playgroundRouteMatchesPath(productRoute!, 'orders/order_1')).toBe(false);
  });

  it('declares the same accepted paths the dispatcher resolves', () => {
    for (const route of routes) {
      for (const template of route.acceptedPaths ?? []) {
        const concrete = template.replace(/\{(\w+)\}/g, 'sample-id');
        const resolved = resolveEcommerceOperation(route.method, concrete);
        expect(resolved, `${route.id} alias ${template} must resolve`).not.toBeNull();
      }
    }
  });
});

describe('Ecommerce operation path templates', () => {
  it('returns the canonical path first and then any declared alias', () => {
    const site = findEcommerceOperation('GET /site');
    expect(site).toBeDefined();
    expect(operationPathTemplates(site!)[0]).toBe('/site');
    expect(operationPathTemplates(site!)).toContain('/config');
  });
});

describe('API documentation coverage', () => {
  const publicOperations = ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility !== 'internal');

  it('documents every public operation well enough to integrate from', () => {
    for (const operation of publicOperations) {
      expect(operation.summary.length, `${operation.id} summary`).toBeGreaterThan(10);
      expect(operation.description.length, `${operation.id} description`).toBeGreaterThan(20);
      expect(operation.response.description.length, `${operation.id} response description`).toBeGreaterThan(10);
      expect(operation.errors.length, `${operation.id} errors`).toBeGreaterThan(0);
      if (operation.body?.fields?.length) {
        for (const field of operation.body.fields) {
          expect(field.description.length, `${operation.id}.${field.name} description`).toBeGreaterThan(3);
        }
      }
      for (const parameter of operation.query ?? []) {
        expect(parameter.description.length, `${operation.id} query ${parameter.name}`).toBeGreaterThan(3);
      }
    }
  });

  it('publishes an error reference covering every externally observable error code', async () => {
    const { ERROR_REFERENCE } = await import('@/features/ecommerce/domain/docs/api-user-docs');
    const declared = new Set<string>();
    for (const operation of ECOMMERCE_API_OPERATIONS) for (const error of operation.errors) declared.add(error.code);
    const documented = new Set(ERROR_REFERENCE.map((entry) => entry.code));
    // Every code the contract can return is documented for consumers…
    for (const code of declared) expect(documented.has(code), `${code} must be in the error reference`).toBe(true);
    // …and nothing is documented that the API cannot return.
    for (const code of documented) expect(declared.has(code), `${code} is documented but never returned`).toBe(true);
    for (const entry of ERROR_REFERENCE) {
      expect(entry.cause.length, `${entry.code} cause`).toBeGreaterThan(10);
      expect(entry.resolution.length, `${entry.code} resolution`).toBeGreaterThan(10);
      expect(entry.retry, `${entry.code} retry guidance`).toBeTruthy();
    }
  });

  it('provides an integration guide for every required storefront scenario', async () => {
    const { INTEGRATION_GUIDES } = await import('@/features/ecommerce/domain/docs/integration-guides');
    const required = [
      'catalogue', 'product-detail', 'cart', 'checkout-totals', 'create-order',
      'registration-login', 'customer-orders', 'tracking', 'payments', 'reviews',
      'wishlist', 'tracking-events',
    ];
    const ids = INTEGRATION_GUIDES.map((guide) => guide.id);
    for (const scenario of required) expect(ids, `guide for ${scenario}`).toContain(scenario);
    for (const guide of INTEGRATION_GUIDES) {
      expect(guide.steps.length, `${guide.id} steps`).toBeGreaterThan(0);
      expect(guide.title.length, `${guide.id} title`).toBeGreaterThan(3);
    }
  });

  it('keeps the consumer and manager documentation as two separate products', async () => {
    const consumer = await import('@/features/ecommerce/domain/docs/api-user-docs');
    const manager = await import('@/features/ecommerce/domain/docs/api-manager-docs');
    // Distinct section sets — the audiences are not merged into one document.
    const consumerIds = consumer.ECOMMERCE_USER_DOC_SECTIONS.map((section) => section.id);
    const managerIds = manager.ECOMMERCE_MANAGER_DOC_SECTIONS.map((section) => section.id);
    expect(consumerIds).not.toEqual(managerIds);
    expect(manager.MANAGER_WARNINGS.length).toBeGreaterThan(0);
    // The manager guide must state explicitly what test credentials do NOT isolate.
    const playgroundNotes = manager.MANAGER_DOCS.playground.whatItIsNot.join(' ').toLowerCase();
    expect(playgroundNotes).toContain('isolated database');
    expect(playgroundNotes).toContain('sandbox');
    expect(playgroundNotes).toContain('stock');
  });
});
