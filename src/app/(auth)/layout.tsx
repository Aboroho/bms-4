import type { Metadata } from 'next';

import { ThemeToggle } from '@/components/theme-toggle';
import { BrandMark } from '@/components/layout/brand-mark';
import { getDashboardBranding } from '@/lib/settings';
import { dashboardMetadata } from '@/lib/branding';

/**
 * Branding (business name/logo/favicon/title below) is read from PostgreSQL
 * on every request, so this segment must render dynamically — never
 * prerender. Without this, `next build` executes generateMetadata/the
 * layout while attempting static generation and queries the database
 * (unreachable by design in the Docker builder, whose DATABASE_URL is a
 * placeholder). Dynamic rendering keeps production builds independent of
 * a live database; runtime settings reads are unchanged.
 */
export const dynamic = 'force-dynamic';

/**
 * Authentication-segment metadata: the sign-in title, application name and
 * favicon follow the configured business identity, and the layout below
 * renders the same configured name/logo — all before authentication.
 */
export async function generateMetadata(): Promise<Metadata> {
  return dashboardMetadata(await getDashboardBranding());
}

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const branding = await getDashboardBranding();

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-[#A8202A] via-[#941B24] to-[#75151D] p-10 text-white dark:from-[#4B1419] dark:via-[#64171E] dark:to-[#2E1114] lg:flex">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <BrandMark
            branding={branding}
            variant="full"
            imgClassName="h-9 w-auto max-w-48"
            monogramClassName="size-9 bg-white/15 text-white shadow-none"
          />
          <span className="min-w-0 truncate">{branding.name}</span>
        </div>
        <div className="space-y-4">
          <h2 className="text-3xl font-semibold leading-tight">Run every store, order and courier from one place.</h2>
          <p className="max-w-md text-sm/6 text-white/85">
            Multi-store inventory, purchases, order lifecycle, courier booking, returns &amp; exchanges and payment reconciliation —
            audited end to end.
          </p>
          <ul className="space-y-2 text-sm text-white/85">
            <li>• Regular &amp; variant products with per-SKU stock</li>
            <li>• Transaction-safe reservations and dispatch</li>
            <li>• Steadfast courier with webhook reconciliation</li>
            <li>• Role-based permissions and immutable activity history</li>
          </ul>
        </div>
        <p className="text-xs text-white/70">৳ BDT · Asia/Dhaka · Light / Dark / System</p>
      </div>
      <div className="relative flex min-h-dvh flex-col items-center justify-center px-5 py-10 sm:px-8">
        <div className="absolute right-4 top-4 z-10 sm:right-6 sm:top-6">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <BrandMark
              branding={branding}
              variant="compact"
              imgClassName="size-11 shrink-0"
              monogramClassName="size-11 rounded-xl bg-primary text-sm text-primary-foreground shadow-sm"
            />
            <div className="min-w-0">
              <p className="truncate text-base font-semibold leading-tight">{branding.name}</p>
              <p className="text-xs text-muted-foreground">Sign in to manage your stores</p>
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
