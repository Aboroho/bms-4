import { Package2 } from 'lucide-react';
import { ThemeToggle } from '@/components/theme-toggle';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-[#A8202A] via-[#941B24] to-[#75151D] p-10 text-white dark:from-[#4B1419] dark:via-[#64171E] dark:to-[#2E1114] lg:flex">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <span className="flex size-9 items-center justify-center rounded-lg bg-white/15">
            <Package2 className="size-5" />
          </span>
          Shoes &amp; Bags BMS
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
            <span className="flex size-11 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
              <Package2 className="size-5" />
            </span>
            <div>
              <p className="text-base font-semibold leading-tight">Shoes &amp; Bags BMS</p>
              <p className="text-xs text-muted-foreground">Sign in to manage your stores</p>
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
