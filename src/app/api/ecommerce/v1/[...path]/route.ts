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
  const methods = section === 'customers' || section === 'orders'
    ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    : ['GET', 'POST'];
  return apiCorsPreflight(request, methods);
}
