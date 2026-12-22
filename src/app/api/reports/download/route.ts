import { NextResponse } from 'next/server';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';

import { toActionResult } from '@/lib/errors';
import { getExportForDownload } from '@/features/reports/server';
import { contentTypeOf } from '@/features/reports/server';
import { requireAnyPermission } from '@/lib/auth/authorize';
import { REPORT_FAMILY_KEYS } from '@/lib/permissions';

/** Streams a finished background export (spec 3). Owned by the requester. */
async function getReportDownload(request: Request) {
  try {
    const user = await requireAnyPermission(...REPORT_FAMILY_KEYS, 'reports.export');
    const token = new URL(request.url).searchParams.get('token');
    if (!token) return NextResponse.json({ error: 'Missing export token.' }, { status: 400 });
    const file = await getExportForDownload(user, token);
    return new NextResponse(file.content as unknown as BodyInit, {
      headers: {
        'content-type': contentTypeOf(file.format),
        'content-disposition': `attachment; filename="${file.fileName.replaceAll('"', '')}"`,
        'content-length': String(file.content.byteLength),
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    const result = toActionResult(error);
    if (result.ok) return NextResponse.json({ error: 'Download failed' }, { status: 500 });
    return NextResponse.json({ error: result.error }, { status: result.code === 'FORBIDDEN' ? 403 : 404 });
  }
}

export const GET = withApiCors(getReportDownload);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET']);
}

export const dynamic = 'force-dynamic';
