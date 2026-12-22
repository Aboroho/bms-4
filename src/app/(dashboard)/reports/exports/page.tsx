import type { Metadata } from 'next';
import Link from 'next/link';
import { Download, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime } from '@/lib/dates';
import { listExports } from '@/features/reports/server';
import { ProcessQueueButton } from '@/features/reports/ui/components//process-queue-button';
import { can } from '@/lib/auth/authorize';
import { requireAnyPermission } from '@/lib/auth/authorize';
import { REPORT_FAMILY_KEYS } from '@/lib/permissions';

export const metadata: Metadata = { title: 'Report exports' };

/**
 * Exports page (spec 3): large reports are built in the background and the
 * person who asked for one is notified when it is ready. Files live for a day.
 */
export default async function ReportExportsPage() {
  const user = await requireAnyPermission(...REPORT_FAMILY_KEYS, 'reports.export');
  const jobs = await listExports(user);
  const canExport = user.isSuperAdmin || can(user, 'reports.export');

  return (
    <div className="space-y-5">
      <PageHeader
        title="Report exports"
        description="Large exports are prepared in the background. Files stay available for a day, and only the person who asked for one (or an administrator) can download it."
        breadcrumbs={[{ label: 'Insight' }, { label: 'Reports', href: '/reports' }, { label: 'Exports' }]}
        actions={
          <div className="flex items-center gap-2">
            {canExport ? <ProcessQueueButton /> : null}
            <Button asChild variant="outline">
              <Link href="/reports">Back to reports</Link>
            </Button>
          </div>
        }
      />

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Recent exports</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {jobs.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              No exports yet. Use Export on any report — or “Run in background” for a large one.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="pl-4">Report</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Format</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                  <TableHead>Requested</TableHead>
                  <TableHead className="pr-4 text-right">File</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobs.map((job) => (
                  <TableRow key={job.token}>
                    <TableCell className="pl-4 font-medium">{job.title}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {job.rangeFrom} → {job.rangeTo}
                    </TableCell>
                    <TableCell className="uppercase">{job.format}</TableCell>
                    <TableCell>
                      <Badge variant={job.status === 'READY' ? 'success' : job.status === 'FAILED' ? 'destructive' : 'outline'}>
                        {job.status.toLowerCase()}
                      </Badge>
                      {job.error ? <p className="mt-1 max-w-[220px] text-xs text-destructive">{job.error}</p> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{job.rowCount ?? '—'}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(job.createdAt)}</TableCell>
                    <TableCell className="pr-4 text-right">
                      {job.status === 'READY' ? (
                        <Button asChild size="sm" variant="outline">
                          <a href={`/api/reports/download?token=${job.token}`}>
                            <Download className="size-3.5" /> Download
                          </a>
                        </Button>
                      ) : job.status === 'QUEUED' || job.status === 'RUNNING' ? (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <RefreshCw className="size-3 animate-spin" /> Preparing
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
