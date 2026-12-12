"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Menu, Package2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { SidebarNav } from "@/components/layout/sidebar";
import { NavigationProgress } from "@/components/shared/navigation-progress";
import { StoreSelect, Topbar } from "@/components/layout/topbar";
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

        {/* Mobile navigation drawer (snap drawer). */}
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
                  className="shrink-0 md:hidden"
                  onClick={() => setMobileOpen(true)}
                  aria-label="Open menu"
                  aria-expanded={mobileOpen}
                >
                  <Menu className="size-5" aria-hidden />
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
            className="min-w-0 flex-1 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4 sm:px-6 sm:pt-6 md:pb-6"
          >
            <div className="mx-auto w-full max-w-[1400px]">{children}</div>
          </main>
        </div>
      </div>
    </>
  );
}

const NAV_SNAP_POINTS: (number | string)[] = [0.55, 0.92];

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
  const [snap, setSnap] = React.useState<number | string | null>(NAV_SNAP_POINTS[1]);

  React.useEffect(() => {
    if (open) setSnap(NAV_SNAP_POINTS[1]);
  }, [open]);

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (next) setSnap(NAV_SNAP_POINTS[1]);
      }}
      snapPoints={NAV_SNAP_POINTS}
      activeSnapPoint={snap}
      setActiveSnapPoint={setSnap}
      fadeFromIndex={0}
    >
      <DrawerContent className="max-h-[96dvh]">
        <DrawerHeader className="sr-only">
          <DrawerTitle>Navigation</DrawerTitle>
          <DrawerDescription>Browse the application sections.</DrawerDescription>
        </DrawerHeader>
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
      </DrawerContent>
    </Drawer>
  );
}
