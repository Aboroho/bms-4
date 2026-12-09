import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getActor } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = new Map([
  ["image/jpeg", { extension: "jpg", signature: (bytes: Buffer) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff }],
  ["image/png", { extension: "png", signature: (bytes: Buffer) => bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }],
  ["image/webp", { extension: "webp", signature: (bytes: Buffer) => bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" }],
]);

export async function POST(request: Request) {
  const actor = await getActor();
  if (!actor) return Response.json({ message: "Authentication required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (!hasPermission(actor, "products.create") && !hasPermission(actor, "products.edit")) {
    return Response.json({ message: "Product permission required." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_BYTES + 64 * 1024) return Response.json({ message: "Images must be 5 MB or smaller." }, { status: 413, headers: { "Cache-Control": "no-store" } });
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ message: "Choose an image file." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  if (file.size === 0 || file.size > MAX_BYTES) return Response.json({ message: "Images must be 5 MB or smaller." }, { status: 413, headers: { "Cache-Control": "no-store" } });
  const type = TYPES.get(file.type);
  if (!type) return Response.json({ message: "Upload a JPG, PNG or WebP image." }, { status: 415, headers: { "Cache-Control": "no-store" } });
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length !== file.size || !type.signature(bytes)) return Response.json({ message: "The file contents do not match a supported image format." }, { status: 415, headers: { "Cache-Control": "no-store" } });
  const filename = `${randomUUID()}.${type.extension}`;
  const directory = path.join(process.cwd(), "public", "uploads", "catalog");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, filename), bytes, { flag: "wx", mode: 0o644 });
  return Response.json({ url: `/uploads/catalog/${filename}` }, { headers: { "Cache-Control": "no-store" } });
}
