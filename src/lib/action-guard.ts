import 'server-only';

import type { z } from 'zod';
import { ForbiddenError, toActionResult, ValidationError, type ActionResult } from '@/lib/errors';
import { recordPermissionDenied } from '@/lib/activity';
import {
  getPermittedUser,
  type SessionUser,
} from '@/lib/auth/session';
import {
  getStoresWithPermission,
  requireActiveStorePermission,
  requireGlobalPermission,
  requireStoresPermission,
} from '@/lib/auth/authorize';
import { permissionLabel, permissionScope, type PermissionKey } from '@/lib/permissions';

/**
 * Server Action guards (spec 12).
 *
 * Fixed order for every command:
 *   1. authenticate          (read the session user)
 *   2. check the declared permissions and their prerequisites — BEFORE
 *      validation, so an unpermitted caller probing with invalid payloads
 *      gets a denial, never validation feedback (e2e infra probe contract)
 *   3. parse the input       (invalid input → VALIDATION, only after permission)
 *   4. resolve the target store from the parsed input and re-check it — the
 *      authoritative pass; a forged body can never widen access
 *   5. run the application command
 *   6. audit the denial when one happens, and return an ActionResult
 *
 * There is one entry point per permission scope: `globalAction` accepts only
 * GLOBAL keys, `storeAction` and `resourceStoreAction` only STORE keys. Passing a key of the other scope
 * is a programming error and fails loudly at module load, so the scope of every
 * call site is declared where the action is written.
 */
type GuardOptions<TInput, TOutput> = {
  permissions: PermissionKey[];
  schema: z.ZodType<TInput>;
  module: string;
  action: string;
  entityType?: string;
};

type ResourceGuardOptions<TInput> = GuardOptions<TInput, unknown> & {
  /**
   * Resolves the store (or stores) that own the target record(s), from either
   * the raw payload (pre-parse, fail-closed) or the parsed one (authoritative).
   * Returning null/[] means the record could not be resolved, which is refused.
   */
  resourceStoreFromInput: (input: TInput) => Promise<string | string[] | null> | string | string[] | null;
  /**
   * Additional permissions required by the specific operation described in the
   * input — for example one permission per requested line target status.
   */
  permissionsFromInput?: (input: TInput) => PermissionKey[];
};

type CommandHandler<TInput, TOutput> = (args: {
  input: TInput;
  user: SessionUser;
  storeId: string | null;
}) => Promise<TOutput>;

type StoreGuardOptions<TInput> = GuardOptions<TInput, unknown> & {
  /**
   * Target store read from the *parsed* input. Returning null/undefined means
   * "the globally selected store". The value is authorised before the command
   * runs, so a forged body can never widen access.
   */
  targetStoreFromInput?: (input: TInput) => string | null | undefined;
  /**
   * Every target store of a multi-store operation (for example both endpoints
   * of an inter-store transfer). The declared permissions must hold in EACH
   * listed store; membership in a store is never sufficient.
   */
  targetStoresFromInput?: (input: TInput) => string | string[] | null | undefined;
};

/**
 * Input fields that name the store an operation acts on. When a `storeAction`
 * declares no explicit target, these fields are detected automatically and the
 * declared permissions are authorised against each detected store — never
 * merely against the globally selected store. This makes the guard fail
 * closed for every present and future call site whose payload carries its
 * target store, instead of relying on each declaration being remembered.
 */
const AUTO_TARGET_STORE_FIELDS = ['storeId', 'fromStoreId', 'toStoreId'] as const;

