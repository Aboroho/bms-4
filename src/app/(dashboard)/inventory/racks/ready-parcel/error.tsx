'use client';

import { useEffect } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export default function ReadyParcelError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('Ready Parcel page failed to load.', error);
  }, [error]);
  return (
    <div className="mx-auto max-w-2xl space-y-4 py-8">
      <Alert variant="destructive">
        <AlertTriangle className="size-4" />
        <AlertTitle>Could not load Ready Parcel</AlertTitle>
        <AlertDescription>Nothing was changed. Try again.</AlertDescription>
      </Alert>
      <Button type="button" className="min-h-11" onClick={reset}><RefreshCw className="size-4" /> Try again</Button>
    </div>
  );
}
