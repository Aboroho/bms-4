import { describe, expect, it } from 'vitest';
import { apiActionResponse, apiFailure, apiSuccess, statusForApiCode } from '@/lib/api/http';
import { handleApiV1Request } from '@/lib/api/v1/router';
import { API_ACTIONS, API_ACTION_NAMES } from '@/lib/api/v1/actions';

describe('API HTTP contract', () => {
  it('uses stable transport statuses for common domain errors', () => {
    expect(statusForApiCode('UNAUTHENTICATED')).toBe(401);
    expect(statusForApiCode('FORBIDDEN')).toBe(403);
    expect(statusForApiCode('NOT_FOUND')).toBe(404);
    expect(statusForApiCode('VERSION_CONFLICT')).toBe(409);
    expect(statusForApiCode('HAS_INVENTORY_HISTORY')).toBe(409);
    expect(statusForApiCode('SELF_LOCKOUT')).toBe(409);
    expect(statusForApiCode('VALIDATION')).toBe(422);
    expect(statusForApiCode('INTEGRATION')).toBe(502);
    expect(statusForApiCode('INTERNAL')).toBe(500);
  });

  it('wraps success values, serializes bigint, and prevents caching', async () => {
    const response = apiSuccess({ id: 'entry-1', sequence: BigInt('9') }, 201);
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, data: { id: 'entry-1', sequence: '9' } });
  });

  it('preserves action validation details in the standard error envelope', async () => {
    const response = apiActionResponse({
      ok: false,
      code: 'VALIDATION',
      error: 'Please fix the highlighted fields.',
      fieldErrors: { quantity: ['Must be greater than zero'] },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION',
        message: 'Please fix the highlighted fields.',
        fieldErrors: { quantity: ['Must be greater than zero'] },
      },
    });
  });

  it('uses the same error envelope for API-level failures', async () => {
    const response = apiFailure('UNAUTHENTICATED', 'A valid sign-in session is required.');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'UNAUTHENTICATED', message: 'A valid sign-in session is required.' },
    });
  });

  it('rejects unauthenticated query requests before returning protected data', async () => {
    const response = await handleApiV1Request(new Request('http://localhost/api/v1/queries/me'), ['queries', 'me']);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
  });

  it('registers every action handler under a stable, sorted route name', () => {
    expect(API_ACTION_NAMES.length).toBeGreaterThan(80);
    expect(API_ACTION_NAMES).toEqual([...API_ACTION_NAMES].sort());
    expect(API_ACTION_NAMES.every((name) => typeof API_ACTIONS[name] === 'function')).toBe(true);
  });

  it('rejects unsupported methods and unknown action names', async () => {
    const get = await handleApiV1Request(new Request('http://localhost/api/v1/actions/products/create'), ['actions', 'products', 'create']);
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect(await get.json()).toMatchObject({ ok: false, error: { code: 'METHOD_NOT_ALLOWED' } });

    const postQuery = await handleApiV1Request(
      new Request('http://localhost/api/v1/queries/me', { method: 'POST' }),
      ['queries', 'me'],
    );
    expect(postQuery.status).toBe(405);
    expect(postQuery.headers.get('allow')).toBe('GET');
    expect(await postQuery.json()).toMatchObject({ ok: false, error: { code: 'METHOD_NOT_ALLOWED' } });

    const missing = await handleApiV1Request(new Request('http://localhost/api/v1/actions/not-real', { method: 'POST' }), ['actions', 'not-real']);
    expect(missing.status).toBe(404);
  });
});
