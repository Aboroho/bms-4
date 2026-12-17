'use client';

import { useEffect } from 'react';
import { AlertTriangle, RefreshCw, Home, LogOut } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

/**
 * The screen a user sees when something breaks.
 *
 * Shows a stable, human explanation plus the error digest (not the stack) so a
 * support conversation has a reference, and always offers a way forward —
 * retry, go home, or sign out if the session itself is wedged.
 */
export function ErrorState({
  error,
  reset,
  scope = 'page',
}: {
  error: Error & { digest?: string };
  reset: () => void;
  scope?: 'page' | 'app';
}) {
  useEffect(() => {
    console.error(`[${scope}-error]`, error);
  }, [error, scope]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="w-full max-w-lg space-y-5 rounded-2xl border border-border/80 bg-card p-6 shadow-lg shadow-foreground/[0.04]">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle className="size-5" />
          </span>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight">
              {scope === 'app' ? 'The app hit an unexpected problem' : 'This page could not load'}
            </h1>
            <p className="text-sm text-muted-foreground">
              {scope === 'app'
                ? 'Something failed before the app could start. Reloading usually fixes it; if not, sign out and back in.'
                : 'Nothing was lost. Retry the page — if it keeps failing, send the reference below to support.'}
            </p>
          </div>
        </div>

        {error.digest ? (
          <p className="rounded-lg bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">
            Reference: {error.digest}
          </p>
        ) : error.message ? (
          <p className="break-words rounded-lg bg-muted px-3 py-2 font-mono text-xs text-muted-foreground">{error.message}</p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button onClick={reset} loading={false}>
            <RefreshCw className="size-4" /> Try again
          </Button>
          {scope === 'app' ? (
            <>
              <Button variant="outline" onClick={() => window.location.reload()}>
                Reload app
              </Button>
              <Button variant="ghost" onClick={() => { window.location.href = '/login'; }}>
                <LogOut className="size-4" /> Sign in again
              </Button>
            </>
          ) : (
            <Button variant="outline" asChild>
              <Link href="/overview">
                <Home className="size-4" /> Go to overview
              </Link>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
