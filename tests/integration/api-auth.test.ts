import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { serializeSignedCookie } from 'better-call';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { getApiSessionUser } from '@/lib/auth/session';
import { handleApiV1Request } from '@/lib/api/v1/router';

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

describe('versioned API bearer authentication', () => {
  it('loads the same active role and store profile from a Better Auth bearer session', async () => {
    const store = await createStore(prisma);
    const actor = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [store.id] });
    const token = unique('api-session');
    await prisma.session.create({
      data: { id: unique('session'), token, userId: actor.id, expiresAt: new Date(Date.now() + 60_000) },
    });

    const secret = process.env.BETTER_AUTH_SECRET;
    expect(secret).toBeTruthy();
    const signedCookieValue = await serializeSignedCookie('', token, secret!);
    const bearerToken = signedCookieValue.replace('=', '');
    const requestHeaders = new Headers({ authorization: `Bearer ${bearerToken}` });
    const user = await getApiSessionUser(requestHeaders);

    expect(user).toMatchObject({ id: actor.id, isSuperAdmin: false });
    expect(user?.storeRoles.map((role) => role.storeId)).toEqual([store.id]);
    expect(user?.storeRoles[0]?.permissions.has('orders.view')).toBe(true);

    const response = await handleApiV1Request(
      new Request('http://localhost/api/v1/queries/me', { headers: requestHeaders }),
      ['queries', 'me'],
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { id: actor.id, storeIds: [store.id] } });

    const restrictedActor = await createUserContext(prisma, { storeIds: [store.id] });
    const restrictedToken = unique('restricted-session');
    await prisma.session.create({
      data: { id: unique('session'), token: restrictedToken, userId: restrictedActor.id, expiresAt: new Date(Date.now() + 60_000) },
    });
    const restrictedCookie = await serializeSignedCookie('', restrictedToken, secret!);
    const denied = await handleApiV1Request(
      new Request('http://localhost/api/v1/queries/orders', {
        headers: { authorization: `Bearer ${restrictedCookie.replace('=', '')}` },
      }),
      ['queries', 'orders'],
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('blocks purchase-cost report reads and queued exports without costs.view', async () => {
    const store = await createStore(prisma);
    const actor = await createUserContext(prisma, {
      permissions: ['reports.purchases.view', 'reports.export'],
      storeIds: [store.id],
    });
    const token = unique('report-session');
    await prisma.session.create({
      data: { id: unique('session'), token, userId: actor.id, expiresAt: new Date(Date.now() + 60_000) },
    });
    const secret = process.env.BETTER_AUTH_SECRET;
    expect(secret).toBeTruthy();
    const bearer = (await serializeSignedCookie('', token, secret!)).replace('=', '');
    const authorization = { authorization: `Bearer ${bearer}` };

    const report = await handleApiV1Request(
      new Request('http://localhost/api/v1/queries/reports/run?slug=purchase-costs', { headers: authorization }),
      ['queries', 'reports', 'run'],
    );
    expect(report.status).toBe(403);
    expect(await report.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

    const exportResponse = await handleApiV1Request(
      new Request('http://localhost/api/v1/actions/reports/queue-export', {
        method: 'POST',
        headers: { ...authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ slug: 'purchase-costs', format: 'csv' }),
      }),
      ['actions', 'reports', 'queue-export'],
    );
    expect(exportResponse.status).toBe(403);
    expect(await exportResponse.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });
});
