/**
 * The playground operation catalog, derived from the canonical OpenAPI contract.
 *
 * There is no hand-written endpoint list here. Everything the playground can
 * execute comes from `ECOMMERCE_API_OPERATIONS` (which also generates the
 * OpenAPI document), and request templates are produced from the same field
 * declarations the OpenAPI request schemas are built from. An operation that is
 * removed from the contract disappears from the playground automatically.
 */
import {
  ECOMMERCE_API_BASE_PATH,
  ECOMMERCE_API_OPERATIONS,
  operationPathTemplates,
  type EcommerceAuthKind,
  type EcommerceOperation,
  type EcommerceRequestField,
  type EcommerceScope,
} from '@/features/ecommerce/domain/api-routes';

export type EcommercePlaygroundMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type EcommercePlaygroundParameter = {
  name: string;
  in: 'path' | 'query' | 'header';
  required: boolean;
  description: string;
  example?: string;
  schema: Record<string, unknown>;
};

export type EcommercePlaygroundField = {
  name: string;
  type: EcommerceRequestField['type'];
  required: boolean;
  description: string;
  example: unknown;
};

export type EcommercePlaygroundRoute = {
  /** Stable operation id, `${method} ${pathTemplate}`. */
  id: string;
  method: EcommercePlaygroundMethod;
  /** The public path template, e.g. `/catalog/products/{productId}`. */
  template: string;
  /** The concrete sample path, relative to `/api/ecommerce/v1`, without a leading slash. */
  path: string;
  /** Every path shape the dispatcher resolves for this operation, without leading slashes. */
  acceptedPaths: string[];
  tag: string;
  summary: string;
  description: string;
  /** Authentication model, shown in the console before a request is sent. */
  auth: EcommerceAuthKind;
  /** Required API-key scopes, shown in the console. */
  scopes: EcommerceScope[];
  /** True when the caller must own the resource (customer session or cart token). */
  customerOwnsResource: boolean;
  /** True when the operation changes state. */
  stateChanging: boolean;
  /** True when the playground must warn harder before sending. */
  requiresConfirmation: boolean;
  /** True when a temporary playground test credential cannot run this operation. */
  unavailableWithTestCredential: boolean;
  /** True when an `Idempotency-Key` header is required. */
  requiresIdempotencyKey: boolean;
  /** True when the storefront `Origin` header is validated. */
  originChecked: boolean;
  /** Rate-limit rule applied by the handler, when one exists. */
  rateLimit: string | null;
  /** Editable JSON request body built from the declared request schema. Empty when there is no body. */
  body: string;
  /** Required and optional fields, used to explain placeholders in the UI. */
  fields: EcommercePlaygroundField[];
  /** Every parameter the operation accepts, including required headers. */
  parameters: EcommercePlaygroundParameter[];
  /** Response description and example, used for the reference panel. */
  responseDescription: string;
  responseExample: unknown;
  successStatus: number;
  errors: Array<{ status: number; code: string; when: string }>;
};

/** Sample values substituted into path parameters for the runnable sample path. */
const PATH_EXAMPLES: Record<string, string> = {
  productId: 'leather-tote',
  cartId: 'cart_example_id',
  orderId: 'order_example_id',
  orderCode: 'ORD-001042',
  addressId: 'address_example_id',
  slug: 'about-us',
};

/** Placeholder marker used in generated request bodies so they are obvious to the user. */
export const PLAYGROUND_PLACEHOLDER_PREFIX = 'REPLACE_WITH_';

function samplePath(template: string): string {
  return template
    .replace(/^\/+/, '')
    .replace(/\{([^}]+)\}/g, (_match, name: string) => encodeURIComponent(PATH_EXAMPLES[name] ?? `sample-${name}`));
}

/** Builds the editable request body template from the declared fields. */
function bodyTemplate(operation: EcommerceOperation): string {
  if (!operation.body) return '';
  const template: Record<string, unknown> = {};
  for (const field of operation.body.fields) template[field.name] = field.example;
  return JSON.stringify(template, null, 2);
}

