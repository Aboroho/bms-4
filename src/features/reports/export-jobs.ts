import 'server-only';

import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/db';
import type { SessionUser } from '@/lib/auth/session';
import { ForbiddenError, NotFoundError, DomainError } from '@/lib/errors';
import { raiseNotification } from '@/lib/notifications';
import { canRunReport, runReport, scopeReportFilters, type ReportFilters, type ReportRange } from '@/features/reports/engine';
import { exportBytes, reportFileName, type ExportFormat } from '@/features/reports/export';
import { reportBySlug } from '@/features/reports/catalogue';

/**
 * Background exports (spec 3: "very large exports run in the background and
 * notify the user when ready").
 *
 * The queue lives in the database on purpose: this project has no worker
 * process, and a report job is small enough that a small batch per request is
 * enough to drain it. A job stores the finished bytes so the notification can
 * point at a download that works even after the tab is gone, and the file is
 * purged a day later.
 */

const EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;

export function serializeFilters(filters: ReportFilters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) params.set(key, value.join(','));
    else params.set(key, String(value));
  }
  return params.toString();
}

export function parseFilters(query: string | null | undefined): ReportFilters {
  const params = new URLSearchParams(query ?? '');
  const storeIds = params.get('storeIds');
  return {
    storeIds: storeIds === null ? null : storeIds ? storeIds.split(',').filter(Boolean) : [],
    channel: params.get('channel'),
    categoryId: params.get('categoryId'),
    brandId: params.get('brandId'),
    status: params.get('status'),
    stockStatus: params.get('stockStatus'),
    movementType: params.get('movementType'),
    supplierId: params.get('supplierId'),
    courier: params.get('courier'),
    paymentStatus: params.get('paymentStatus'),
    reason: params.get('reason'),
    groupBy: (params.get('groupBy') as ReportFilters['groupBy']) ?? null,
  };
}

export async function enqueueExport(
  user: SessionUser,
  input: { slug: string; format: ExportFormat; range: ReportRange; filters: ReportFilters },
): Promise<{ token: string; queued: boolean }> {
  const definition = reportBySlug(input.slug);
  if (!definition) throw new NotFoundError('Report');
  if (!user.isAdministrator && !user.permissions.has('reports.export')) {
    throw new ForbiddenError('You do not have permission to export reports.');
  }
  if (!canRunReport(user, definition)) throw new ForbiddenError('That report is not available to you.');
  const filters = scopeReportFilters(user, input.filters);
  const token = randomUUID();
  await prisma.reportExport.create({
    data: {
      token,
      userId: user.id,
      userName: user.name,
      reportSlug: definition.slug,
      title: definition.title,
      format: input.format,
      rangeFrom: input.range.from,
      rangeTo: input.range.to,
      query: serializeFilters(filters),
      status: 'QUEUED',
      fileName: reportFileName({ definition, table: { columns: [], rows: [] }, headline: [] }, input.range, input.format),
    },
  });
  // Kick the worker. It is awaited by the caller when it can afford the time;
  // the queue is durable either way, so a crash here only delays the file, it
  // never loses it (the exports page can drain it again).
  try {
    await processQueue();
  } catch {
    // A failed drain leaves the row QUEUED; the next visit picks it up.
  }
  return { token, queued: true };
}

let running: Promise<{ processed: number }> | null = null;

/**
 * Drains queued exports. Safe to call from anywhere: concurrent callers share
 * the one in-flight run instead of silently doing nothing, so a request that
 * queues a job can always await its own completion.
 */
export function processQueue(): Promise<{ processed: number }> {
  if (running) return running;
  running = drainQueue().finally(() => {
    running = null;
  });
  return running;
}

