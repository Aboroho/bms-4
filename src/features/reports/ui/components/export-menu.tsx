'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { queueExportAction } from '@/features/reports/server/actions';

const FORMATS = [
  { format: 'csv', label: 'CSV', icon: FileText, hint: 'Opens anywhere' },
  { format: 'xlsx', label: 'Excel', icon: FileSpreadsheet, hint: 'Numbers stay numeric' },
  { format: 'pdf', label: 'PDF', icon: FileText, hint: 'Print a sheet' },
] as const;

/**
 * Export (spec 3). Small reports download straight away; anything large is
 * queued, and the queue notifies the person who asked when the file is ready.
 */
export function ExportMenu({ slug, query, canExport }: { slug: string; query: string; canExport: boolean }) {
  const router = useRouter();
  const [pending, setPending] = React.useState<string | null>(null);

  if (!canExport) {
    return (
      <Button variant="outline" disabled title="Exporting needs the reports.export permission">
        <Download className="size-4" /> Export
      </Button>
    );
  }

  /**
   * Fetch rather than navigate. The export route answers with a file normally,
   * but with JSON on 202 (queued) and on 403/400 (refused) — navigating to it
   * would drop the user on a page of raw JSON. Fetching lets us hand back a
   * file or a real message, and keeps the button honest while it works.
   */
  const run = async (format: (typeof FORMATS)[number]['format']) => {
    setPending(format);
    const target = `/api/reports/export?report=${encodeURIComponent(slug)}&format=${format}&${query}`;
    try {
      const response = await fetch(target);
      const type = response.headers.get('content-type') ?? '';

      if (response.ok && !type.includes('application/json')) {
        const blob = await response.blob();
        const disposition = response.headers.get('content-disposition') ?? '';
        const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${slug}.${format}`;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        toast.success(`${format.toUpperCase()} downloaded.`);
        return;
      }

      const payload = (await response.json().catch(() => null)) as { queued?: boolean; message?: string; error?: string } | null;
      if (response.status === 202 && payload?.queued) {
        toast.info('Large report queued', { description: payload.message ?? 'You will be told when the file is ready.', action: { label: 'View exports', onClick: () => router.push('/reports/exports') } });
        router.refresh();
        return;
      }
      toast.error(payload?.error ?? 'That export did not work. Try a shorter date range.');
    } catch {
      toast.error('Could not reach the server to build that export. Check the connection and try again.');
    } finally {
      setPending(null);
    }
  };

  const queue = async () => {
    setPending('queue');
    const result = await queueExportAction({ slug, format: 'xlsx', query });
    if (result.ok) {
      toast.success('Export queued — you will be notified when it is ready.');
      router.push('/reports/exports');
    } else {
      toast.error(result.error);
    }
    setPending(null);
  };

  return (
    <div className="flex items-center gap-1.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" loading={pending !== null} disabled={pending !== null}>
            {pending ? null : <Download className="size-4" />} {pending ? `Preparing ${pending.toUpperCase()}…` : 'Export'}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>Export this report</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {FORMATS.map((entry) => (
            <DropdownMenuItem key={entry.format} disabled={pending !== null} onSelect={() => void run(entry.format)}>
              <entry.icon className="size-4" />
              <div className="flex flex-col">
                <span>{entry.label}</span>
                <span className="text-[11px] text-muted-foreground">{entry.hint}</span>
              </div>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={pending !== null} onSelect={() => void queue()}>
            <Loader2 className="size-4" /> Run in background
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
