'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { processExportQueueAction } from '@/features/reports/actions';

/** Drains the export queue on demand, for when a job looks stuck. */
export function ProcessQueueButton() {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await processExportQueueAction({});
          if (result.ok) {
            toast.success(`Queue drained — ${result.data.processed} export(s) built.`);
            router.refresh();
          } else {
            toast.error(result.error);
          }
        })
      }
    >
      <RefreshCw className={pending ? 'size-4 animate-spin' : 'size-4'} /> Process queue
    </Button>
  );
}
