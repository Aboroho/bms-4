import { z } from 'zod';
import { canonicalDistrict, isKnownDistrict } from '@/lib/geo/bd-locations';
import { moneyString } from '@/lib/validation/primitives';
import {
  MAX_DELIVERY_CHARGE,
  MAX_DELIVERY_GROUP_DISTRICTS,
  MAX_DELIVERY_PRIORITY,
  MIN_DELIVERY_PRIORITY,
} from '@/features/store-delivery/domain/store-delivery.policy';

/** A non-negative amount with at most two decimals. */
export const deliveryChargeAmount = moneyString
  .refine((value) => value !== '', 'Enter a delivery charge.')
  .refine((value) => Number(value) >= 0, 'A delivery charge cannot be negative.')
  .refine((value) => Number(value) <= Number(MAX_DELIVERY_CHARGE), `Keep the charge at or below ${MAX_DELIVERY_CHARGE}.`);

/** A known Bangladesh district, stored with its official spelling. */
export const deliveryDistrictField = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .refine((district) => isKnownDistrict(canonicalDistrict(district)), 'Choose a valid Bangladesh district.')
  .transform((district) => canonicalDistrict(district));

const groupName = z.string().trim().min(1, 'Name this delivery group.').max(80);
const groupPriority = z.coerce
  .number()
  .int()
  .min(MIN_DELIVERY_PRIORITY, `Priority must be at least ${MIN_DELIVERY_PRIORITY}.`)
  .max(MAX_DELIVERY_PRIORITY, `Priority must be at most ${MAX_DELIVERY_PRIORITY}.`);

export const updateStoreDeliveryDefaultSchema = z
  .object({ storeId: z.string().min(1), defaultDeliveryCharge: deliveryChargeAmount })
  .strict();

export const createStoreDeliveryGroupSchema = z
  .object({
    storeId: z.string().min(1),
    name: groupName,
    priority: groupPriority,
    deliveryCharge: deliveryChargeAmount,
    districts: z
      .array(deliveryDistrictField)
      .min(1, 'Assign at least one district.')
      .max(MAX_DELIVERY_GROUP_DISTRICTS, `Assign at most ${MAX_DELIVERY_GROUP_DISTRICTS} districts per group.`)
      .refine(
        (districts) => new Set(districts.map((district) => district.toLowerCase())).size === districts.length,
        'A district may appear only once in a group.',
      ),
  })
  .strict();

export const updateStoreDeliveryGroupSchema = createStoreDeliveryGroupSchema
  .omit({ storeId: true })
  .extend({ groupId: z.string().min(1) })
  .strict();

export const deleteStoreDeliveryGroupSchema = z.object({ groupId: z.string().min(1) }).strict();

export const moveStoreDeliveryGroupSchema = z
  .object({ groupId: z.string().min(1), direction: z.enum(['up', 'down']) })
  .strict();

export const previewStoreDeliveryRatesSchema = z.object({ storeId: z.string().min(1) }).strict();

export type UpdateStoreDeliveryDefaultInput = z.infer<typeof updateStoreDeliveryDefaultSchema>;
export type CreateStoreDeliveryGroupInput = z.infer<typeof createStoreDeliveryGroupSchema>;
export type UpdateStoreDeliveryGroupInput = z.infer<typeof updateStoreDeliveryGroupSchema>;
export type MoveStoreDeliveryGroupInput = z.infer<typeof moveStoreDeliveryGroupSchema>;
