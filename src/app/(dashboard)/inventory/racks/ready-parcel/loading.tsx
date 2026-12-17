import { Loader2, PackageCheck } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';

export default function ReadyParcelLoading() {
  return (
    <div className="space-y-4" role="status" aria-live="polite">
      <div className="rounded-xl border bg-card p-4">
        <div className="flex items-center gap-2 font-semibold"><PackageCheck className="size-5" /> Ready Parcel</div>
        <p className="mt-2 text-sm text-muted-foreground">Loading the selected store’s saved batch and history…</p>
      </div>
      <Card>
        <CardHeader><div className="h-5 w-44 animate-pulse rounded bg-muted" /><div className="h-4 w-72 animate-pulse rounded bg-muted" /></CardHeader>
        <CardContent className="flex min-h-28 items-center justify-center text-sm text-muted-foreground"><Loader2 className="mr-2 size-4 animate-spin" /> Loading persistent parcel decisions</CardContent>
      </Card>
    </div>
  );
}
