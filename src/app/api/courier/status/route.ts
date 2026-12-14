import { NextResponse } from 'next/server';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { prisma } from '@/lib/db';

/** Public parcel status, used by the demo tracking page and courier callbacks. */
async function getCourierStatus(request: Request) {
  const trackingCode = new URL(request.url).searchParams.get('trackingCode')?.trim();
  if (!trackingCode) return NextResponse.json({ error: 'trackingCode is required' }, { status: 400 });
  const booking = await prisma.courierBooking.findFirst({
    where: { trackingCode },
    orderBy: { submittedAt: 'desc' },
    select: {
      provider: true,
      trackingCode: true,
      status: true,
      submittedAt: true,
      cancelledAt: true,
      order: { select: { code: true, courierStatus: true } },
    },
  });
  if (!booking) return NextResponse.json({ error: 'No parcel found for that tracking code' }, { status: 404 });
  return NextResponse.json({
    trackingCode: booking.trackingCode,
    orderCode: booking.order.code,
    provider: booking.provider,
    status: booking.status,
    courierStatus: booking.order.courierStatus,
    bookedAt: booking.submittedAt,
    cancelledAt: booking.cancelledAt,
  });
}

export const GET = withApiCors(getCourierStatus);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET']);
}
