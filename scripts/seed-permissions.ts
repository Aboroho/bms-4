/**
 * Role and permission seeding for the current permission architecture.
 *
 * The catalogue (`src/lib/permissions/catalogue.ts`) is the single source of
 * truth. This module translates it into database rows and builds the reusable
 * role templates, following exactly the same rules the application enforces:
 *
 *   • `RolePermission` rows are **direct administrator selections only**.
 *     Automatic `allOf` prerequisites are derived from the catalogue every time
 *     an effective set is built (session loading, authorization, assignment
 *     validation), so they are never written here — a stored closure would go
 *     stale the moment the catalogue changed.
 *   • An `anyOf` dependency group is never granted wholesale. The template
 *     names the one alternative it wants, and that pick is written to
 *     `RoleDependencyChoice` so it is tracked as a choice rather than as an
 *     independent grant.
 *   • A role never gains a permission from the other scope. Cross-scope
 *     prerequisites are *reported* and validated against the user's combined
 *     Global and Store permissions when the role is assigned — seeding one role
 *     never edits another.
 *   • Obsolete catalogue keys are removed so the role editor can never offer a
 *     retired permission, and any `RolePermission` rows pointing at them are
 *     carried forward by the migration rather than silently re-granted here.
 *
 * This module is imported by both the development seed and the production
 * bootstrap so the two can never drift apart.
 */
import type { PrismaClient } from '@prisma/client';

import {
  ALL_PERMISSION_KEYS,
  PERMISSIONS,
  isKnownPermission,
  permissionScope,
  type PermissionKey,
  type PermissionScope,
} from '../src/lib/permissions/catalogue';
import {
  effectiveRolePermissions,
  expandGrants,
  unsatisfiedRequirements,
  type DependencyChoices,
  type RoleScope,
} from '../src/lib/permissions/dependencies';

export type RoleTemplate = {
  name: string;
  description: string;
  scope: PermissionScope;
  /** Direct selections. Automatic prerequisites are derived, never listed here. */
  permissions: PermissionKey[];
  /** The one chosen alternative for each `anyOf` group the template needs. */
  dependencyChoices?: Record<string, PermissionKey>;
};

/** Every catalogue key of one scope. */
function keysOfScope(scope: PermissionScope): PermissionKey[] {
  return PERMISSIONS.filter((permission) => permission.scope === scope).map((permission) => permission.key);
}

/** Every non-elevated, non-system key of a scope. */
function standardKeysOfScope(scope: PermissionScope): PermissionKey[] {
  return PERMISSIONS.filter((permission) => permission.scope === scope && permission.riskLevel === 'STANDARD').map((permission) => permission.key);
}

/** True when a key exists in the catalogue with the given scope. */
function inScope(key: string, scope: PermissionScope): key is PermissionKey {
  return isKnownPermission(key) && permissionScope(key) === scope;
}

/** Keeps only the keys that exist in the catalogue, failing loudly on a typo. */
function requireCatalogueKeys(keys: readonly string[], scope: PermissionScope, template: string): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (const key of keys) {
    if (!isKnownPermission(key)) throw new Error(`Role template "${template}" names the unknown permission "${key}".`);
    if (permissionScope(key) !== scope) {
      throw new Error(`Role template "${template}" is ${scope} but names the ${permissionScope(key)} permission "${key}".`);
    }
    out.push(key);
  }
  return [...new Set(out)];
}

/**
 * The reusable role templates.
 *
 * They are deliberately expressed as **direct selections**: each template lists
 * only what the job actually needs, and the catalogue supplies the prerequisites.
 * That keeps a template readable and means a catalogue improvement (a new
 * prerequisite on an existing permission) reaches every role without a re-seed.
 */