function autoTargetStores(input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const record = input as Record<string, unknown>;
  const out: string[] = [];
  for (const field of AUTO_TARGET_STORE_FIELDS) {
    const value = record[field];
    if (typeof value === 'string' && value.length > 0 && !out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * The declared target stores of a payload, or null when the action declares
 * none (in which case auto-detection applies). A declaration that yields no
 * store is an empty list: the operation then runs against the active store,
 * exactly as before.
 */
function declaredTargetStores<TInput>(
  options: StoreGuardOptions<TInput>,
  input: unknown,
): string[] | null {
  try {
    if (options.targetStoresFromInput) {
      const value = options.targetStoresFromInput(input as TInput);
      const list = Array.isArray(value) ? value : value ? [value] : [];
      return [...new Set(list.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))];
    }
    if (options.targetStoreFromInput) {
      const value = options.targetStoreFromInput(input as TInput);
      return typeof value === 'string' && value.length > 0 ? [value] : [];
    }
  } catch {
    return [];
  }
  return null;
}

/** Declared targets when declared, otherwise the auto-detected target fields. */
function resolveTargetStores<TInput>(options: StoreGuardOptions<TInput>, input: unknown): string[] {
  return declaredTargetStores(options, input) ?? autoTargetStores(input);
}

function assertScopes(keys: PermissionKey[], expected: 'GLOBAL' | 'STORE', where: string): void {
  for (const key of keys) {
    const actual = permissionScope(key);
    if (actual !== expected) {
      throw new Error(
        `${where} declares "${key}" but that permission is ${actual}. Declare the scope explicitly and use the matching guard.`,
      );
    }
  }
}

async function denialAudit(
  user: SessionUser | null,
  options: { module: string; action: string; entityType?: string },
  required: PermissionKey[],
): Promise<void> {
  try {
    await recordPermissionDenied(user, {
      module: options.module,
      action: options.action,
      entityType: options.entityType ?? options.module,
      required,
    });
  } catch {
    // A failed audit write must never mask the denial itself.
  }
}

function fieldErrors(error: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join('.') || '_form';
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/** Guards a command that only touches business-global data. */
export function globalAction<TInput, TOutput>(
  options: GuardOptions<TInput, TOutput>,
  handler: CommandHandler<TInput, TOutput>,
): (rawInput: unknown) => Promise<ActionResult<TOutput>> {
  assertScopes(options.permissions, 'GLOBAL', `globalAction(${options.module}.${options.action})`);
  return async (rawInput: unknown): Promise<ActionResult<TOutput>> => {
    let user: SessionUser | null = null;
    try {
      user = await getPermittedUser(); // 1. authenticate
      try {
        requireGlobalPermission(user, ...options.permissions); // 2. denial outranks validation
      } catch (error) {
        await denialAudit(user, options, options.permissions); // 6. denial audit
        throw error;
      }
      const parsed = options.schema.safeParse(rawInput); // 3. parse
      if (!parsed.success) {
        throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
      }
      // 4. global commands resolve no target store
      return await runHandler(handler, parsed.data, user, null); // 5. command
    } catch (error) {
      return toActionResult(error);
    }
  };
}

/**
 * Aggregate permission requirement used when the owning store cannot be resolved
 * from an unparsed payload: the caller must hold every listed permission in at
 * least one of their assigned stores. This only ever denies early — the
 * authoritative per-store check still runs on the parsed input.
 */
function requireAnyStorePermission(user: SessionUser, ...keys: PermissionKey[]): SessionUser {
  const missing = keys.filter((key) => getStoresWithPermission(user, key).length === 0);
  if (missing.length === 0) return user;
  throw new ForbiddenError(`You do not have permission to ${missing.map((key) => permissionLabel(key)).join(', ')} in any store.`);
}

/** Extra permissions derived from the submitted input, on top of the declared ones. */
function permissionsForInput<TInput>(
  options: { permissionsFromInput?: (input: TInput) => PermissionKey[] },
  input: unknown,
  where: string,
): PermissionKey[] {
  if (!options.permissionsFromInput) return [];
  try {
    const keys = options.permissionsFromInput(input as TInput);
    for (const key of keys) {
      const actual = permissionScope(key);
      if (actual !== 'STORE') throw new Error(`${where} derived "${key}" but that permission is ${actual}.`);
    }
    return keys;
  } catch (error) {
    // A malformed payload cannot widen the check; the authoritative post-parse
    // pass derives the permissions again from validated input.
    if (error instanceof Error && error.message.startsWith(where)) throw error;
    return [];
  }
}

/**
 * Fail-closed read of the record's owning store from a raw, unparsed payload.
 * Used only to decide which permission set must pass before validation — never
 * trusted for the command itself.
 */
async function sniffResourceStore<TInput>(
  extract: ((input: TInput) => Promise<string | string[] | null> | string | string[] | null) | undefined,
  rawInput: unknown,
): Promise<string[]> {
  if (!extract) return [];
  try {
    const value = await extract(rawInput as TInput);
    const list = Array.isArray(value) ? value : value ? [value] : [];
    return [...new Set(list.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))];
  } catch {
    return [];
  }
}

/**
 * Guards a command whose permission must hold in the store that OWNS the target
 * record rather than in whichever store is currently selected.
 *
 * `storeAction` can only authorise a store the caller names in the payload. For
 * record-addressed commands (cancel *this* exchange, receive *this* link) the
 * owning store is only known once the record is read, so this guard resolves it
 * from the submitted identifier, re-checks the exact permissions in that store,
 * and hands the store to the handler. A caller can therefore never widen access
 * by switching the globally selected store, and can never be refused merely
 * because the header points somewhere else.
 */
export function resourceStoreAction<TInput, TOutput>(
  options: ResourceGuardOptions<TInput>,
  handler: CommandHandler<TInput, TOutput>,
): (rawInput: unknown) => Promise<ActionResult<TOutput>> {
  const where = `resourceStoreAction(${options.module}.${options.action})`;
  assertScopes(options.permissions, 'STORE', where);
  return async (rawInput: unknown): Promise<ActionResult<TOutput>> => {
    let user: SessionUser | null = null;
    try {
      user = await getPermittedUser(); // 1. authenticate
      // 2. denial outranks validation, against the record's own store when it
      //    can already be resolved from the raw payload, and otherwise against
      //    every store the caller holds it in.
      const rawStores = await sniffResourceStore(options.resourceStoreFromInput, rawInput);
      const rawKeys = [...options.permissions, ...permissionsForInput(options, rawInput, where)];
      try {
        if (rawStores.length > 0) requireStoresPermission(user, rawStores, ...rawKeys);
        else requireAnyStorePermission(user, ...rawKeys);
      } catch (error) {
        await denialAudit(user, options, rawKeys); // 6. denial audit
        throw error;
      }
      const parsed = options.schema.safeParse(rawInput); // 3. parse
      if (!parsed.success) {
        throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
      }
      // 4. authoritative resolution from the parsed input
      const resolved = await options.resourceStoreFromInput(parsed.data);
      const stores = [...new Set((Array.isArray(resolved) ? resolved : resolved ? [resolved] : []).filter(Boolean))] as string[];
      const keys = [...options.permissions, ...permissionsForInput(options, parsed.data, where)];
      if (stores.length === 0) {
        // The record does not exist (or the caller cannot see it): refuse
        // without revealing which, exactly like the command itself will.
        throw new ForbiddenError('You do not have access to that record.');
      }
      try {
        requireStoresPermission(user, stores, ...keys);
      } catch (error) {
        await denialAudit(user, options, keys);
        throw error;
      }
      return await runHandler(handler, parsed.data, user, stores[0] ?? null); // 5. command
    } catch (error) {
      return toActionResult(error);
    }
  };
}

/**
 * Guards a command that operates on store-owned data.
 *
 * The declared permissions are authorised against the operation's TARGET
 * store(s) — declared via `targetStoreFromInput`/`targetStoresFromInput`, or
 * auto-detected from the payload's `storeId`/`fromStoreId`/`toStoreId` fields
 * — never merely against the globally selected store. Holding the permission
 * in the selected store while targeting another store the caller is merely a
 * member of is therefore denied before the command runs. Only a payload that
 * names no target store at all falls back to the active store.
 */
export function storeAction<TInput, TOutput>(
  options: StoreGuardOptions<TInput>,
  handler: CommandHandler<TInput, TOutput>,
): (rawInput: unknown) => Promise<ActionResult<TOutput>> {
  assertScopes(options.permissions, 'STORE', `storeAction(${options.module}.${options.action})`);
  return async (rawInput: unknown): Promise<ActionResult<TOutput>> => {
    let user: SessionUser | null = null;
    try {
      user = await getPermittedUser(); // 1. authenticate
      // 2. denial outranks validation: check permissions before parsing, so a
      //    caller without permission cannot use invalid payloads to probe the
      //    schema. The pre-check only ever denies early — the authoritative
      //    target-store check in step 4 still runs on the parsed input.
      const rawTargets = resolveTargetStores(options, rawInput);
      try {
        if (rawTargets.length > 0) requireStoresPermission(user, rawTargets, ...options.permissions);
        else requireActiveStorePermission(user, ...options.permissions);
      } catch (error) {
        await denialAudit(user, options, options.permissions); // 6. denial audit
        throw error;
      }
      const parsed = options.schema.safeParse(rawInput); // 3. parse
      if (!parsed.success) {
        throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
      }
      // 4. authoritative target store(s) from the parsed input, never raw data.
      //    Re-checked unconditionally: the pre-parse sniff can miss a target a
      //    schema transform produces, and membership is never a substitute.
      const targets = resolveTargetStores(options, parsed.data);
      const storeId = targets[0] ?? user.activeStoreId;
      if (targets.length > 0) {
        try {
          requireStoresPermission(user, targets, ...options.permissions);
        } catch (error) {
          await denialAudit(user, options, options.permissions);
          throw error;
        }
      }
      return await runHandler(handler, parsed.data, user, storeId); // 5. command
    } catch (error) {
      return toActionResult(error);
    }
  };
}

async function runHandler<TInput, TOutput>(
  handler: CommandHandler<TInput, TOutput>,
  input: TInput,
  user: SessionUser,
  storeId: string | null,
): Promise<ActionResult<TOutput>> {
  const data = await handler({ input, user, storeId });
  return { ok: true, data };
}

/** Parses query/search params safely with a Zod object schema. */
export function parseSearchParams<T extends z.ZodTypeAny>(
  schema: T,
  params: Record<string, string | string[] | undefined>,
): z.infer<T> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    flat[key] = Array.isArray(value) ? (value[0] ?? '') : value;
  }
  return schema.parse(flat);
}
