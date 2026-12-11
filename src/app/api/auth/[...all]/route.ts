import { toNextJsHandler } from 'better-auth/next-js';
import { auth } from '@/lib/auth';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';

const handlers = toNextJsHandler(auth);

export const GET = withApiCors(handlers.GET);
export const POST = withApiCors(handlers.POST);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET', 'POST']);
}