export function roleTemplates(): RoleTemplate[] {
  const globalKeys = keysOfScope('GLOBAL');
  const storeStandardKeys = standardKeysOfScope('STORE');

  return [
    {
      name: 'Business Administrator',
      description: 'Full global administration. Store operations come from a Store Role assigned per store.',
      scope: 'GLOBAL',
      // Everything global except the elevated-role grant, which stays an
      // explicit Super Administrator decision.
      permissions: globalKeys.filter((key) => key !== 'roles.elevated.manage'),
    },
    {
      name: 'Catalog & Party Manager',
      description: 'Runs the catalogue, costs, customers and suppliers without administration or elevated deletes.',
      scope: 'GLOBAL',
      permissions: globalKeys.filter(
        (key) => /^(products\.|catalog\.|costs\.|customers\.|suppliers\.)/.test(key) && !['products.delete', 'customers.delete', 'suppliers.delete'].includes(key),
      ),
    },
    {
      name: 'Counter Assistant',
      description: 'Looks up products and customers to serve counter sales.',
      scope: 'GLOBAL',
      permissions: requireCatalogueKeys(['products.lookup', 'products.view', 'customers.lookup', 'customers.view'], 'GLOBAL', 'Counter Assistant'),
    },
    {
      name: 'Store Manager',
      description: 'Runs day-to-day store operations without elevated overrides.',
      scope: 'STORE',
      // Every standard STORE permission, including the granular line-outcome and
      // exchange capabilities added by the current catalogue. Prerequisites are
      // derived, so this list is exactly the set of operations the role offers.
      permissions: storeStandardKeys.filter((key) => inScope(key, 'STORE')),
    },
    {
      name: 'Order Staff',
      description: 'Processes orders, courier results and dispatch handovers, and records line-item delivery and return outcomes.',
      scope: 'STORE',
      /*
       * Granular by design: order work plus exactly the line-item outcomes a
       * counter job needs. It deliberately omits the exchange permissions, and
       * within the line outcomes it grants Returned but never Damaged or Lost —
       * writing stock off stays a supervisor decision.
       */
      permissions: requireCatalogueKeys(
        [
          'inventory.view',
          'inventory.stock.view',
          'orders.view',
          'orders.create',
          'orders.create.in_store',
          'orders.create.facebook',
          'orders.create.website',
          'orders.create.other',
          'orders.edit',
          'orders.confirm',
          'orders.mark_dispatched',
          'courier.booking.create',
          'courier.booking.manual',
          'courier.status.sync',
          'returns.view',
          'orders.lines.mark_delivered',
          'returns.lines.start_processing',
          'returns.lines.mark_returned',
          'transfers.view',
        ],
        'STORE',
        'Order Staff',
      ),
    },
    {
      name: 'Returns & Exchange Desk',
      description: 'Runs returns and the full exchange workflow for a store, including receiving the original exchanged goods.',
      scope: 'STORE',
      /*
       * The exchange capabilities are listed individually because they are
       * independent: this desk may see, create, cancel and receive exchanges,
       * and may record every return disposition. `exchanges.goods_receipt_override`
       * (ELEVATED) is deliberately absent — reversing a receipt stays an
       * administrator decision even here.
       */
      permissions: requireCatalogueKeys(
        [
          'orders.view',
          'orders.create',
          'orders.create.in_store',
          'orders.create.facebook',
          'orders.create.website',
          'orders.create.other',
          'orders.cancel',
          'returns.view',
          'returns.inspect',
          'orders.lines.mark_delivered',
          'returns.lines.start_processing',
          'returns.lines.mark_returned',
          'returns.lines.mark_damaged',
          'returns.lines.mark_lost',
          'exchanges.view',
          'exchanges.create',
          'exchanges.cancel',
          'exchanges.receive',
          'refunds.record',
        ],
        'STORE',
        'Returns & Exchange Desk',
      ),
    },
    {
      name: 'Exchange Creator',
      description: 'Creates exchanges and their replacement orders, but cannot cancel an exchange or confirm goods receipt.',
      scope: 'STORE',
      // A deliberately narrow template: the catalogue guarantees that creation
      // never drags cancellation or receipt in with it.
      // The channel capabilities ride along because a replacement order inherits
      // the original order's channel, and creating it must be authorised for
      // that channel in the replacement store.
      permissions: requireCatalogueKeys(
        ['exchanges.view', 'exchanges.create', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other'],
        'STORE',
        'Exchange Creator',
      ),
    },
  ];
}

/**
 * Validates a template the way the server validates a saved role: the same-scope
 * prerequisites must be derivable (they do not have to be listed), and every
 * `anyOf` group must have a satisfied alternative. Cross-scope prerequisites are
 * *not* errors here — they are checked against the user's Global Role when the
 * role is assigned.
 */
export function validateTemplate(template: RoleTemplate): void {
  const scope = template.scope as RoleScope;
  const choices = (template.dependencyChoices ?? {}) as DependencyChoices;
  const expansion = expandGrants(template.permissions, scope, choices);
  const unsatisfied = unsatisfiedRequirements(expansion);
  if (unsatisfied.length > 0) {
    const detail = unsatisfied
      .map((entry) => `"${entry.key}" needs one of ${entry.alternatives.join(', ')}`)
      .join('; ');
    throw new Error(`Role template "${template.name}" has an unresolved anyOf dependency: ${detail}. Add dependencyChoices for it.`);
  }
  for (const [permissionKey, chosenKey] of Object.entries(template.dependencyChoices ?? {})) {
    if (!isKnownPermission(permissionKey) || !isKnownPermission(chosenKey)) {
      throw new Error(`Role template "${template.name}" has an unknown dependency choice ${permissionKey} -> ${chosenKey}.`);
    }
    if (!expansion.usedChoices[permissionKey]) {
      throw new Error(`Role template "${template.name}" records the choice ${permissionKey} -> ${chosenKey}, which does not apply to its permissions.`);
    }
  }
}

/**
 * Fails early, and readably, when the generated Prisma Client is older than the
 * schema.
 *
 * The permission architecture stores `anyOf` dependency choices in their own
 * table, so this module needs the `roleDependencyChoice` delegate. A client
 * generated before that model existed has no such delegate and would otherwise
 * die half-way through the seed with a bare
 * `TypeError: Cannot read properties of undefined (reading 'deleteMany')` —
 * *after* the catalogue and part of the role templates had already been written.
 * That is almost always a stale `node_modules/.prisma/client` left behind by
 * `git pull` rather than a broken schema, so say exactly that and how to fix it.
 */
export function assertClientSupportsPermissionSchema(prisma: PrismaClient): void {
  const client = prisma as unknown as Record<string, unknown>;
  const requiredDelegates = ['permission', 'role', 'rolePermission', 'roleDependencyChoice'] as const;
  const missing = requiredDelegates.filter((delegate) => client[delegate] == null);
  if (!missing.length) return;
  throw new Error(
    [
      `The generated Prisma Client is out of date: it has no ${missing.map((name) => `\`${name}\``).join(', ')} model delegate.`,
      '',
      'Run `npm run db:generate` to regenerate the client from prisma/schema.prisma, then run the seed again.',
      'If the database itself is behind, apply migrations first with `npm run db:migrate`.',
    ].join('\n'),
  );
}

/** The effective permissions a template actually grants, for logging and review. */
export function effectiveKeysOfTemplate(template: RoleTemplate): PermissionKey[] {
  return effectiveRolePermissions(template.permissions, template.scope as RoleScope, (template.dependencyChoices ?? {}) as DependencyChoices);
}

/** The cross-scope prerequisites a template depends on, which the Global Role must supply. */
export function externalRequirementsOfTemplate(template: RoleTemplate): PermissionKey[] {
  const expansion = expandGrants(template.permissions, template.scope as RoleScope, (template.dependencyChoices ?? {}) as DependencyChoices);
  return [...new Set(expansion.external.map((entry) => entry.requirement.key))];
}

/**
 * Writes one template's direct selections and dependency choices.
 *
 * Existing rows are reconciled exactly: a permission that is no longer listed is
 * removed, and a dependency choice that no longer applies is deleted, so a
 * re-run always converges on the catalogue rather than accumulating stale grants.
 */
export async function synchronizeRolePermissions(
  prisma: PrismaClient,
  roleId: string,
  directKeys: readonly string[],
  dependencyChoices: Record<string, string> = {},
): Promise<void> {
  assertClientSupportsPermissionSchema(prisma);
  const keys = [...new Set(directKeys)];
  const permissions = await prisma.permission.findMany({ where: { key: { in: keys } }, select: { id: true, key: true } });
  const found = new Set(permissions.map((permission) => permission.key));
  const missing = keys.filter((key) => !found.has(key));
  if (missing.length) throw new Error(`Cannot seed role ${roleId}; missing permission keys: ${missing.join(', ')}`);

  await prisma.$transaction(async (tx) => {
    // Direct selections only — never the derived prerequisites.
    await tx.rolePermission.deleteMany({ where: { roleId } });
    if (permissions.length) {
      await tx.rolePermission.createMany({
        data: permissions.map((permission) => ({ roleId, permissionId: permission.id })),
        skipDuplicates: true,
      });
    }
    // Administrator choices for anyOf groups, stored separately from the grants.
    await tx.roleDependencyChoice.deleteMany({ where: { roleId } });
    const choices = Object.entries(dependencyChoices).filter(([, chosen]) => Boolean(chosen));
    if (choices.length) {
      await tx.roleDependencyChoice.createMany({
        data: choices.map(([permissionKey, chosenKey]) => ({ roleId, permissionKey, chosenKey })),
        skipDuplicates: true,
      });
    }
  });
}

/**
 * Brings the `Permission` table in line with the catalogue and removes retired
 * keys. Retired rows are deleted only after their `RolePermission` rows have
 * been carried forward by the migration; deleting the row cascades the rest, so
 * the role editor can never offer a key that no longer exists.
 */
export async function seedPermissions(prisma: PrismaClient): Promise<{ removed: number }> {
  assertClientSupportsPermissionSchema(prisma);
  for (const permission of PERMISSIONS) {
    const metadata = {
      label: permission.label,
      group: permission.group,
      description: permission.description,
      scope: permission.scope,
      riskLevel: permission.riskLevel,
    };
    await prisma.permission.upsert({
      where: { key: permission.key },
      create: { key: permission.key, ...metadata },
      update: metadata,
    });
  }
  const stale = await prisma.permission.findMany({
    where: { key: { notIn: [...ALL_PERMISSION_KEYS] } },
    select: { id: true, key: true },
  });
  if (stale.length) {
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { permissionId: { in: stale.map((permission) => permission.id) } } }),
      prisma.permission.deleteMany({ where: { id: { in: stale.map((permission) => permission.id) } } }),
    ]);
  }
  return { removed: stale.length };
}

/**
 * Upserts every template as a system role and reconciles its direct selections
 * and dependency choices. Returns a name → roleId map for the caller to assign.
 */
export async function seedRoleTemplates(prisma: PrismaClient): Promise<Map<string, string>> {
  assertClientSupportsPermissionSchema(prisma);
  const ids = new Map<string, string>();
  for (const template of roleTemplates()) {
    validateTemplate(template);
    const role = await prisma.role.upsert({
      where: { name: template.name },
      create: { name: template.name, description: template.description, scope: template.scope, isSystem: true },
      update: { description: template.description, scope: template.scope, isSystem: true },
    });
    await synchronizeRolePermissions(prisma, role.id, template.permissions, template.dependencyChoices ?? {});
    ids.set(template.name, role.id);
  }
  return ids;
}
