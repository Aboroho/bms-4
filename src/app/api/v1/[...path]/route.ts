import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { handleApiV1Request } from '@/lib/api/v1/router';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ path: string[] }> };

async function getApiV1(request: Request, context: RouteContext) {
  const { path } = await context.params;
  return handleApiV1Request(request, path);
}

async function postApiV1(request: Request, context: RouteContext) {
  const { path } = await context.params;
  return handleApiV1Request(request, path);
}

export const GET = withApiCors(getApiV1);
export const POST = withApiCors(postApiV1);

export async function OPTIONS(request: Request, context: RouteContext) {
  const { path } = await context.params;
  const section = path[0];
  const methods = section === 'queries' ? ['GET'] : section === 'actions' ? ['POST'] : ['GET', 'POST'];
  return apiCorsPreflight(request, methods);
}
