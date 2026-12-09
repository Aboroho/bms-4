import { z } from "zod";

const positiveInteger = z.number().int().positive().max(100000);

export const adjustmentSchema = z.object({
  storeId: z.string().min(1),
  variantId: z.string().min(1),
  bucket: z.enum(["SELLABLE", "DAMAGED_WRITE_OFF"]),
  direction: z.enum(["INCREASE", "DECREASE"]),
  quantity: positiveInteger,
  reason: z.enum(["STOCK_COUNT_CORRECTION", "LOST", "FOUND", "SAMPLE_OR_GIFT", "WRITE_OFF_DAMAGED", "OTHER"]),
  note: z.string().max(1000).optional().default(""),
  overrideNegative: z.boolean().default(false),
  idempotencyKey: z.string().uuid(),
}).superRefine((data, ctx) => {
  if (data.reason === "OTHER" && data.note.trim().length < 5) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["note"], message: "Add a note of at least 5 characters for Other." });
  if (data.bucket === "DAMAGED_WRITE_OFF" && (data.direction !== "DECREASE" || data.reason !== "WRITE_OFF_DAMAGED")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reason"], message: "Damaged stock can only be decreased with a Write-off damaged reason." });
  }
  if (data.bucket === "SELLABLE" && data.reason === "WRITE_OFF_DAMAGED") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reason"], message: "Write-off damaged is only used for damaged stock." });
  }
});

export type AdjustmentInput = z.infer<typeof adjustmentSchema>;
