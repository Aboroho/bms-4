'use client';

import {
  ArrowLeftRight,
  BarChart3,
  Boxes,
  FilePlus2,
  FileText,
  History,
  IdCard,
  LayoutDashboard,
  Layers,
  CreditCard,
  MessageCircle,
  Receipt,
  Package,
  PackageCheck,
  PackageSearch,
  PlusCircle,
  Printer,
  RotateCcw,
  ScanBarcode,
  Settings,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Tags,
  Truck,
  UserCog,
  Users,
  Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard,
  PlusCircle,
  ShoppingBag,
  Package,
  PackageCheck,
  PackageSearch,
  Boxes,
  ArrowLeftRight,
  SlidersHorizontal,
  Truck,
  FilePlus2,
  FileText,
  Users,
  Wallet,
  CreditCard,
  Receipt,
  Layers,
  BarChart3,
  UserCog,
  ShieldCheck,
  IdCard,
  Tags,
  Settings,
  History,
  RotateCcw,
  Printer,
  ScanBarcode,
  MessageCircle,
};

export function NavIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name] ?? Package;
  return <Icon className={className ?? 'size-4'} aria-hidden />;
}
