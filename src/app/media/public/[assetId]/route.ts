import { servePublicMediaAsset } from '@/features/media/server';

/**
 * Anonymous public image serving on the DEDICATED public media domain:
 *
 *   https://images.example.com/media/public/<assetId>
 *
 * Dokploy routes the `images` hostname (path /media, strip-path OFF) to this
 * same Next.js application, so this route shares everything — storage
 * provider, Media Manager records, streaming — with the authenticated
 * routes. It NEVER becomes an anonymous bypass on the regular BMS domain:
 * the request host must equal the configured `MEDIA_PUBLIC_BASE_URL` host,
 * and the asset must be explicitly PUBLIC, not deleted, and an `image/*`
 * MIME type. Every failure — disabled feature, wrong host, unknown,
 * private, deleted, non-image — is the same 404, so the endpoint never
 * reveals whether an ID exists.
 *
 * `MediaAsset` IDs are the stable public identity: renames, folder moves
 * and provider migrations never change the URL (the route always reads the
 * asset's current storage key). HEAD is supported; conditional requests are
 * answered by checksum ETag. The response carries a public CDN cache policy
 * with a short fresh lifetime (revocation propagates within max-age=300).
 */
async function getPublicMedia(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  return servePublicMediaAsset(request, assetId);
}

async function headPublicMedia(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  return servePublicMediaAsset(request, assetId);
}

export const GET = getPublicMedia;
export const HEAD = headPublicMedia;

// Deliberately no OPTIONS/CORS: anonymous public images are consumed as
// plain <img> srcs (cross-origin image loads need no CORS), and the endpoint
// must not become a scriptable cross-origin API.