async function drainQueue(): Promise<{ processed: number }> {
  let processed = 0;
  // Expire old files first so the table does not grow forever.
  await prisma.reportExport.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - EXPIRE_AFTER_MS) } } });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const job = await prisma.reportExport.findFirst({ where: { status: 'QUEUED' }, orderBy: { createdAt: 'asc' } });
    if (!job) break;
    await prisma.reportExport.update({ where: { id: job.id }, data: { status: 'RUNNING' } });
    // The job runs with the requesting user's permission profile, never more.
    const sessionUser = await loadSessionUser(job.userId);
    if (!sessionUser) {
      await prisma.reportExport.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'The user no longer has access to reports.' } });
      continue;
    }
    try {
      const result = await runReport(sessionUser, job.reportSlug, parseFilters(job.query), { from: job.rangeFrom, to: job.rangeTo });
      if (!result) throw new DomainError('The report is no longer available to this user.', 'FORBIDDEN');
      const format = job.format as ExportFormat;
      const bytes = exportBytes(result, { from: job.rangeFrom, to: job.rangeTo }, format);
      const buffer = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes);
      const fileName = reportFileName(result, { from: job.rangeFrom, to: job.rangeTo }, format);
      await prisma.$transaction(async (tx) => {
        // The MariaDB adapter sends Bytes through the text-query API, where raw
        // Buffer parameters are not binary-safe. Bind only base64 text and let
        // the database decode it into the LongBlob column.
        await tx.$executeRaw`UPDATE \`ReportExport\` SET \`content\` = FROM_BASE64(${buffer.toString('base64')}) WHERE \`id\` = ${job.id}`;
        await tx.reportExport.update({
          where: { id: job.id },
          data: {
            status: 'READY',
            rowCount: result.table.rows.length,
            byteSize: buffer.byteLength,
            fileName,
            completedAt: new Date(),
          },
        });
      });
      await raiseNotification({
        code: 'REPORT_EXPORT_READY',
        title: `${result.definition.title} export is ready`,
        body: `${result.table.rows.length} rows · ${job.rangeFrom} to ${job.rangeTo}`,
        severity: 'INFO',
        link: '/reports/exports',
        entityType: 'ReportExport',
        entityId: job.token,
      });
      processed += 1;
    } catch (error) {
      await prisma.reportExport.update({
        where: { id: job.id },
        data: { status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 500) : 'Export failed.' },
      });
    }
  }
  return { processed };
}

async function loadSessionUser(userId: string) {
  const record = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      phone: true,
      image: true,
      isActive: true,
      mustChangePassword: true,
      themePreference: true,
      primaryStoreId: true,
      roleId: true,
      role: { select: { name: true, isAdministrator: true, rolePermissions: { select: { permission: { select: { key: true } } } } } },
      stores: { select: { storeId: true } },
    },
  });
  if (!record || !record.isActive) return null;
  const permissions = new Set(record.role.rolePermissions.map((entry) => entry.permission.key));
  if (!record.role.isAdministrator && (!permissions.has('reports.view') || !permissions.has('reports.export'))) return null;
  const session: SessionUser = {
    id: record.id,
    name: record.name,
    email: record.email,
    username: record.username ?? record.email,
    phone: record.phone,
    image: record.image,
    roleId: record.roleId,
    roleName: record.role.name,
    isAdministrator: record.role.isAdministrator,
    permissions: permissions as SessionUser['permissions'],
    storeIds: record.role.isAdministrator ? [] : record.stores.map((entry) => entry.storeId),
    primaryStoreId: record.primaryStoreId,
    mustChangePassword: record.mustChangePassword,
    themePreference: record.themePreference,
  };
  return session;
}

export async function getExportForDownload(user: SessionUser, token: string) {
  const job = await prisma.reportExport.findUnique({ where: { token } });
  if (!job) throw new NotFoundError('Export');
  // An export belongs to the person who asked for it, and to administrators.
  if (job.userId !== user.id && !user.isAdministrator) throw new DomainError('That export belongs to someone else.', 'FORBIDDEN');
  if (!user.isAdministrator && !user.permissions.has('reports.export')) {
    throw new DomainError('You no longer have permission to export reports.', 'FORBIDDEN');
  }
  const definition = reportBySlug(job.reportSlug);
  if (!definition || !canRunReport(user, definition)) {
    throw new DomainError('You no longer have permission to access this report export.', 'FORBIDDEN');
  }
  if (!user.isAdministrator) {
    const scopedStores = parseFilters(job.query).storeIds;
    if (!scopedStores || scopedStores.some((storeId) => !user.storeIds.includes(storeId))) {
      throw new DomainError('You no longer have access to all stores included in this export.', 'FORBIDDEN');
    }
  }
  if (job.status !== 'READY' || !job.content) throw new DomainError('That export is not ready yet.', 'NOT_READY');
  await prisma.reportExport.update({ where: { id: job.id }, data: { downloadCount: { increment: 1 } } });
  return { fileName: job.fileName ?? `${job.reportSlug}.${job.format}`, format: job.format as ExportFormat, content: Buffer.from(job.content) };
}

export async function listExports(user: SessionUser) {
  const jobs = await prisma.reportExport.findMany({
    where: user.isAdministrator ? {} : { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 25,
    select: { token: true, title: true, format: true, status: true, rangeFrom: true, rangeTo: true, rowCount: true, byteSize: true, error: true, createdAt: true, completedAt: true, userId: true },
  });
  return jobs;
}
