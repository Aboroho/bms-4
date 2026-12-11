"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Package2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SidebarNav } from "@/components/layout/sidebar";
import { NavigationProgress } from "@/components/shared/navigation-progress";
import { StoreSelect, Topbar } from "@/components/layout/topbar";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import type { NavGroup } from "@/features/auth/navigation";
import { setActiveStoreAction } from "@/features/auth/store-actions";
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
      <NavigationProgress />
      <div className="flex min-h-dvh bg-background">
        {/* Desktop sidebar */}
        <aside
          className={cn(
            "hidden shrink-0 border-r bg-sidebar text-sidebar-foreground transition-[width] duration-200 md:sticky md:top-0 md:flex md:h-dvh md:flex-col",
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

        {/* Mobile drawer */}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent
            side="left"
            className="w-[280px] bg-sidebar p-0 text-sidebar-foreground"
            showClose={false}
          >
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <SidebarNav
              groups={groups}
              collapsed={false}
              onNavigate={() => setMobileOpen(false)}
              businessName={businessName}
              user={{ name: user.name, roleName: user.roleName }}
              /*
               * The top bar's store switch is hidden below sm, which left a phone
               * with no way to change store at all. This is the same control, with
               * the same handler, in the place a phone can reach it.
               */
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
          </SheetContent>
        </Sheet>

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
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:hidden"
                  onClick={() => setMobileOpen(true)}
                  aria-label="Open menu"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                    <Package2 className="size-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block max-w-[140px] truncate text-sm font-semibold leading-tight tracking-tight">
                      {businessName}
                    </span>
                    <span className="block max-w-[140px] truncate text-[10px] leading-tight text-muted-foreground">
                      {activeStoreId === "all"
                        ? "All stores"
                        : stores.find((store) => store.id === activeStoreId)?.name ?? "Select store"}
                    </span>
                  </span>
                </button>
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
            className="min-w-0 flex-1 px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-4 sm:px-6 sm:pt-6 md:pb-6"
          >
            <div className="mx-auto w-full max-w-[1400px]">{children}</div>
          </main>
        </div>
        <MobileBottomNav
          groups={groups}
          onMorePress={() => setMobileOpen(true)}
          moreActive={mobileOpen}
        />
      </div>
    </>
  );
}
