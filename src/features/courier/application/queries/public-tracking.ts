import 'server-only';

import { prisma } from '@/lib/db';

/** Public parcel status for the demo tracking page and courier callbacks. */
export async function getPublicParcelStatus(trackingCode: string) {
  return prisma.courierConsignment.findFirst({
    where: { trackingCode },
    select: { provider: true, trackingCode: true, status: true, submittedAt: true, order: { select: { code: true, courierStatus: true } } },
  });
}
