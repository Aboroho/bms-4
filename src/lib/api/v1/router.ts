import 'server-only';

import { API_ACTIONS } from '@/lib/api/v1/actions';
import { apiActionResponse, apiErrorResponse, apiFailure, apiSuccess, isActionResult, requireApiUser, ApiRequestError } from '@/lib/api/http';
import { runApiQuery } from '@/lib/api/v1/queries';

const MAX_JSON_BYTES = 2 * 1024 * 1024;

async function readJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ApiRequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send action bodies as application/json.');
  }
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BYTES) {
    throw new ApiRequestError(413, 'PAYLOAD_TOO_LARGE', 'The JSON request body exceeds 2 MiB.');
  }
  if (!request.body) return {};

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_JSON_BYTES) {
      await reader.cancel();
      throw new ApiRequestError(413, 'PAYLOAD_TOO_LARGE', 'The JSON request body exceeds 2 MiB.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const source = new TextDecoder().decode(bytes);
  if (!source.trim()) return {};
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new ApiRequestError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  }
}

export async function handleApiV1Request(request: Request, path: string[]): Promise<Response> {
  try {
    const [section, ...operationParts] = path;
    const operation = operationParts.join('/');
    if (!section || !operation) return apiFailure('NOT_FOUND', 'API route not found.', 404);

    if (section === 'actions') {
      if (request.method !== 'POST') {
        const response = apiFailure('METHOD_NOT_ALLOWED', 'Use POST for API actions.', 405);
        response.headers.set('allow', 'POST');
        return response;
      }
      const action = API_ACTIONS[operation];
      if (!action) return apiFailure('NOT_FOUND', 'API action not found.', 404);
      const user = await requireApiUser(request);
      const input = await readJson(request);
      const result = await action(input, user);
      return isActionResult(result) ? apiActionResponse(result) : apiSuccess(result);
    }

    if (section === 'queries') {
      if (request.method !== 'GET') {
        const response = apiFailure('METHOD_NOT_ALLOWED', 'Use GET for API queries.', 405);
        response.headers.set('allow', 'GET');
        return response;
      }
      const user = await requireApiUser(request);
      const result = await runApiQuery(operation, request, user);
      return apiSuccess(result);
    }

    return apiFailure('NOT_FOUND', 'API route not found.', 404);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
