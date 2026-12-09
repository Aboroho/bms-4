import Decimal from "decimal.js";
import { z } from "zod";

const moneyField = z.string().trim().default("").refine((value) => value === "" || /^\d{1,10}(?:\.\d{1,2})?$/.test(value), "Enter an amount with up to two decimal places.");

export const purchaseSchema = z.object({
  supplierId: z.string().min(1, "Choose a supplier."),
  storeId: z.string().min(1, "Choose a receiving store."),
  purchasedAt: z.string().min(1, "Purchase date is required."),
  invoiceNumber: z.string().trim().max(100).default(""),
  note: z.string().max(3000).default(""),
  idempotencyKey: z.string().uuid(),
  lines: z.array(z.object({ variantId: z.string().min(1), quantity: z.number().int().positive().max(100000), plannedUnitCost: moneyField })).min(1, "Add at least one purchase line."),
}).superRefine((data, ctx) => {
  const seen = new Set<string>();
  data.lines.forEach((line, index) => {
    if (seen.has(line.variantId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines", index, "variantId"], message: "A variant can only appear once in a purchase." });
    seen.add(line.variantId);
    if (line.plannedUnitCost && new Decimal(line.plannedUnitCost).isNegative()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines", index, "plannedUnitCost"], message: "Planned unit cost cannot be negative." });
  });
});

export const receivePurchaseSchema = z.object({
  purchaseId: z.string().min(1),
  storeId: z.string().min(1),
  receivedAt: z.string().min(1),
  note: z.string().max(1000).default(""),
  overReceive: z.boolean().default(false),
  overReceiveReason: z.string().trim().max(500).default(""),
  idempotencyKey: z.string().uuid(),
  lines: z.array(z.object({ purchaseLineId: z.string().min(1), quantity: z.number().int().nonnegative().max(100000), actualUnitCost: moneyField })),
}).superRefine((data, ctx) => {
  if (!data.lines.some((line) => line.quantity > 0)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines"], message: "Receive at least one unit." });
  data.lines.forEach((line, index) => {
    if (line.quantity > 0 && line.actualUnitCost === "") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines", index, "actualUnitCost"], message: "Actual unit cost is required for received quantities." });
    if (line.actualUnitCost && new Decimal(line.actualUnitCost).isNegative()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines", index, "actualUnitCost"], message: "Actual unit cost cannot be negative." });
  });
  if (data.overReceive && data.overReceiveReason.length < 5) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["overReceiveReason"], message: "A reason of at least 5 characters is required for over-receiving." });
});

export type PurchaseInput = z.infer<typeof purchaseSchema>;
export type ReceivePurchaseInput = z.infer<typeof receivePurchaseSchema>;
