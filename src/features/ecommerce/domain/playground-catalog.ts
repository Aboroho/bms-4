import { ECOMMERCE_OPENAPI } from '@/features/ecommerce/server/openapi';

export type EcommercePlaygroundMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type EcommercePlaygroundRoute = {
  id: string;
  method: EcommercePlaygroundMethod;
  path: string;
  template: string;
  tag: string;
  summary: string;
  body: string;
  requiresConfirmation: boolean;
  parameters: Array<{ name: string; in: string; required?: boolean; schema?: Record<string, unknown> }>;
};

type OpenApiNode = Record<string, unknown>;
const METHODS: readonly EcommercePlaygroundMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const PATH_EXAMPLES: Record<string, string> = {
  productId: 'sample-product-id', cartId: 'sample-cart-id', orderId: 'sample-order-id',
  orderCode: 'SAMPLE-ORDER-001', addressId: 'sample-address-id',
};

function resolveSchema(schema: OpenApiNode, depth: number): OpenApiNode {
  if (depth > 8) return {};
  const ref = schema.$ref;
  if (typeof ref !== 'string' || !ref.startsWith('#/components/schemas/')) return schema;
  const name = ref.slice('#/components/schemas/'.length);
  const components = ECOMMERCE_OPENAPI.components as unknown as OpenApiNode;
  const schemas = components.schemas as OpenApiNode;
  const resolved = schemas[name];
  return resolved && typeof resolved === 'object' ? resolveSchema(resolved as OpenApiNode, depth + 1) : {};
}

function exampleFor(schemaInput: unknown, depth = 0): unknown {
  if (depth > 8 || !schemaInput || typeof schemaInput !== 'object') return {};
  const schema = resolveSchema(schemaInput as OpenApiNode, depth);
  if ('const' in schema) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type.find((entry) => entry !== 'null') : schema.type;
  if (type === 'object' || schema.properties) {
    const properties = (schema.properties && typeof schema.properties === 'object' ? schema.properties : {}) as OpenApiNode;
    const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string') : Object.keys(properties);
    return Object.fromEntries(required.filter((key) => key in properties).map((key) => [key, exampleFor(properties[key], depth + 1)]));
  }
  if (type === 'array') return [exampleFor(schema.items, depth + 1)];
  if (type === 'boolean') return false;
  if (type === 'integer' || type === 'number') return typeof schema.minimum === 'number' ? schema.minimum : 1;
  if (type === 'string') {
    if (schema.format === 'email') return 'customer@example.test';
    if (schema.format === 'password') return 'ChangeThisPassword123';
    if (schema.format === 'uri') return 'https://shop.example.test/checkout/complete';
    const name = String(schema.title ?? schema.description ?? '').toLowerCase();
    if (name.includes('phone')) return '01712345678';
    return typeof schema.example === 'string' ? schema.example : 'REPLACE_ME';
  }
  return {};
}

function samplePath(template: string): string {
  return template.replace(/\{([^}]+)\}/g, (_match, name: string) => encodeURIComponent(PATH_EXAMPLES[name] ?? `sample-${name}`));
}

export function getEcommercePlaygroundRoutes(): EcommercePlaygroundRoute[] {
  const paths = ECOMMERCE_OPENAPI.paths as unknown as Record<string, Record<string, OpenApiNode>>;
  const routes: EcommercePlaygroundRoute[] = [];
  for (const [template, operations] of Object.entries(paths)) {
    for (const method of METHODS) {
      const operation = operations[method.toLowerCase()];
      if (!operation) continue;
      const requestBody = operation.requestBody as OpenApiNode | undefined;
      const content = requestBody?.content as OpenApiNode | undefined;
      const json = content?.['application/json'] as OpenApiNode | undefined;
      const schema = json?.schema;
      const parameters = Array.isArray(operation.parameters) ? operation.parameters.filter((item): item is OpenApiNode => Boolean(item && typeof item === 'object')).map((item) => {
        if (typeof item.$ref === 'string' && item.$ref.startsWith('#/components/parameters/')) {
          const components = ECOMMERCE_OPENAPI.components as unknown as OpenApiNode;
          const definitions = components.parameters as OpenApiNode;
          const definition = definitions[item.$ref.slice('#/components/parameters/'.length)];
          if (definition && typeof definition === 'object') return definition as OpenApiNode;
        }
        return item;
      }) : [];
      const tag = Array.isArray(operation.tags) && typeof operation.tags[0] === 'string' ? operation.tags[0] : 'Other';
      const summary = typeof operation.summary === 'string' ? operation.summary : `${method} ${template}`;
      const example = schema ? JSON.stringify(exampleFor(schema), null, 2) : '';
      routes.push({
        id: `${method} ${template}`,
        method,
        template,
        path: samplePath(template).replace(/^\/+/, ''),
        tag,
        summary,
        body: example,
        requiresConfirmation: operation['x-requires-confirmation'] === true,
        parameters: parameters.map((parameter) => ({
          name: String(parameter.name ?? ''),
          in: String(parameter.in ?? ''),
          ...(parameter.required === true ? { required: true } : {}),
          ...(parameter.schema && typeof parameter.schema === 'object' ? { schema: parameter.schema as Record<string, unknown> } : {}),
        })),
      });
    }
  }
  return routes;
}
