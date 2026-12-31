"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SidebarNav } from "@/components/layout/sidebar";
import { BrandMark } from "@/components/layout/brand-mark";
import type { DashboardBranding } from "@/lib/branding";
import { NavIcon } from "@/components/layout/nav-icon";
import { NavigationProgress } from "@/components/shared/navigation-progress";
import { useIsMobile } from "@/components/shared/responsive-dialog";
import { useVisualViewport } from "@/components/shared/use-visual-viewport";
import { StoreSelect, Topbar } from "@/components/layout/topbar";
import { CartBottomNavTrigger, CartDrawer } from "@/features/cart/ui/components/cart-drawer";
import { CartProvider } from "@/features/cart/ui/cart-provider";
import type { NavGroup } from "@/features/auth/ui/navigation";
import { setActiveStoreAction } from "@/features/auth/server/store.actions";
import { toast } from "sonner";

export type ShellUser = {
  id: string;
  name: string;
  email: string;
  roleName: string;
  image: string | null;
  isSuperAdmin: boolean;
};

export type ShellStore = { id: string; name: string; code: string };

export function AppShell({
  groups,
  user,
  stores,
  activeStoreId,
  branding,
  notificationsUnread,
  cartEnabled = false,
  children,
}: {
  groups: NavGroup[];
  user: ShellUser;
  stores: ShellStore[];
  activeStoreId: string;
  /** The configured business identity (General settings), shared by every surface. */
  branding: DashboardBranding;
  notificationsUnread: number;
  /** The staff cart shows only for users with at least one eligible order store. */
  cartEnabled?: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  /*
   * Immersive surfaces (the media manager) render their own mobile header
   * and own the full visual viewport: the shell hides its mobile topbar,
   * bottom navigation and page padding for exactly that route — below md
   * only. Desktop (md+) keeps the ordinary three-pane shell around the
   * workspace, unchanged.
   */
  const belowMd = useIsMobile();
  const immersive = pathname === "/media" && belowMd;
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

  /*
   * Mobile keyboard handling, shared with the chat shell's proven hook:
   * publish the VISIBLE viewport's height/offset as `--vv-height`/`--vv-top`
   * on <html> (CSS variables only — no state, rAF-coalesced). The shell root
   * sizes itself to the visible height and the fixed bottom navigation
   * anchors to the visible bottom edge, so when the on-screen keyboard
   * opens the content area contracts to what is actually usable ABOVE the
   * keyboard while the nav stays fixed independently of page scroll —
   * instead of drifting with the layout viewport behind the keyboard.
   * Browsers without the Visual Viewport API report the window height with
   * a zero offset, i.e. exactly today's layout.
   */
  useVisualViewport({ heightVar: '--vv-height', topVar: '--vv-top', target: 'document' });

  return (
    <CartProvider userId={user.id} enabled={cartEnabled}>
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
      {/* On mobile the shell is as tall as the VISIBLE viewport (see
          useVisualViewport above): with the keyboard open the document is
          exactly the usable height, so there is no hidden region to scroll
          into and no second scrollbar. Desktop keeps plain 100dvh. */}
      <div className="flex min-h-[var(--vv-height,100dvh)] bg-background md:min-h-dvh">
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
            branding={branding}
            user={{ name: user.name, roleName: user.roleName }}
          />
        </aside>

        {/* Mobile side navigation sheet. */}
        <MobileNavDrawer
          open={mobileOpen}
          onOpenChange={setMobileOpen}
          groups={groups}
          branding={branding}
          user={{ name: user.name, roleName: user.roleName }}
          storeSwitcher={
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Store</p>
              <StoreSelect
                stores={stores}
                activeStoreId={activeStoreId}
                isSuperAdmin={user.isSuperAdmin}
                pending={storePending}
                onValueChange={onStoreChange}
                className="w-full"
              />
            </div>
          }
        />

        <div className="flex min-w-0 flex-1 flex-col">
          {immersive ? null : (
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
                <div className="flex min-w-0 flex-1 items-center gap-2 md:hidden">
                  {/* Compact mark beside the configured name; both shrink/truncate
                      so the store line and header controls keep their room. */}
                  <BrandMark branding={branding} variant="compact" imgClassName="size-8 shrink-0" monogramClassName="size-8 rounded-lg text-xs" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold leading-tight tracking-tight">
                      {branding.name}
                    </span>
                    <span className="mt-0.5 block truncate text-xs leading-tight text-muted-foreground">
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
          )}
          <main
            id="main-content"
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col px-4 pb-[calc(var(--mobile-bottom-nav-height)_+_var(--mobile-fab-clearance))] pt-4 sm:px-6 sm:pt-7 md:pb-8",
              immersive && "px-0 pb-0 pt-0 sm:px-0 sm:pt-0 md:pb-8",
            )}
          >
            {/* Bounded-height chain: the wrapper propagates <main>'s height
                (flex-1 + min-h-0) so a page can opt into a fixed workspace
                with internal scrolling (media manager) via flex-1 min-h-0.
                Ordinary pages are unaffected: their content height still
                grows the column and scrolls the document as before. */}
            <div className="mx-auto flex min-h-0 w-full max-w-[1400px] flex-1 flex-col">{children}</div>
          </main>
        </div>
      </div>
      {immersive ? null : (
        <MobileBottomNav groups={groups} pathname={pathname} onMenuClick={() => setMobileOpen((open) => !open)} menuOpen={mobileOpen} cartEnabled={cartEnabled} />
      )}
      <CartDrawer storeId={activeStoreId === "all" ? null : activeStoreId} />
    </CartProvider>
  );
}

