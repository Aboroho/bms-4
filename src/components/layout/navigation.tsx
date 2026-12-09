import {
  BarChart3, Boxes, Building2, CircleDollarSign, ClipboardList, FileClock,
  Home, Package, Settings2, ShoppingBag, ShoppingCart, Store, Truck,
  Users, Wrench, UserRoundCog, ShieldCheck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { PermissionKey } from "@/lib/permissions/keys";

export type NavigationItem = { label: string; href: string; icon: LucideIcon; permission?: PermissionKey; anyPermission?: PermissionKey[] };
export type NavigationGroup = { label: string; items: NavigationItem[] };

export const navigation: NavigationGroup[] = [
  { label: "Workspace", items: [
    { label: "Overview", href: "/overview", icon: Home },
  ] },
  { label: "Orders", items: [
    { label: "Create order", href: "/orders/new", icon: ShoppingCart, permission: "orders.create" },
    { label: "Order list", href: "/orders", icon: ClipboardList, permission: "orders.view" },
  ] },
  { label: "Catalog & stock", items: [
    { label: "Products", href: "/products", icon: Package, permission: "products.view" },
    { label: "Inventory", href: "/inventory", icon: Boxes, permission: "inventory.view" },
    { label: "Transfers", href: "/transfers", icon: Truck, permission: "transfers.view" },
    { label: "Adjustments", href: "/inventory/adjustments", icon: Wrench, permission: "inventory.adjust" },
  ] },
  { label: "Purchasing", items: [
    { label: "Purchases", href: "/purchases", icon: ShoppingBag, permission: "purchases.view" },
    { label: "Suppliers", href: "/suppliers", icon: Building2, anyPermission: ["suppliers.view", "suppliers.manage"] },
  ] },
  { label: "People & insight", items: [
    { label: "Customers", href: "/customers", icon: Users, permission: "customers.view" },
    { label: "Payments", href: "/payments", icon: CircleDollarSign, permission: "payments.view" },
    { label: "Reports", href: "/reports", icon: BarChart3, permission: "reports.view" },
  ] },
  { label: "Administration", items: [
    { label: "Users", href: "/admin/users", icon: UserRoundCog, permission: "users.manage" },
    { label: "Roles", href: "/admin/roles", icon: ShieldCheck, permission: "roles.manage" },
    { label: "Employees", href: "/admin/employees", icon: Users, permission: "employees.manage" },
    { label: "Stores", href: "/admin/stores", icon: Store, permission: "stores.view" },
    { label: "Catalog settings", href: "/settings/catalog", icon: Settings2, permission: "catalog_settings.manage" },
    { label: "General settings", href: "/settings/general", icon: Store, permission: "settings.manage" },
    { label: "Activity history", href: "/activity", icon: FileClock, permission: "activity.view" },
  ] },
];
