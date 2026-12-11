import 'server-only';

import { z } from 'zod';
import type { ActionResult } from '@/lib/errors';
import { DomainError, toActionResult, ValidationError } from '@/lib/errors';
import { requirePermission, type SessionUser } from '@/lib/auth/session';
import { recordPermissionDenied } from '@/lib/activity';
import type { PermissionKey } from '@/lib/permissions';

/**
 * Server Action wrapper: authenticates, authorises, validates input with Zod
 * and normalises errors into a predictable ActionResult. Business rules stay in
 * the feature services that the handler calls.
 */
export function guardedAction<S extends z.ZodTypeAny, T>(
  options: {
    permissions: PermissionKey[];
    schema: S;
    module: string;
    action: string;
    entityType?: string;
  },
  handler: (args: { input: z.infer<S>; user: SessionUser }) => Promise<T>,
): (rawInput: unknown) => Promise<ActionResult<T>> {
  return async (rawInput: unknown): Promise<ActionResult<T>> => {
    let user: SessionUser | null = null;
    try {
      try {
        user = await requirePermission(...options.permissions);
      } catch (error) {
        if (error instanceof DomainError && error.code === 'FORBIDDEN') {
          await recordPermissionDenied(null, {
            module: options.module,
            action: options.action,
            entityType: options.entityType ?? options.module,
            required: options.permissions,
          });
        }
        throw error;
      }
      const parsed = options.schema.safeParse(rawInput);
      if (!parsed.success) {
        const fieldErrors: Record<string, string[]> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path.join('.') || '_form';
          fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
        }
        throw new ValidationError('Please fix the highlighted fields.', fieldErrors);
      }
      const data = await handler({ input: parsed.data as z.infer<S>, user });
      return { ok: true, data };
    } catch (error) {
      return toActionResult(error);
    }
  };
}

/** Wrapper for actions with no input payload. */
export async function guardedNoInput<T>(
  options: { permissions: PermissionKey[]; module: string; action: string },
  handler: (args: { user: SessionUser }) => Promise<T>,
): Promise<ActionResult<T>> {
  try {
    const user = await requirePermission(...options.permissions);
    const data = await handler({ user });
    return { ok: true, data };
  } catch (error) {
    return toActionResult(error);
  }
}

/** Parses query/search params safely with a Zod object schema. */
export function parseSearchParams<T extends z.ZodTypeAny>(schema: T, params: Record<string, string | string[] | undefined>): z.infer<T> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    flat[key] = Array.isArray(value) ? value[0] ?? '' : value;
  }
  return schema.parse(flat);
}
