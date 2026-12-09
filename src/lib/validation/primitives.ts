import { z } from 'zod';
import { isValidPhone, normalizePhone } from './phone';

/** Zod primitives shared by every feature schema. */

export const moneyString = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === 'number' ? v.toFixed(2) : v.trim()))
  .refine((v) => v === '' || /^-?\d+(\.\d{1,2})?$/.test(v), { message: 'Enter a valid amount with up to 2 decimals' });

export const optionalMoney = z
  .union([moneyString, z.null()])
  .transform((v) => (v === '' || v === undefined || v === null ? null : v))
  .refine((v) => v === null || Number(v) >= 0, { message: 'Amount cannot be negative' });

export const requiredMoney = moneyString.refine((v) => v !== '' && Number(v) >= 0, { message: 'Enter a valid non-negative amount' });

export const wholeNumber = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === 'number' ? v : Number(v)))
  .refine((v) => Number.isInteger(v), { message: 'Must be a whole number' });

export const positiveInt = wholeNumber.refine((v) => v > 0, { message: 'Must be greater than zero' });
export const nonNegativeInt = wholeNumber.refine((v) => v >= 0, { message: 'Cannot be negative' });

export const phoneField = z
  .string()
  .trim()
  .min(1, 'Phone number is required')
  .refine(isValidPhone, { message: 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)' })
  .transform((v) => normalizePhone(v) ?? v);

export const optionalPhoneField = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? normalizePhone(v) : null))
  .refine((v) => v === null || !v || isValidPhone(v), { message: 'Enter a valid Bangladeshi mobile number' });

export const reasonField = z
  .string()
  .trim()
  .min(5, 'Please provide at least 5 characters')
  .max(500, 'Maximum 500 characters');

/**
 * Optional free text. `null` is accepted alongside `undefined` because forms and
 * callers clear a field by sending null, not by omitting it.
 */
export const optionalReason = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .transform((v) => (v ? v : null));

export const optionalText = (max = 500) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const idSchema = z.string().min(1, 'Required');

export const dateInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date')
  .or(z.literal(''));

export const idempotencyKey = z.string().min(8).max(120).optional();

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
