import Link from 'next/link';
import { ArrowLeft, PackageSearch, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-muted">
          <PackageSearch className="size-6 text-muted-foreground" aria-hidden />
        </div>
        <p className="mt-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">404</p>
        <h1 className="mt-1 text-lg font-semibold tracking-tight">We couldn&apos;t find that record</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The page or record may have been removed, or the link is wrong. Nothing was changed.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button asChild>
            <Link href="/overview">
              <ArrowLeft className="size-4" /> Back to overview
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/orders">
              <Search className="size-4" /> Browse orders
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