/** Parameters the operation accepts: path, query and required headers. */
function parametersFor(operation: EcommerceOperation): EcommercePlaygroundParameter[] {
  const parameters: EcommercePlaygroundParameter[] = [];
  const pathNames = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  for (const name of pathNames) {
    parameters.push({
      name,
      in: 'path',
      required: true,
      description: `The ${name} of the resource.`,
      example: PATH_EXAMPLES[name] ?? `sample-${name}`,
      schema: { type: 'string' },
    });
  }
  for (const query of operation.query ?? []) {
    parameters.push({
      name: query.name,
      in: 'query',
      required: query.required,
      description: query.description,
      ...(query.example ? { example: query.example } : {}),
      schema: query.schema,
    });
  }
  if (operation.idempotencyKey) {
    parameters.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      description: 'Your own unique key for this attempt, 8–120 characters.',
      example: 'playground-0000000001',
      schema: { type: 'string', minLength: 8, maxLength: 120 },
    });
  }
  if (operation.originChecked) {
    parameters.push({
      name: 'Origin',
      in: 'header',
      required: operation.auth === 'publicTracking',
      description: 'The storefront origin, validated against the site’s configured storefront URL.',
      example: 'https://shop.example.com',
      schema: { type: 'string', format: 'uri' },
    });
  }
  return parameters;
}

/** Every operation the playground is allowed to send. */
export function getEcommercePlaygroundRoutes(): EcommercePlaygroundRoute[] {
  return ECOMMERCE_API_OPERATIONS
    .filter((operation) => operation.visibility !== 'internal')
    .map((operation) => ({
      id: operation.id,
      method: operation.method,
      template: operation.path,
      path: samplePath(operation.path),
      acceptedPaths: operationPathTemplates(operation).map((template) => samplePath(template)),
      tag: operation.group,
      summary: operation.summary,
      description: operation.description,
      auth: operation.auth,
      scopes: [...operation.scopes],
      customerOwnsResource: operation.customerOwnsResource,
      stateChanging: operation.stateChanging,
      // Every request that is not a plain GET asks for explicit confirmation in
      // the console — including the few read-only POSTs, because a staff user
      // cannot tell intent from the method alone — and provider callbacks always
      // confirm as well.
      requiresConfirmation: operation.requiresConfirmation === true || operation.method !== 'GET' || operation.stateChanging || operation.auth === 'provider',
      unavailableWithTestCredential: operation.unavailableWithTestCredential === true,
      requiresIdempotencyKey: operation.idempotencyKey === true,
      originChecked: operation.originChecked === true,
      rateLimit: operation.rateLimit ?? null,
      body: bodyTemplate(operation),
      fields: (operation.body?.fields ?? []).map((field) => ({
        name: field.name,
        type: field.type,
        required: field.required,
        description: field.description,
        example: field.example,
      })),
      parameters: parametersFor(operation),
      responseDescription: operation.response.description,
      responseExample: operation.response.example,
      successStatus: operation.response.successStatus,
      errors: operation.errors.map((error) => ({ ...error })),
    }));
}

export function findEcommercePlaygroundRoute(id: string): EcommercePlaygroundRoute | undefined {
  return getEcommercePlaygroundRoutes().find((route) => route.id === id);
}

/** True when a concrete request path matches one of the operation's accepted shapes. */
export function playgroundRouteMatchesPath(route: EcommercePlaygroundRoute, relativePath: string): boolean {
  const withoutQuery = relativePath.split('?')[0];
  return route.acceptedPaths.some((accepted) => {
    const parts = accepted.split('/');
    const actual = withoutQuery.split('/');
    if (parts.length !== actual.length) return false;
    return parts.every((part, index) => {
      const candidate = actual[index];
      if (part.startsWith('sample-') || Object.values(PATH_EXAMPLES).includes(part)) {
        return /^[A-Za-z0-9_.~-]{1,120}$/.test(candidate) && candidate !== '.' && candidate !== '..';
      }
      return part === candidate;
    });
  });
}

export const ECOMMERCE_PLAYGROUND_BASE_PATH = ECOMMERCE_API_BASE_PATH;
