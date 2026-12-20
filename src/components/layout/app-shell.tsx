"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { Menu, Package2, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SidebarNav } from "@/components/layout/sidebar";
import { NavIcon } from "@/components/layout/nav-icon";
import { NavigationProgress } from "@/components/shared/navigation-progress";
import { StoreSelect, Topbar } from "@/components/layout/topbar";
import type { NavGroup } from "@/features/auth/ui/navigation";
import { setActiveStoreAction } from "@/features/auth/server/store.actions";
import { toast } from "sonner";

export type ShellUser = {
  name: string;
  email: string;
  roleName: string;
  image: string | null;
  isAdministrator: boolean;
};

export type ShellStore = { id: string; name: string; code: string };

export function AppShell({
  groups,
  user,
  stores,
  activeStoreId,
  businessName,
  notificationsUnread,
  children,
}: {
  groups: NavGroup[];
  user: ShellUser;
  stores: ShellStore[];
  activeStoreId: string;
  businessName: string;
  notificationsUnread: number;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  /*
   * The store switch lives here rather than in the drawer component so the drawer
   * holds no data-fetching or navigation logic of its own.
   */
  const [storePending, startStoreTransition] = React.useTransition();
  const onStoreChange = (value: string) => {
    startStoreTransition(async () => {
      const result = await setActiveStoreAction(value);
      if (!result.ok) {
        toast.error('You do not have access to that store.');
        return;
      }
      setMobileOpen(false);
      router.refresh();
    });
  };

  // Remember the collapse preference per browser (explicit user choice only).
  React.useEffect(() => {
    try {
      setCollapsed(localStorage.getItem("bms-sidebar-collapsed") === "1");
    } catch {
      /* storage unavailable */
    }
  }, []);
  const toggleCollapsed = () => {
    setCollapsed((value) => {
      try {
        localStorage.setItem("bms-sidebar-collapsed", value ? "0" : "1");
      } catch {
        /* ignore */
      }
      return !value;
    });
  };

  React.useEffect(() => setMobileOpen(false), [pathname]);

  return (
    <>
      {/* Keyboard users can jump straight past the navigation. */}
      <a
        href="#main-content"
        className="sr-only z-[60] rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <React.Suspense fallback={null}>
        <NavigationProgress />
      </React.Suspense>
      <div className="flex min-h-dvh bg-background">
        {/* Desktop sidebar */}
        <aside
          className={cn(
            "hidden shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-[4px_0_24px_-18px_rgba(15,23,42,0.14)] transition-[width] duration-200 md:sticky md:top-0 md:flex md:h-dvh md:flex-col motion-reduce:transition-none",
            collapsed ? "w-[72px]" : "w-[260px]",
          )}
        >
          <SidebarNav
            groups={groups}
            collapsed={collapsed}
            businessName={businessName}
            user={{ name: user.name, roleName: user.roleName }}
          />
        </aside>

        {/* Mobile side navigation sheet. */}
        <MobileNavDrawer
          open={mobileOpen}
          onOpenChange={setMobileOpen}
          groups={groups}
          businessName={businessName}
          user={{ name: user.name, roleName: user.roleName }}
          storeSwitcher={
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Store</p>
              <StoreSelect
                stores={stores}
                activeStoreId={activeStoreId}
                isAdministrator={user.isAdministrator}
                pending={storePending}
                onValueChange={onStoreChange}
                className="w-full"
              />
            </div>
          }
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar
            user={user}
            stores={stores}
            activeStoreId={activeStoreId}
            storePending={storePending}
            onStoreChange={onStoreChange}
            notificationsUnread={notificationsUnread}
            leading={
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 transition-colors duration-200 motion-reduce:transition-none md:hidden"
                  onClick={() => setMobileOpen((open) => !open)}
                  aria-label={mobileOpen ? "Close menu" : "Open menu"}
                  aria-expanded={mobileOpen}
                >
                  {mobileOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
                </Button>
                <div className="flex min-w-0 items-center gap-2 md:hidden">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                    <Package2 className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block max-w-[120px] truncate text-sm font-semibold leading-tight tracking-tight">
                      {businessName}
                    </span>
                    <span className="block max-w-[120px] truncate text-[10px] leading-tight text-muted-foreground">
                      {activeStoreId === "all"
                        ? "All stores"
                        : stores.find((store) => store.id === activeStoreId)?.name ?? "Select store"}
                    </span>
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="hidden text-muted-foreground md:inline-flex"
                  onClick={toggleCollapsed}
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                >
                  {collapsed ? (
                    <PanelLeftOpen className="size-4" />
                  ) : (
                    <PanelLeftClose className="size-4" />
                  )}
                </Button>
              </>
            }
          />
          <main
            id="main-content"
            className="min-w-0 flex-1 px-4 pb-[calc(var(--mobile-bottom-nav-height)_+_1rem)] pt-5 sm:px-6 sm:pt-7 md:pb-8"
          >
            <div className="mx-auto w-full max-w-[1400px]">{children}</div>
          </main>
        </div>
      </div>
      <MobileBottomNav groups={groups} pathname={pathname} onMenuClick={() => setMobileOpen((open) => !open)} menuOpen={mobileOpen} />
    </>
  );
}

const BOTTOM_NAV_PRIORITY = [
  { href: '/overview', label: 'Home' },
  { href: '/orders', label: 'Orders' },
  { href: '/inventory', label: 'Stock' },
  { href: '/products', label: 'Products' },
  { href: '/purchases', label: 'Buying' },
  { href: '/customers', label: 'People' },
  { href: '/courier-payment', label: 'Payments' },
  { href: '/reports', label: 'Reports' },
] as const;

function MobileBottomNav({
  groups,
  pathname,
  onMenuClick,
  menuOpen,
}: {
  groups: NavGroup[];
  pathname: string;
  onMenuClick: () => void;
  menuOpen: boolean;
}) {
  const available = new Map(groups.flatMap((group) => group.items.map((item) => [item.href, item] as const)));
  const items = BOTTOM_NAV_PRIORITY.flatMap((entry) => {
    const item = available.get(entry.href);
    return item ? [{ ...item, label: entry.label }] : [];
  }).slice(0, 4);

  return (
    <nav
      aria-label="Quick navigation"
      className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-border/80 bg-card/95 px-2 pt-1 shadow-[0_-8px_28px_-18px_rgba(15,23,42,0.24)] backdrop-blur-xl supports-[backdrop-filter]:bg-card/85 md:hidden"
    >
      <div
        className="mx-auto grid w-full gap-1"
        style={{
          gridTemplateColumns: `repeat(${items.length + 1}, minmax(0, 1fr))`,
          maxWidth: `${(items.length + 1) * 4.5}rem`,
        }}
      >
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-[10px] font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              )}
            >
              <NavIcon name={item.icon} className="size-[18px]" />
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={onMenuClick}
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          className={cn(
            'flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-[10px] font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
            menuOpen ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
          )}
        >
          {menuOpen ? <X className="size-[18px]" aria-hidden /> : <Menu className="size-[18px]" aria-hidden />}
          <span>Menu</span>
        </button>
      </div>
    </nav>
  );
}

function MobileNavDrawer({
  open,
  onOpenChange,
  groups,
  businessName,
  user,
  storeSwitcher,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: NavGroup[];
  businessName: string;
  user: { name: string; roleName: string };
  storeSwitcher?: React.ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        data-mobile-navigation-drawer=""
        overlayClassName="mobile-navigation-overlay"
        className="h-dvh w-[min(20rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] gap-0 overflow-hidden border-r border-sidebar-border bg-sidebar p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>Navigation</SheetTitle>
          <SheetDescription>Browse the application sections.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-hidden">
          <SidebarNav
            groups={groups}
            collapsed={false}
            onNavigate={() => onOpenChange(false)}
            businessName={businessName}
            user={user}
            storeSwitcher={storeSwitcher}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
