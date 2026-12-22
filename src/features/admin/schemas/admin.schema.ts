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

export const createUserSchema = z.object({
  name: z.string().trim().min(2, 'Enter the person’s name').max(150),
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  username: usernameSchema,
  phone: z.string().trim().max(30).nullish().transform((value) => (value ? value : null)),
  roleId: z.string().min(1, 'Choose a role'),
  storeIds: z.array(z.string().min(1)).default([]),
  /** Stores this person may take customer orders from. Independent of `storeIds`. */
  orderStoreIds: z.array(z.string().min(1)).default([]),
  /** Stores whose stock this person may read. Independent of `storeIds`. */
  stockViewStoreIds: z.array(z.string().min(1)).default([]),
  primaryStoreId: z.string().trim().nullish().transform((value) => (value ? value : null)),
  password: passwordSchema,
  mustChangePassword: z.boolean().default(true),
});

export const updateUserSchema = z.object({
  userId: z.string().min(1),
  name: z.string().trim().min(2).max(150),
  phone: z.string().trim().max(30).nullish().transform((value) => (value ? value : null)),
  roleId: z.string().min(1),
  storeIds: z.array(z.string().min(1)).default([]),
  /** Omitted keys keep the stored assignment: editing one never clears the other. */
  orderStoreIds: z.array(z.string().min(1)).optional(),
  stockViewStoreIds: z.array(z.string().min(1)).optional(),
  isActive: z.boolean(),
});

export const resetPasswordSchema = z.object({
  userId: z.string().min(1),
  password: passwordSchema,
  mustChangePassword: z.boolean().default(true),
});

export const roleSchema = z.object({
  name: z.string().trim().min(2, 'Enter a role name').max(100),
  description: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  permissions: z.array(z.string().min(1)).default([]),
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