const BOTTOM_NAV_PRIORITY = [
  { href: '/overview', label: 'Home' },
  { href: '/orders', label: 'Orders' },
  { href: '/stock', label: 'Stock' },
  { href: '/products', label: 'Products' },
  { href: '/inventory', label: 'Inventory' },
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
  cartEnabled = false,
}: {
  groups: NavGroup[];
  pathname: string;
  onMenuClick: () => void;
  menuOpen: boolean;
  cartEnabled?: boolean;
}) {
  const available = new Map(groups.flatMap((group) => group.items.map((item) => [item.href, item] as const)));
  const items = BOTTOM_NAV_PRIORITY.flatMap((entry) => {
    const item = available.get(entry.href);
    return item ? [{ ...item, label: entry.label }] : [];
  }).slice(0, 4);

  return (
    <nav
      aria-label="Quick navigation"
      /* Permanently anchored to the bottom of the LAYOUT viewport
         (bottom-0, safe-area padding in .mobile-bottom-nav): the nav never
         follows the visual viewport, so it cannot move, flicker or ride up
         when the on-screen keyboard opens/closes or the page scrolls. While
         the keyboard is actually open it is hidden entirely instead (the
         html[data-keyboard-open] rule in globals.css, maintained by the
         useVisualViewport document instance above) so it never floats above
         the keyboard or eats form space. */
      className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-border/80 bg-card/95 px-2 pt-1 shadow-[0_-8px_28px_-18px_rgba(15,23,42,0.24)] backdrop-blur-xl supports-[backdrop-filter]:bg-card/85 md:hidden"
    >
      <div
        className="mx-auto grid w-full gap-1"
        style={{
          gridTemplateColumns: `repeat(${items.length + 1 + (cartEnabled ? 1 : 0)}, minmax(0, 1fr))`,
          maxWidth: `${(items.length + 1 + (cartEnabled ? 1 : 0)) * 4.5}rem`,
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
                'flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-xs font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              )}
            >
              <NavIcon name={item.icon} className="size-5" />
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          );
        })}
        {cartEnabled ? <CartBottomNavTrigger /> : null}
        <button
          type="button"
          onClick={onMenuClick}
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          className={cn(
            'flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-xs font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
            menuOpen ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
          )}
        >
          {menuOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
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
  branding,
  user,
  storeSwitcher,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: NavGroup[];
  branding: DashboardBranding;
  user: { name: string; roleName: string };
  storeSwitcher?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  /*
   * Close-reason signalling for the shared overlay-history guard. Opening
   * the drawer pushed a same-URL sentinel entry so Back closes the drawer.
   * When a drawer link starts a route navigation, that navigation must
   * take over the sentinel entry (router.replace) — the drawer close must
   * NOT pop it with history.back(), which would race and undo the
   * navigation. We flag the reason here; the guard consults it when the
   * close lands. The flag is cleared on every open so ordinary closes
   * (X button, Escape, outside tap, store switch) pop the sentinel as
   * usual, leaving no stale entry behind.
   */
  const navigatingRef = React.useRef(false);
  React.useEffect(() => {
    if (open) navigatingRef.current = false;
  }, [open]);

  const handleNavigate = (event: React.MouseEvent<HTMLAnchorElement>) => {
    // Modified / non-primary clicks (new tab, new window, …) keep native
    // behaviour; the drawer stays open in this tab, exactly as on desktop.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = event.currentTarget.getAttribute('href');
    if (!href) return;
    event.preventDefault();
    const target = new URL(href, window.location.origin);
    const isCurrentPage = target.pathname === pathname && target.search === window.location.search;
    if (isCurrentPage) {
      // No route change to protect: close normally (pops the sentinel).
      navigatingRef.current = false;
      onOpenChange(false);
      return;
    }
    // Route navigation takes over: release the drawer silently and let
    // the router replace the sentinel entry with the destination. Back
    // from the new page then lands on the page before the drawer opened —
    // no dead press, no stale entry, no competing history.back(). The
    // links themselves (and their prefetching) are untouched.
    navigatingRef.current = true;
    onOpenChange(false);
    router.replace(href);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      overlayCloseDisposition={() => (navigatingRef.current ? 'keep' : 'pop')}
    >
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
            onNavigate={handleNavigate}
            branding={branding}
            user={user}
            storeSwitcher={storeSwitcher}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
