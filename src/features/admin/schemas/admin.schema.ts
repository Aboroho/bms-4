import { z } from 'zod';

const passwordSchema = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(128)
  .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), { message: 'Mix letters and numbers' });

const usernameSchema = z
  .string()
  .trim()
  .min(3, 'At least 3 characters')
  .max(40)
  .regex(/^[a-z0-9._-]+$/i, 'Letters, numbers, dot, dash or underscore only');

/** One explicit store role row: exactly one Store Role per store, never implicit. */
export const storeRoleRowSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  roleId: z.string().min(1, 'Choose a store role'),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2, 'Enter the person’s name').max(150),
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  username: usernameSchema,
  phone: z.string().trim().max(30).nullish().transform((value) => (value ? value : null)),
  /** Optional Global Role; store work is granted through `storeRoles`. */
  globalRoleId: z.string().trim().nullish().transform((value) => (value ? value : null)),
  /** Explicit per-store role rows. There is no silent all-store assignment. */
  storeRoles: z.array(storeRoleRowSchema).default([]),
  /** Protected flag; only Super Administrators may grant it. */
  isSuperAdmin: z.boolean().default(false),
  password: passwordSchema,
  mustChangePassword: z.boolean().default(true),
});

export const updateUserSchema = z.object({
  userId: z.string().min(1),
  name: z.string().trim().min(2).max(150),
  phone: z.string().trim().max(30).nullish().transform((value) => (value ? value : null)),
  globalRoleId: z.string().trim().nullish().transform((value) => (value ? value : null)),
  storeRoles: z.array(storeRoleRowSchema).default([]),
  isActive: z.boolean(),
  /** Protected flag; only Super Administrators may grant or revoke it. */
  isSuperAdmin: z.boolean().default(false),
});

export const resetPasswordSchema = z.object({
  userId: z.string().min(1),
  password: passwordSchema,
  mustChangePassword: z.boolean().default(true),
});

export const roleSchema = z.object({
  name: z.string().trim().min(2, 'Enter a role name').max(100),
  description: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  /** A role holds only permissions of its own scope. */
  scope: z.enum(['GLOBAL', 'STORE']),
  /**
   * **Direct** administrator selections only. The server derives the automatic
   * prerequisites from the catalogue itself — a browser-supplied closure is
   * never accepted, so this list is not the effective permission set.
   */
  permissions: z.array(z.string().min(1)).default([]),
  /**
   * The administrator's single pick for each `anyOf` dependency group, keyed by
   * the permission that needs it. Stored separately from the direct grants so a
   * chosen prerequisite is never mistaken for an independent selection.
   */
  dependencyChoices: z.record(z.string().min(1), z.string().min(1)).default({}),
});

export const updateRoleSchema = roleSchema.extend({
  roleId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
});

export const employeeSchema = z.object({
  employeeId: z.string().trim().nullish().transform((value) => (value ? value : undefined)),
  name: z.string().trim().min(2, 'Enter the employee’s name').max(150),
  phone: z.string().trim().max(30).nullish().transform((value) => (value ? value : null)),
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]).nullish().transform((value) => (value ? value : null)),
  address: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  designation: z.string().trim().max(100).nullish().transform((value) => (value ? value : null)),
  joinDate: z.string().trim().max(40).nullish().transform((value) => (value ? value : null)),
  userId: z.string().trim().nullish().transform((value) => (value ? value : null)),
  isActive: z.boolean().default(true),
});

export const toggleSchema = z.object({ id: z.string().min(1), isActive: z.boolean() });

// ---------------------------------------------------------------------------
// Store management
// ---------------------------------------------------------------------------

const storeCodeSchema = z
  .string()
  .trim()
  .min(2, 'Enter a store code')
  .max(30, 'Codes are at most 30 characters')
  .regex(/^[A-Za-z0-9_-]+$/, 'Letters, numbers, dash and underscore only');

/** Create/edit payload for the Store model's existing fields. */
export const storeSchema = z.object({
  storeId: z.string().trim().nullish().transform((value) => (value ? value : undefined)),
  name: z.string().trim().min(2, 'Enter the store name').max(150),
  code: storeCodeSchema,
  type: z.enum(['STORE', 'WAREHOUSE']),
  address: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  phone: z.string().trim().max(30).nullish().transform((value) => (value ? value : null)),
  defaultDeliveryCharge: z
    .union([z.literal(''), z.string().trim()])
    .nullish()
    .transform((value) => (value ? value : '0'))
    .refine((value) => /^\d{1,12}(\.\d{1,2})?$/.test(value), { message: 'Enter a valid amount' }),
});

export const storeIdSchema = z.object({ storeId: z.string().min(1) });

export const setStoreActiveSchema = z.object({ storeId: z.string().min(1), isActive: z.boolean() });

/** Permanent deletion requires the typed confirmation of name or code. */
export const permanentDeleteStoreSchema = z.object({
  storeId: z.string().min(1),
  confirmText: z.string().trim().min(1, 'Type the store name or code to confirm').max(200),
});
