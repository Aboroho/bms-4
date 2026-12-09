import { z } from "zod";

const customerBaseSchema = z.object({
  name: z.string().trim().min(2, "Customer name must contain at least 2 characters.").max(150),
  phone: z.string().trim().max(32).default(""),
  alternatePhone: z.string().trim().max(32).default(""),
  note: z.string().trim().max(5000).default(""),
  addressLabel: z.string().trim().max(80).default(""),
  addressLine: z.string().trim().max(2000).default(""),
  district: z.string().trim().max(100).default(""),
  area: z.string().trim().max(100).default(""),
});

function validateAddress(input: { addressLine: string; district: string }, context: z.RefinementCtx) {
  if (Boolean(input.addressLine) !== Boolean(input.district)) {
    context.addIssue({ code: "custom", path: [input.addressLine ? "district" : "addressLine"], message: "Provide both the address and district, or leave both blank." });
  }
}

export const customerCreateSchema = customerBaseSchema.extend({
  storeId: z.string().min(1, "Choose a store."),
}).superRefine(validateAddress);

export const customerUpdateSchema = customerBaseSchema.extend({
  version: z.number().int().positive(),
}).superRefine(validateAddress);

export const customerStatusSchema = z.object({ customerId: z.string().min(1), version: z.number().int().positive(), status: z.enum(["ACTIVE", "ARCHIVED"]) });

export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;
export type CustomerUpdateInput = z.infer<typeof customerUpdateSchema>;
export type CustomerStatusInput = z.infer<typeof customerStatusSchema>;
