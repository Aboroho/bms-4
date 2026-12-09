import { z } from "zod";

export const storeSchema = z.object({
  code: z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/, "Store code may contain letters, numbers, hyphens and underscores only."),
  name: z.string().trim().min(2).max(150),
  type: z.enum(["STORE", "WAREHOUSE"]),
  address: z.string().trim().max(5000).default(""),
  phone: z.string().trim().max(32).default(""),
  status: z.enum(["ACTIVE", "INACTIVE", "ARCHIVED"]),
});

export type StoreInput = z.infer<typeof storeSchema>;
