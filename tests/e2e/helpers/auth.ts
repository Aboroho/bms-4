import type { Browser, Page } from '@playwright/test';
import { ensureRole, ensureUser, seedStores } from './fixtures';
import { one, query } from './db';

/**
 * Authentication and identity fixtures (Stage 2/14).
 *
 * UI sign-in always goes through the real login form. Users are either the
 * seeded identities or fixture users created by setup (see fixtures.ts).
 */

export const SEEDED_ADMIN = { identifier: 'admin@bms.local', password: 'Admin@12345' };
export const SEEDED_STAFF = { identifier: 'staff@bms.local', password: 'Staff@12345' };

export interface Identity {
  identifier: string;
  password: string;
  userId?: string;
}

/** Signs in through the real login form; waits for the dashboard shell. */
export async function signIn(page: Page, identity: Identity): Promise<void> {
  // Drop any existing session first: /login redirects authenticated users to
  // /overview, which would make the form unfindable when switching identity.
  await page.context().clearCookies();
  await page.goto('/login');
  await page.locator('#identifier').fill(identity.identifier);
  await page.locator('#password').fill(identity.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(overview|profile)/, { timeout: 30_000 });
}

export async function signOut(page: Page): Promise<void> {
  await page.context().clearCookies();
}

// ---------------------------------------------------------------------------
// Role identities (created once per run by setup, then reused)
// ---------------------------------------------------------------------------

const ROLE_CACHE = new Map<string, import('./fixtures').RoleFixture>();

export async function roleIdByName(name: string): Promise<string> {
  const row = await one<{ id: string }>('SELECT id FROM "Role" WHERE name = $1', [name]);
  if (!row) throw new Error(`Role "${name}" not found — has the seed run?`);
  return row.id;
}

/** Built-in seeded identities. */
export async function seededIdentity(kind: 'admin' | 'staff'): Promise<Identity> {
  const email = kind === 'admin' ? SEEDED_ADMIN.identifier : SEEDED_STAFF.identifier;
  const row = await one<{ id: string }>('SELECT id FROM "User" WHERE email = $1', [email]);
  return kind === 'admin'
    ? { ...SEEDED_ADMIN, userId: row?.id }
    : { ...SEEDED_STAFF, userId: row?.id };
}

/** A user holding exactly the given permissions (all stores). */
export async function customRoleUser(name: string, permissions: string[], stores?: string[]): Promise<Identity & { userId: string }> {
  let role = ROLE_CACHE.get(name);
  if (!role) {
    role = await ensureRole(name, permissions);
    ROLE_CACHE.set(name, role);
  }
  const storeList = stores ?? (await seedStores()).map((s) => s.id);
  const user = await ensureUser({ name, role, stores: storeList });
  return { identifier: user.email, password: user.password, userId: user.id };
}

/** Restricted staff: view-only orders, no create/edit — the UI/backend denial workhorse. */
export async function ordersViewer(): Promise<Identity & { userId: string }> {
  return customRoleUser('E2E Orders Viewer', ['orders.view', 'products.view', 'customers.view']);
}

/** Store-scoped user: permissions everywhere, but access to ONE store only. */
export async function singleStoreUser(storeId: string): Promise<Identity & { userId: string }> {
  return customRoleUser(
    'E2E Single Store',
    // orders.create declares inventory.stock.view (same store) plus the global
    // lookups as prerequisites — the session checks enforce them.
    ['orders.view', 'orders.create', 'orders.edit', 'products.view', 'customers.view', 'customers.create', 'inventory.view', 'inventory.stock.view', 'products.lookup', 'customers.lookup'],
    [storeId],
  );
}

/** Multi-store user. */
export async function multiStoreUser(storeIds: string[]): Promise<Identity & { userId: string }> {
  return customRoleUser(
    'E2E Multi Store',
    ['orders.view', 'orders.create', 'orders.edit', 'products.view', 'customers.view', 'inventory.view', 'inventory.stock.view', 'products.lookup', 'customers.lookup', 'transfers.view'],
    storeIds,
  );
}

/** A user with no store assignment at all. */
export async function noStoreUser(): Promise<Identity & { userId: string }> {
  return customRoleUser('E2E No Store', ['orders.view', 'products.view'], []);
}

/** Inactive user (sign-in must fail). */
export async function inactiveUser(): Promise<Identity & { userId: string }> {
  const identity = await customRoleUser('E2E Inactive', ['orders.view']);
  await query('UPDATE "User" SET "isActive" = false WHERE id = $1', [identity.userId]);
  return identity;
}

/** In a fresh browser context, sign in and return the context (cookie jar for backend probes). */
export async function signInContext(browser: Browser, identity: Identity): Promise<{ context: import('@playwright/test').BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, identity);
  return { context, page };
}
