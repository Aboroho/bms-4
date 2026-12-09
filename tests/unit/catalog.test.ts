import { describe, expect, it } from "vitest";
import { productSchema } from "@/features/catalog/schemas";
import { generatedVariantSku } from "@/features/catalog/sku";

const baseProduct = {
  title: "Everyday tote",
  slug: "everyday-tote",
  baseSku: "BAG-014",
  categoryId: "cat-1",
  sellingPrice: "120.00",
  status: "ACTIVE",
  variants: [{ sku: "BAG-014", label: "Default", attributeValueIds: [], status: "ACTIVE" }],
};

describe("catalog SKU generation", () => {
  const attributes = [{ id: "color", values: [{ id: "red", code: "RED" }, { id: "blue", code: "BLUE" }] }];

  it("keeps attribute suffixes when the base SKU is at the length limit", () => {
    const sku = generatedVariantSku("A".repeat(30), ["red"], attributes);
    expect(sku).toHaveLength(30);
    expect(sku.endsWith("-RED")).toBe(true);
  });

  it("produces distinct, length-bounded SKUs for long attribute codes", () => {
    const longAttributes = [{ id: "color", values: [{ id: "red", code: "R".repeat(32) }, { id: "blue", code: "B".repeat(32) }] }];
    const red = generatedVariantSku("BAG-".repeat(8), ["red"], longAttributes);
    const blue = generatedVariantSku("BAG-".repeat(8), ["blue"], longAttributes);
    expect(red).toHaveLength(30);
    expect(blue).toHaveLength(30);
    expect(red).not.toBe(blue);
  });

  it("keeps distinct generated SKUs when different attribute codes normalize to the same text", () => {
    const collidingCodes = [{ id: "color", values: [{ id: "underscore", code: "RED_BLUE" }, { id: "hyphen", code: "RED-BLUE" }] }];
    const underscore = generatedVariantSku("BAG-1", ["underscore"], collidingCodes);
    const hyphen = generatedVariantSku("BAG-1", ["hyphen"], collidingCodes);
    expect(underscore).not.toBe(hyphen);
    expect(underscore.length).toBeLessThanOrEqual(30);
    expect(hyphen.length).toBeLessThanOrEqual(30);
  });

  it("uses the base SKU for the no-attribute Default variant", () => {
    expect(generatedVariantSku(" bag-014 ", [], [])).toBe("BAG-014");
  });
});

describe("catalog product validation", () => {
  it("accepts the required single Default variant when no attributes are selected", () => {
    expect(productSchema.safeParse(baseProduct).success).toBe(true);
  });

  it("enforces the default-variant base SKU rule and reserves the base SKU for attribute-based products", () => {
    expect(productSchema.safeParse({ ...baseProduct, variants: [{ sku: "OTHER", label: "Default", attributeValueIds: [], status: "ACTIVE" }] }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, attributeIds: ["color"], variants: [{ sku: "bag-014", label: "Red", attributeValueIds: ["red"], status: "ACTIVE" }] }).success).toBe(false);
  });

  it("requires a category, positive selling price, and discount below the effective selling price", () => {
    expect(productSchema.safeParse({ ...baseProduct, categoryId: "" }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, sellingPrice: "0" }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, discountPrice: "120.00" }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, discountPrice: "119.99" }).success).toBe(true);
  });

  it("returns validation errors rather than throwing for malformed decimal input", () => {
    for (const input of [
      { ...baseProduct, sellingPrice: "" },
      { ...baseProduct, sellingPrice: "abc" },
      { ...baseProduct, discountPrice: "abc" },
      { ...baseProduct, currentCost: "-5" },
      { ...baseProduct, variants: [{ ...baseProduct.variants[0], sellingPrice: "abc" }] },
      { ...baseProduct, variants: [{ ...baseProduct.variants[0], currentCost: "abc", costMode: "OVERRIDE" }] },
    ]) {
      expect(() => productSchema.safeParse(input)).not.toThrow();
      expect(productSchema.safeParse(input).success).toBe(false);
    }
  });

  it("limits product SKUs to 30 uppercase-safe characters and rejects duplicate SKUs", () => {
    expect(productSchema.safeParse({ ...baseProduct, baseSku: "A".repeat(31), variants: [{ ...baseProduct.variants[0], sku: "A".repeat(31) }] }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, baseSku: "SKU_1", variants: [{ ...baseProduct.variants[0], sku: "SKU_1" }] }).success).toBe(false);
    const duplicateSku = { ...baseProduct, attributeIds: ["color"], variants: [
      { sku: "BAG-RED", label: "Red", attributeValueIds: ["red"], status: "ACTIVE" },
      { sku: "bag-red", label: "Red duplicate", attributeValueIds: ["blue"], status: "ACTIVE" },
    ] };
    expect(productSchema.safeParse(duplicateSku).success).toBe(false);
  });

  it("rejects duplicate combinations and products without an active variant", () => {
    const duplicated = { ...baseProduct, attributeIds: ["color"], variants: [
      { sku: "BAG-RED-1", label: "Red", attributeValueIds: ["red"], status: "ACTIVE" },
      { sku: "BAG-RED-2", label: "Red again", attributeValueIds: ["red"], status: "ACTIVE" },
    ] };
    expect(productSchema.safeParse(duplicated).success).toBe(false);
    const inactive = { ...baseProduct, variants: [{ sku: "BAG-014", label: "Default", attributeValueIds: [], status: "INACTIVE" }] };
    expect(productSchema.safeParse(inactive).success).toBe(false);
  });

  it("validates variant effective discounts and prevents more than 500 variants", () => {
    const invalidDiscount = { ...baseProduct, attributeIds: ["size"], variants: [{
      sku: "BAG-SMALL", label: "Small", attributeValueIds: ["small"], sellingPrice: "110", discountPrice: "120", status: "ACTIVE",
    }] };
    expect(productSchema.safeParse(invalidDiscount).success).toBe(false);
    const tooMany = {
      ...baseProduct,
      attributeIds: ["size"],
      variants: Array.from({ length: 501 }, (_, index) => ({ sku: `SKU-${index}`, label: `Size ${index}`, attributeValueIds: [`value-${index}`], status: "ACTIVE" as const })),
    };
    expect(productSchema.safeParse(tooMany).success).toBe(false);
  });

  it("accepts uploaded catalog image paths and HTTP(S) URLs, but rejects unsafe schemes and oversized galleries", () => {
    const uploadPath = "/uploads/catalog/7f9ca8b2-1e0a-42a8-91ab-d0b8d631b4cf.webp";
    expect(productSchema.safeParse({ ...baseProduct, primaryImageUrl: uploadPath }).success).toBe(true);
    expect(productSchema.safeParse({ ...baseProduct, primaryImageUrl: "https://images.example.test/product.jpg" }).success).toBe(true);
    expect(productSchema.safeParse({ ...baseProduct, primaryImageUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, images: Array.from({ length: 13 }, () => ({ url: "https://images.example.test/gallery.jpg" })) }).success).toBe(false);
  });

  it("enforces SEO and description limits", () => {
    expect(productSchema.safeParse({ ...baseProduct, seoTitle: "x".repeat(71) }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, seoDescription: "x".repeat(161) }).success).toBe(false);
    expect(productSchema.safeParse({ ...baseProduct, description: "x".repeat(5001) }).success).toBe(false);
  });
});
