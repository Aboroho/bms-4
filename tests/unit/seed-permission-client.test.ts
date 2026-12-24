import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { assertClientSupportsPermissionSchema, seedPermissions, synchronizeRolePermissions } from '../../scripts/seed-permissions';

/**
 * The permission architecture stores `anyOf` dependency choices in their own
 * `RoleDependencyChoice` table, so seeding needs that model delegate. A Prisma
 * Client generated before the model existed has no such delegate, and the seed
 * used to die half-way through with
 * `TypeError: Cannot read properties of undefined (reading 'deleteMany')` —
 * after the catalogue and part of the role templates had already been written.
 *
 * These tests pin the guard that turns that into one readable message before
 * anything is written, which is what a developer sees after `git pull` without
 * regenerating the client.
 */
const healthyClient = () => ({
  permission: { upsert: vi.fn(), findMany: vi.fn(async () => []), deleteMany: vi.fn() },
  role: { upsert: vi.fn() },
  rolePermission: { deleteMany: vi.fn(), createMany: vi.fn() },
  roleDependencyChoice: { deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(async (arg: unknown) => (typeof arg === 'function' ? arg(undefined) : Promise.all(arg as Promise<unknown>[]))),
});

/** The same client as generated before `RoleDependencyChoice` was added. */
const staleClient = () => {
  const client = healthyClient() as Record<string, unknown>;
  delete client.roleDependencyChoice;
  return client;
};

const asPrisma = (client: unknown) => client as unknown as PrismaClient;

describe('permission seeding refuses a Prisma Client older than the schema', () => {
  it('accepts a client that exposes every delegate the permission architecture needs', () => {
    expect(() => assertClientSupportsPermissionSchema(asPrisma(healthyClient()))).not.toThrow();
  });

  it('names the missing delegate and tells the developer how to recover', () => {
    let message = '';
    try {
      assertClientSupportsPermissionSchema(asPrisma(staleClient()));
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('out of date');
    expect(message).toContain('roleDependencyChoice');
    expect(message).toContain('npm run db:generate');
    expect(message).toContain('npm run db:migrate');
    // The old failure was an opaque TypeError; that must never come back.
    expect(message).not.toContain("reading 'deleteMany'");
  });

  it('checks every delegate the seed depends on, not only the newest one', () => {
    for (const delegate of ['permission', 'role', 'rolePermission', 'roleDependencyChoice']) {
      const client = healthyClient() as Record<string, unknown>;
      delete client[delegate];
      expect(() => assertClientSupportsPermissionSchema(asPrisma(client))).toThrow(delegate);
    }
  });

  it('fails before writing anything when seeding the catalogue', async () => {
    const client = staleClient();
    const upsert = vi.fn();
    (client.permission as { upsert: unknown }).upsert = upsert;

    await expect(seedPermissions(asPrisma(client))).rejects.toThrow('out of date');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('fails before writing anything when reconciling a role', async () => {
    const client = staleClient();
    const deleteMany = vi.fn();
    (client.rolePermission as { deleteMany: unknown }).deleteMany = deleteMany;

    await expect(synchronizeRolePermissions(asPrisma(client), 'role_1', ['orders.view'])).rejects.toThrow('out of date');
    expect(deleteMany).not.toHaveBeenCalled();
    expect(client.$transaction).not.toHaveBeenCalled();
  });
});
