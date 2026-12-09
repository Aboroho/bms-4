import { getActor } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

function denied(actor: Awaited<ReturnType<typeof getActor>>) {
  if (!actor) return Response.json({ available: false, message: "Authentication required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (!hasPermission(actor, "products.create") && !hasPermission(actor, "products.edit")) {
    return Response.json({ available: false, message: "Product permission required." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return null;
}

export async function GET(request: Request) {
  const actor = await getActor();
  const error = denied(actor);
  if (error) return error;
  const url = new URL(request.url);
  const type = url.searchParams.get("type");
  const value = (url.searchParams.get("value") ?? "").trim();
  const productId = url.searchParams.get("productId") ?? undefined;
  if (!value || value.length > 2048 || (type !== "slug" && type !== "sku")) {
    return Response.json({ available: false, message: "Provide a value to check." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (productId !== undefined && (!productId.trim() || productId.length > 191)) {
    return Response.json({ available: false, message: "Invalid product identifier." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (type === "slug" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.toLowerCase())) {
    return Response.json({ available: false, message: "Use lowercase letters, numbers and hyphens for the slug." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (type === "sku" && !/^[A-Za-z0-9-]{1,30}$/.test(value)) {
    return Response.json({ available: false, message: "SKU must contain 1–30 letters, numbers or hyphens." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const normalizedProductId = productId?.trim();
  if (type === "slug") {
    const existing = await prisma.product.findFirst({ where: { slug: value.toLowerCase(), ...(normalizedProductId ? { id: { not: normalizedProductId } } : {}) }, select: { id: true } });
    return Response.json({ available: !existing }, { headers: { "Cache-Control": "no-store" } });
  }
  const sku = value.toUpperCase();
  const [product, variant, reservation] = await Promise.all([
    prisma.product.findFirst({ where: { baseSku: sku, ...(normalizedProductId ? { id: { not: normalizedProductId } } : {}) }, select: { id: true } }),
    prisma.variant.findFirst({ where: { sku, ...(normalizedProductId ? { productId: { not: normalizedProductId } } : {}) }, select: { id: true } }),
    prisma.catalogSku.findFirst({ where: { sku, ...(normalizedProductId ? { productId: { not: normalizedProductId } } : {}) }, select: { id: true } }),
  ]);
  return Response.json({ available: !product && !variant && !reservation }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > 64 * 1024) return Response.json({ message: "SKU check request is too large." }, { status: 413, headers: { "Cache-Control": "no-store" } });
  const actor = await getActor();
  const error = denied(actor);
  if (error) return error;

  const body = await request.json().catch(() => null) as { type?: unknown; values?: unknown; productId?: unknown } | null;
  if (body?.type !== "sku" || !Array.isArray(body.values) || body.values.length < 1 || body.values.length > 501) {
    return Response.json({ message: "Provide between 1 and 501 SKUs to check." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (body.values.some((value) => typeof value !== "string" || !/^[A-Za-z0-9-]{1,30}$/.test(value.trim()))) {
    return Response.json({ message: "Each SKU must contain 1–30 letters, numbers or hyphens." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (body.productId !== undefined && (typeof body.productId !== "string" || !body.productId.trim() || body.productId.length > 191)) {
    return Response.json({ message: "Invalid product identifier." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const values = [...new Set((body.values as string[]).map((value) => value.trim().toUpperCase()))];
  const productId = typeof body.productId === "string" ? body.productId.trim() : undefined;
  const [products, variants, reservations] = await Promise.all([
    prisma.product.findMany({ where: { baseSku: { in: values }, ...(productId ? { id: { not: productId } } : {}) }, select: { baseSku: true } }),
    prisma.variant.findMany({ where: { sku: { in: values }, ...(productId ? { productId: { not: productId } } : {}) }, select: { sku: true } }),
    prisma.catalogSku.findMany({ where: { sku: { in: values }, ...(productId ? { productId: { not: productId } } : {}) }, select: { sku: true } }),
  ]);
  const taken = new Set([...products.map(({ baseSku }) => baseSku), ...variants.map(({ sku }) => sku), ...reservations.map(({ sku }) => sku)].map((sku) => sku.toUpperCase()));
  const availability = Object.fromEntries(values.map((sku) => [sku, !taken.has(sku)]));
  return Response.json({ availability }, { headers: { "Cache-Control": "no-store" } });
}
