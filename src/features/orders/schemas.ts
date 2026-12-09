import Decimal from "decimal.js";
import { z } from "zod";

const moneyString = z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Enter an amount with up to two decimal places.");
const optionalMoney = z.string().trim().default("").refine((value) => value === "" || /^\d{1,10}(?:\.\d{1,2})?$/.test(value), "Enter an amount with up to two decimal places.");

export const orderCreateSchema = z.object({
  channel: z.enum(["FACEBOOK", "IN_STORE", "OTHER"]),
  orderAt: z.string().min(1),
  storeId: z.string().min(1),
  internalNote: z.string().max(5000).default(""),
  courierNote: z.string().max(2000).default(""),
  customerId: z.string().optional().default(""),
  customerName: z.string().trim().max(150).default(""),
  phone: z.string().trim().max(32).default(""),
  alternatePhone: z.string().trim().max(32).default(""),
  addressId: z.string().optional().default(""),
  addressLine: z.string().trim().max(2000).default(""),
  district: z.string().trim().max(100).default(""),
  area: z.string().trim().max(100).default(""),
  saveAddress: z.boolean().default(false),
  deliveryCharge: optionalMoney,
  orderDiscountType: z.enum(["FIXED", "PERCENT"]).nullable().default(null),
  orderDiscountValue: optionalMoney,
  idempotencyKey: z.string().uuid(),
  lines: z.array(z.object({
    variantId: z.string().min(1),
    quantity: z.number().int().positive().max(100000),
    unitPrice: moneyString,
    discountType: z.enum(["FIXED", "PERCENT"]).nullable().default(null),
    discountValue: optionalMoney,
  })).min(1, "Add at least one product."),
}).superRefine((data, ctx) => {
  if (data.orderAt && new Date(data.orderAt).getTime() > Date.now()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["orderAt"], message: "Order date cannot be in the future." });
  if (data.channel !== "IN_STORE") {
    if (!data.customerName.trim() && !data.customerId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["customerName"], message: "Customer name is required for online orders." });
    if (!data.phone.trim() && !data.customerId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["phone"], message: "Customer phone is required for online orders." });
    if ((!data.addressId && !data.addressLine.trim()) || !data.district.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["addressLine"], message: "Address and district are required for online orders." });
  }
  if (data.channel === "IN_STORE" && data.deliveryCharge && new Decimal(data.deliveryCharge).gt(0)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["deliveryCharge"], message: "In-store orders do not have a delivery charge." });
  if (data.orderDiscountType && data.orderDiscountValue === "") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["orderDiscountValue"], message: "Enter an order discount amount." });
  const ids = new Set<string>();
  data.lines.forEach((line, index) => {
    if (ids.has(line.variantId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines", index, "variantId"], message: "A variant can only be added once. Increase its quantity instead." });
    ids.add(line.variantId);
    if (line.discountType && line.discountValue === "") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lines", index, "discountValue"], message: "Enter a discount amount." });
  });
});

export type OrderCreateInput = z.infer<typeof orderCreateSchema>;
