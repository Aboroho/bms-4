import 'server-only';

import type { z } from 'zod';
import { toActionResult, ValidationError, type ActionResult } from '@/lib/errors';
import { recordPermissionDenied } from '@/lib/activity';
import {
  getPermittedUser,
  type SessionUser,
} from '@/lib/auth/session';
import {
  requireActiveStorePermission,
  requireGlobalPermission,
  requireStorePermission,
} from '@/lib/auth/authorize';
import { permissionScope, type PermissionKey } from '@/lib/permissions';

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
 * GLOBAL keys, `storeAction` only STORE keys. Passing a key of the other scope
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
};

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

/**
 * Fail-closed pre-parse read of the target store, used ONLY to decide which
 * permission set must pass before validation. Never trusted for the actual
 * command — the parsed input decides that in step 4.
 */
function sniffRawStore<TInput>(
  extract: ((input: TInput) => string | null | undefined) | undefined,
  rawInput: unknown,
): string | null {
  if (!extract) return null;
  try {
    const value = extract(rawInput as TInput);
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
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

/** Guards a command that operates on store-owned data. */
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
      //    store check in step 4 still runs on the parsed input.
      const rawExplicit = sniffRawStore(options.targetStoreFromInput, rawInput);
      try {
        if (rawExplicit) requireStorePermission(user, rawExplicit, ...options.permissions);
        else requireActiveStorePermission(user, ...options.permissions);
      } catch (error) {
        await denialAudit(user, options, options.permissions); // 6. denial audit
        throw error;
      }
      const parsed = options.schema.safeParse(rawInput); // 3. parse
      if (!parsed.success) {
        throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
      }
      // 4. authoritative target store from the parsed input, never from raw data
      const explicit = options.targetStoreFromInput?.(parsed.data) ?? null;
      const storeId = explicit ?? user.activeStoreId;
      if (explicit && explicit !== rawExplicit) {
        try {
          requireStorePermission(user, explicit, ...options.permissions);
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
