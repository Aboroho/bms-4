import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ path: string[] }> };

async function handle(request: Request, context: RouteContext) {
  const { path } = await context.params;
  return handleEcommerceApiRequest(request, path);
}

export const GET = withApiCors(handle);
export const POST = withApiCors(handle);
export const PUT = withApiCors(handle);
export const PATCH = withApiCors(handle);
export const DELETE = withApiCors(handle);

export async function OPTIONS(request: Request, context: RouteContext) {
  const { path } = await context.params;
  const section = path[0];
  const methods = section === 'customers'
    ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    : section === 'carts'
      ? ['GET', 'POST', 'PATCH', 'DELETE']
      : section === 'checkout' || section === 'cart'
        ? ['POST']
        : section === 'inventory' && path[2] === 'bulk'
          ? ['POST']
          : section === 'tracking' && (path[1] === 'events' || path[1] === 'heartbeat')
            ? ['POST']
            : section === 'payments' && path[1] === 'methods'
              ? ['GET']
              : section === 'payments' && path[1] === 'bkash' && path[2] === 'status'
                ? ['POST']
                : section === 'payments' && path[1] === 'bkash' && path[2] === 'callback'
                  ? ['GET']
                  : section === 'payments' && path[1] === 'bkash'
                    ? ['POST']
                    : section === 'feeds' || section === 'health' || section === 'catalog' || section === 'shipping' || section === 'locations' || section === 'site' || section === 'config' || section === 'openapi.json' || section === 'tracking'
                      ? ['GET']
                      : ['GET', 'POST'];
  return apiCorsPreflight(request, methods);
}
