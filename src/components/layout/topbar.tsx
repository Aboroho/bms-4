'use client';

import * as React from 'react';
import Link from 'next/link';
import { Bell, ChevronDown, LogOut, Search, Store as StoreIcon, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ThemeOptions, ThemeToggle } from '@/components/theme-toggle';
import { CartTopbarTrigger } from '@/features/cart/ui/components/cart-drawer';
import { GlobalSearchDialog } from '@/features/search/ui/components/global-search-dialog';
import { cn, initials } from '@/lib/utils';
import type { ShellStore, ShellUser } from '@/components/layout/app-shell';
import { signOutAction } from '@/features/auth/server/actions';

/**
 * The store switcher.
 *
 * It lives here, exported, because the top bar hides it below `sm` and the mobile
 * drawer needs the same control. Duplicating the Select in the drawer would give
 * the two copies separate pending states and let them drift.
 */
export function StoreSelect({
  stores,
  activeStoreId,
  isSuperAdmin,
  pending,
  onValueChange,
  className,
}: {
  stores: ShellStore[];
  activeStoreId: string;
  isSuperAdmin: boolean;
  pending: boolean;
  onValueChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Select value={activeStoreId || stores[0]?.id || 'all'} onValueChange={onValueChange} disabled={stores.length === 0 || pending}>
      <SelectTrigger size="sm" className={className} aria-label="Active store" aria-busy={pending}>
        <SelectValue placeholder="Select store" />
      </SelectTrigger>
      <SelectContent>
        {isSuperAdmin ? <SelectItem value="all">All stores</SelectItem> : null}
        {stores.map((store) => (
          <SelectItem key={store.id} value={store.id}>
            {store.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function Topbar({
  user,
  stores,
  activeStoreId,
  storePending,
  onStoreChange,
  notificationsUnread,
  leading,
}: {
  user: ShellUser;
  stores: ShellStore[];
  activeStoreId: string;
  storePending: boolean;
  onStoreChange: (value: string) => void;
  notificationsUnread: number;
  leading?: React.ReactNode;
}) {
  const [pending, startTransition] = React.useTransition();
  const [searchOpen, setSearchOpen] = React.useState(false);

  return (
    <header className="sticky top-0 z-40 flex h-16 items-center gap-2 border-b border-border/80 bg-card/90 px-3 shadow-sm shadow-foreground/[0.02] backdrop-blur-xl supports-[backdrop-filter]:bg-card/80 sm:px-5">
      {leading}
        <div className="ml-auto flex items-center gap-1.5">
          <div className="hidden items-center gap-1.5 sm:flex">
            <StoreIcon className={cn('size-4 text-muted-foreground', storePending && 'animate-pulse text-primary')} aria-hidden />
            <StoreSelect
              stores={stores}
              activeStoreId={activeStoreId}
              isSuperAdmin={user.isSuperAdmin}
              pending={storePending}
              onValueChange={onStoreChange}
              className="w-[132px] lg:w-[170px]"
            />
          </div>
          {/* Desktop entry point for the staff cart; phones use the bottom navigation. */}
          <CartTopbarTrigger />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            aria-label="Search orders and products"
            aria-haspopup="dialog"
            onClick={() => setSearchOpen(true)}
          >
            <Search className="size-4" />
          </Button>
          <GlobalSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
          <Button variant="ghost" size="icon" className="relative text-muted-foreground" asChild>
            <Link href="/notifications" aria-label={`Notifications${notificationsUnread ? `, ${notificationsUnread} unread` : ''}`}>
              <Bell className="size-4" />
              {notificationsUnread > 0 ? (
                <span className="absolute right-1.5 top-1.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-4 text-destructive-foreground">
                  {notificationsUnread > 99 ? '99+' : notificationsUnread}
                </span>
              ) : null}
            </Link>
          </Button>
        <div className="hidden sm:block">
          <ThemeToggle />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="gap-2 px-1.5" aria-label="Open user menu">
              <Avatar className="size-7">
                <AvatarFallback className="bg-primary/15 text-xs font-semibold text-primary">{initials(user.name)}</AvatarFallback>
              </Avatar>
              <span className="hidden text-left lg:block">
                <span className="block max-w-[120px] break-words whitespace-normal text-xs font-medium leading-tight">{user.name}</span>
                <span className="block text-xs leading-tight text-muted-foreground">{user.roleName}</span>
              </span>
              <ChevronDown className="hidden size-3.5 text-muted-foreground lg:block" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>
              <span className="block break-words text-sm font-medium">{user.name}</span>
              <span className="block break-all text-xs font-normal text-muted-foreground">{user.email}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground sm:hidden">Appearance</DropdownMenuLabel>
            <div className="sm:hidden">
              <ThemeOptions />
            </div>
            <DropdownMenuSeparator className="sm:hidden" />
            <DropdownMenuItem asChild>
              <Link href="/profile">
                <User className="size-4" /> My profile
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={pending}
              onSelect={(event) => {
                event.preventDefault();
                startTransition(async () => {
                  await signOutAction();
                });
              }}
            >
              <LogOut className="size-4" /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {user.isSuperAdmin ? (
          <Badge variant="outline" className="hidden lg:inline-flex">
            Administrator
          </Badge>
        ) : null}
      </div>
    </header>
  );
}
