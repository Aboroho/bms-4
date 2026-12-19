'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { guardedAction } from '@/lib/action-guard';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { requirePermission } from '@/lib/auth/session';
import { customerLookupSchema, customerSchema, customerSearchSchema } from '@/features/customers/schemas/customers.schema';
import { archiveCustomer, bulkSetCustomerStatus, createCustomer, deleteCustomer, restoreCustomer, updateCustomer } from '@/features/customers/application/commands';
import { findCustomersByPhone, pendingOrdersForPhone, searchCustomers, getCustomer } from '@/features/customers/application/queries';

export const createCustomerAction = guardedAction(
  { permissions: ['customers.create'], schema: customerSchema, module: 'customers', action: 'CREATE', entityType: 'Customer' },
  async ({ input, user }) => {
    const result = await createCustomer(user, input);
    revalidatePath('/customers');
    revalidatePath('/orders/new');
    return result;
  },
);

export const updateCustomerAction = guardedAction(
  {
    permissions: ['customers.edit'],
    schema: customerSchema.extend({ id: z.string().min(1) }),
    module: 'customers',
    action: 'UPDATE',
    entityType: 'Customer',
  },
  async ({ input, user }) => {
    await updateCustomer(user, { ...input, id: input.id });
    revalidatePath('/customers');
    revalidatePath(`/customers/${input.id}`);
    return { id: input.id };
  },
);

export const archiveCustomerAction = guardedAction(
  { permissions: ['customers.archive'], schema: z.object({ id: z.string().min(1), reason: z.string().trim().min(5).max(500) }), module: 'customers', action: 'ARCHIVE', entityType: 'Customer' },
  async ({ input, user }) => {
    await archiveCustomer(user, input.id, input.reason);
    revalidatePath('/customers');
    revalidatePath(`/customers/${input.id}`);
    return { id: input.id };
  },
);

export const restoreCustomerAction = guardedAction(
  { permissions: ['customers.restore'], schema: z.object({ id: z.string().min(1) }), module: 'customers', action: 'RESTORE', entityType: 'Customer' },
  async ({ input, user }) => {
    await restoreCustomer(user, input.id);
    revalidatePath('/customers');
    revalidatePath(`/customers/${input.id}`);
    return { id: input.id };
  },
);

export const deleteCustomerAction = guardedAction(
  { permissions: ['customers.delete'], schema: z.object({ id: z.string().min(1), reason: z.string().trim().min(5).max(500) }), module: 'customers', action: 'DELETE', entityType: 'Customer' },
  async ({ input, user }) => {
    await deleteCustomer(user, input.id, input.reason);
    revalidatePath('/customers');
    return { id: input.id };
  },
);

export async function lookupCustomersAction(rawInput: unknown): Promise<ActionResult<Awaited<ReturnType<typeof findCustomersByPhone>>>> {
  try {
    await requirePermission('customers.view', 'orders.create');
    const parsed = customerLookupSchema.safeParse(rawInput);
    if (!parsed.success) return ok([]);
    return ok(await findCustomersByPhone(parsed.data.phone));
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Orders already open on a phone number, checked before a new order is taken.
 * Requires the same access as the phone lookup: taking an order is enough.
 */
export async function pendingOrdersAction(rawInput: unknown): Promise<ActionResult<Awaited<ReturnType<typeof pendingOrdersForPhone>>>> {
  try {
    await requirePermission('customers.view', 'orders.create');
    const parsed = customerSearchSchema.safeParse({ query: (rawInput as { phone?: string })?.phone ?? '' });
    if (!parsed.success) return ok([]);
    const excludeOrderId = (rawInput as { excludeOrderId?: string })?.excludeOrderId;
    return ok(await pendingOrdersForPhone(parsed.data.query, excludeOrderId));
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Search customers by phone, name or code while taking an order. Same
 * permissions as the phone lookup: you need to be able to see customers, or be
 * someone who takes orders.
 */
export async function searchCustomersAction(rawInput: unknown): Promise<ActionResult<Awaited<ReturnType<typeof searchCustomers>>>> {
  try {
    await requirePermission('customers.view', 'orders.create');
    const parsed = customerSearchSchema.safeParse(rawInput);
    if (!parsed.success) return ok([]);
    return ok(await searchCustomers(parsed.data.query));
  } catch (error) {
    return toActionResult(error);
  }
}

export async function getCustomerAction(id: string): Promise<ActionResult<Awaited<ReturnType<typeof getCustomer>>>> {
  try {
    await requirePermission('customers.view');
    return ok(await getCustomer(id));
  } catch (error) {
    return toActionResult(error);
  }
}

export const bulkCustomerStatusAction = guardedAction(
  {
    permissions: ['customers.edit'],
    schema: z.object({
      ids: z.array(z.string().min(1)).min(1).max(200),
      status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']),
      reason: z.string().trim().max(500).optional(),
    }),
    module: 'customers',
    action: 'BULK_STATUS',
    entityType: 'Customer',
  },
  async ({ input, user }) => {
    const result = await bulkSetCustomerStatus(user, input);
    revalidatePath('/customers');
    return result;
  },
);
