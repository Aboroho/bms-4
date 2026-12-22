'use server';

import { z } from 'zod';

import { enqueueExport, processQueue, parseFilters } from '@/features/reports/application/export-jobs';
import { defaultReportRange } from '@/lib/dates';
import { storeAction } from '@/lib/action-guard';
import { can } from '@/lib/auth/authorize';

const queueExportSchema = z.object({
  slug: z.string().min(1),
  format: z.enum(['csv', 'xlsx', 'pdf']),
  query: z.string().max(1000).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** Queues a large export for the background worker (spec 3). */
export const queueExportAction = storeAction({ permissions: ['reports.export'], schema: queueExportSchema, module: 'reports', action: 'EXPORT_QUEUE' },
  async ({ input, user }) => {
    const defaults = defaultReportRange();
    const result = await enqueueExport(user, {
      slug: input.slug,
      format: input.format,
      range: { from: input.from ?? defaults.from, to: input.to ?? defaults.to },
      filters: { ...parseFilters(input.query ?? '') },
    });
    return result;
  },
);

/** Drains the queue; wired to the export page so a stuck job can be retried. */
export const processExportQueueAction = storeAction({ permissions: ['reports.export'], schema: z.object({}), module: 'reports', action: 'EXPORT_DRAIN' },
  async () => processQueue(),
);
