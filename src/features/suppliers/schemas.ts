import { z } from "zod";

export const supplierSchema = z.object({
  name: z.string().trim().min(2, "Supplier name must contain at least 2 characters.").max(150),
  contactPerson: z.string().trim().max(150).default(""),
  phone: z.string().trim().max(32).default(""),
  email: z.string().trim().max(191).refine((value) => !value || z.string().email().safeParse(value).success, "Enter a valid supplier email address.").default(""),
  address: z.string().trim().max(5000).default(""),
  note: z.string().trim().max(5000).default(""),
  status: z.enum(["ACTIVE", "INACTIVE", "ARCHIVED"]).default("ACTIVE"),
});

export type SupplierInput = z.infer<typeof supplierSchema>;
