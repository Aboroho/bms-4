"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import {
  Bell, ChevronDown, ChevronRight, Menu, PanelLeftClose, PanelLeftOpen, Search, Warehouse,
} from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { setActiveStoreAction } from "@/features/stores/actions";
import { navigation } from "@/components/layout/navigation";
import type { Actor } from "@/lib/auth/session";

type StoreOption = { id: string; code: string; name: string; type: "STORE" | "WAREHOUSE" };

type AppShellProps = {
  actor: Actor;
  stores: StoreOption[];
  selectedStoreId: string | null;
  selectedStoreName: string;
  canSelectAll: boolean;
  children: React.ReactNode;
};

function initialLetters(name: string): string {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase();
}

export function AppShell({ actor, stores, selectedStoreId, canSelectAll, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const visibleGroups = navigation.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (actor.isAdministrator) return true;
      if (item.anyPermission) return item.anyPermission.some((permission) => actor.permissions.has(permission));
      return !item.permission || actor.permissions.has(item.permission);
    }),
  })).filter((group) => group.items.length > 0);

  const selectedValue = selectedStoreId ?? (canSelectAll ? "all" : stores[0]?.id ?? "");
  const breadcrumb = pathname.split("/").filter(Boolean).at(-1)?.replaceAll("-", " ") ?? "overview";

  async function signOut() {
    await authClient.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="app-shell">
      {mobileOpen ? <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} /> : null}
      <aside className={`app-sidebar ${collapsed ? "is-collapsed" : ""} ${mobileOpen ? "mobile-open" : ""}`}>
        <Link href="/overview" className="sidebar-brand" onClick={() => setMobileOpen(false)}>
          <span className="brand-mark">S&amp;C</span>
          <span><span className="brand-name">Sole &amp; Carry</span><span className="brand-caption">Business workspace</span></span>
        </Link>
        <nav className="sidebar-scroll" aria-label="Main navigation">
          {visibleGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-heading">{group.label}</div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = item.href === "/overview" ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
                return <Link key={item.href} href={item.href} className={`nav-item ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} title={collapsed ? item.label : undefined} onClick={() => setMobileOpen(false)}><Icon size={17} strokeWidth={1.8} /><span className="nav-label">{item.label}</span></Link>;
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">Operations, made clearer<br />Sole &amp; Carry · v0.1</div>
      </aside>

      <div className={`app-main ${collapsed ? "is-expanded" : ""}`}>
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-only" aria-label="Open navigation" onClick={() => setMobileOpen(true)}><Menu size={19} /></button>
            <button className="icon-button hidden md:inline-flex" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setCollapsed((value) => !value)}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
            <div className="breadcrumbs"><span>Workspace</span><ChevronRight size={13} /><strong className="capitalize">{breadcrumb}</strong></div>
          </div>
          <div className="topbar-right">
            {searchOpen ? <form action="/products" className="hidden sm:block"><input name="q" className="field !min-h-[38px] !w-44" placeholder="Search products…" autoFocus /></form> : null}
            <button className="icon-button hidden sm:inline-flex" aria-label="Search products" onClick={() => setSearchOpen((value) => !value)}><Search size={17} /></button>
            <Link href="/activity" className="icon-button" aria-label="Recent activity"><Bell size={17} /></Link>
            <form action={setActiveStoreAction} className="store-select">
              <Warehouse size={15} className="shrink-0 text-[#5c7869]" />
              <select name="storeId" aria-label="Active store" value={selectedValue} onChange={(event) => event.currentTarget.form?.requestSubmit()}>
                {canSelectAll ? <option value="all">All stores</option> : null}
                {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
              </select>
              <ChevronDown size={13} className="hidden sm:block text-slate-400" />
            </form>
            <div className="topbar-user">
              <div className="topbar-avatar" aria-hidden="true">{initialLetters(actor.name)}</div>
              <div className="topbar-user-detail"><div className="topbar-user-name">{actor.name}</div><div className="topbar-user-role">{actor.roleName}</div></div>
              <button className="icon-button !min-w-[30px]" aria-label="Sign out" title="Sign out" onClick={signOut}><ChevronDown size={15} /></button>
            </div>
          </div>
        </header>
        <main className="main-content">{children}</main>
      </div>
    </div>
  );
}
