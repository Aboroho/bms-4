import Link from 'next/link';
import { PackageSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-muted">
          <PackageSearch className="size-6 text-muted-foreground" />
        </div>
        <h1 className="mt-4 text-lg font-semibold">We couldn&apos;t find that record</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The page or record may have been removed, or the link is wrong. Nothing was changed.
        </p>
        <div className="mt-5 flex justify-center gap-2">
          <Button asChild variant="outline">
            <Link href="/overview">Go to overview</Link>
          </Button>
          <Button asChild>
            <Link href="/orders">Browse orders</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
