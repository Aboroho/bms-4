'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { queueExportAction } from '@/features/reports/actions';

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

  const run = (format: (typeof FORMATS)[number]['format']) => {
    setPending(format);
    const target = `/api/reports/export?report=${encodeURIComponent(slug)}&format=${format}&${query}`;
    // A synchronous download keeps the browser's own progress UI; the route
    // answers with JSON when the file is too big and has been queued instead.
    window.location.assign(target);
    toast.info(`Preparing ${format.toUpperCase()}…`, { description: 'Large reports are queued and you will be notified when the file is ready.' });
    window.setTimeout(() => setPending(null), 2500);
    router.refresh();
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
          <Button variant="outline" disabled={pending !== null}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Export
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>Export this report</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {FORMATS.map((entry) => (
            <DropdownMenuItem key={entry.format} onSelect={() => run(entry.format)}>
              <entry.icon className="size-4" />
              <div className="flex flex-col">
                <span>{entry.label}</span>
                <span className="text-[11px] text-muted-foreground">{entry.hint}</span>
              </div>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void queue()}>
            <Loader2 className="size-4" /> Run in background
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
