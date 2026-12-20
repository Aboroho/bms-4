import { NextResponse } from 'next/server';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { getPublicParcelStatus } from '@/features/courier/server';

/** Public parcel status, used by the demo tracking page and courier callbacks. */
async function getCourierStatus(request: Request) {
  const trackingCode = new URL(request.url).searchParams.get('trackingCode')?.trim();
  if (!trackingCode) return NextResponse.json({ error: 'trackingCode is required' }, { status: 400 });
  const consignment = await getPublicParcelStatus(trackingCode);
  if (!consignment) return NextResponse.json({ error: 'No parcel found for that tracking code' }, { status: 404 });
  return NextResponse.json({
    trackingCode: consignment.trackingCode,
    orderCode: consignment.order.code,
    provider: consignment.provider,
    status: consignment.status,
    courierStatus: consignment.order.courierStatus,
    bookedAt: consignment.submittedAt,
  });
}

export const GET = withApiCors(getCourierStatus);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET']);
}
