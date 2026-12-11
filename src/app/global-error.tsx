'use client';

import { ErrorState } from '@/components/shared/error-state';

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-background text-foreground antialiased">
        <ErrorState error={error} reset={reset} scope="app" />
      </body>
    </html>
  );
}
