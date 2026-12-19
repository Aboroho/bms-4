import { describe, expect, it } from 'vitest';
import { ECOMMERCE_OPENAPI } from '@/features/ecommerce/server/openapi';
import { getEcommercePlaygroundRoutes } from '@/features/ecommerce/domain/playground-catalog';

describe('Ecommerce OpenAPI-driven playground catalog', () => {
  it('includes every documented path and HTTP operation exactly once', () => {
    const documented = Object.entries(ECOMMERCE_OPENAPI.paths).flatMap(([path, operations]) =>
      Object.keys(operations).filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method)).map((method) => `${method.toUpperCase()} ${path}`));
    const catalog = getEcommercePlaygroundRoutes().map((route) => route.id);
    expect(catalog).toEqual(expect.arrayContaining(documented));
    expect(catalog).toHaveLength(documented.length);
    expect(new Set(catalog).size).toBe(catalog.length);
    const routes = getEcommercePlaygroundRoutes();
    for (const route of routes) {
      expect(route.path).not.toMatch(/^\//);
      expect(route.path.split('?')[0]).not.toContain('{');
    }
    expect(routes.find((route) => route.id === 'GET /payments/bkash/callback')?.requiresConfirmation).toBe(true);
  });

  it('documents a response schema and common error envelope for every operation', () => {
    const paths = ECOMMERCE_OPENAPI.paths as unknown as Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }>; headers?: Record<string, unknown> }> }>>;
    for (const [path, operations] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const responses = operation.responses;
        expect(responses?.default?.content?.['application/json']?.schema, `${method.toUpperCase()} ${path} default error schema`).toEqual({ $ref: '#/components/schemas/ErrorEnvelope' });
        expect(responses && Object.keys(responses).some((status) => status.startsWith('2')), `${method.toUpperCase()} ${path} success response`).toBe(true);
        for (const [status, response] of Object.entries(responses ?? {})) {
          if (response.content) {
            for (const [mediaType, media] of Object.entries(response.content)) {
              expect(media.schema, `${method.toUpperCase()} ${path} ${status} ${mediaType}`).toBeDefined();
            }
          }
        }
      }
    }
  });

  it('provides editable example request bodies for every operation that declares JSON input', () => {
    const routes = getEcommercePlaygroundRoutes();
    for (const route of routes) {
      const operation = (ECOMMERCE_OPENAPI.paths as Record<string, Record<string, { requestBody?: unknown }>>)[route.template]?.[route.method.toLowerCase()];
      if (operation?.requestBody) {
        expect(route.body, route.id).not.toBe('');
        expect(() => JSON.parse(route.body)).not.toThrow();
      }
    }
  });
});
