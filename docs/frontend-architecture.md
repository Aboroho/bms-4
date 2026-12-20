# Frontend architecture

## App Router composition

The Next.js App Router lives in `src/app/`. Route groups separate authentication screens from the operational dashboard. Dashboard pages are predominantly asynchronous Server Components: they read search parameters, call `requirePermission`, resolve `getStoreContext`, and load feature read models on the server before rendering. Detail pages, loading skeletons, not-found handling, and error boundaries are colocated by route.

`src/app/(dashboard)/layout.tsx` requires a signed-in user, resolves active/assigned stores and settings, loads notification count, and builds permission-filtered navigation. It returns a deliberate “No access assigned” state when a non-admin role has no visible navigation groups. Page-level checks remain necessary; hiding a navigation item is not the authorization boundary.

`src/app/layout.tsx` supplies metadata, viewport settings, theme provider, action-error guard, and Toaster. The UI uses Tailwind v4, custom shadcn-style primitives in `src/components/ui`, and Radix primitives for interactive controls.

## Server/client division

Server Components own initial data access and authorization. Client Components are focused on interaction: forms, filters, dialogs, tables, responsive navigation, pickers, and action feedback. Client code submits through Next Server Actions (or the authenticated HTTP APIs) rather than importing Prisma or calling a database from the browser. Pure client-safe policy data, such as order status label/transition definitions, is split from server-only service helpers.

The form pattern is Zod-backed schemas, `react-hook-form`, visible field/form error presentation, and typed `ActionResult` handling. Mutations revalidate affected paths. `ActionErrorGuard` and Sonner notifications provide a shared presentation path for server-action failures.

## Shared interface patterns

- `AppShell`, `Sidebar`, and `Topbar` provide desktop navigation, store selection, account controls, and unread notification state.
- `DataTable`/mobile card pairs and shared pagination handle larger lists; route pages set explicit page sizes and parse filters server-side.
- `ResponsiveDialog`, drawers/bottom sheets, responsive filters, and mobile form action bars adapt workflows to viewport size.
- `PageHeader`, breadcrumbs, `StatusBadge`, stat cards, skeletons, empty/error states, confirmation dialogs, form stages, and field-error summaries are shared components.
- Theme preferences are supported through the root theme provider. The viewport declares `viewport-fit=cover` for safe-area-aware mobile controls.

## Example: order creation

`src/app/(dashboard)/orders/new/page.tsx` checks `orders.create`, resolves allowed stores and picker filters, and optionally builds an exchange draft. It passes the allowed context into `OrderForm`. The client form owns staged customer/channel/product/financial inputs, derives a preview with shared pricing rules, and calls the correct server action. The order-product-picker and other data-backed actions are server-action interfaces; stock is rechecked on the server at submit time. The form prevents native browser submission/reload and displays rejected or thrown action outcomes instead of leaving a dead button.

The test suite exercises this interaction with a real component, mocked action boundary, jsdom, and React Testing Library; the UI environment sets a deliberately unreachable named test URL so Prisma imports cannot reach a developer or production database.

## Routing and representative screens

The route tree covers overview, catalogue/products, inventory and racks, purchases and receipts, orders, customers, suppliers, returns, payments, payment batches (`/payment-batches`, `/payment-batches/[id]`), expenses (`/expenses`), accounting batches (`/accounting-batches`, `/accounting-batches/[id]`), transfers, reports/exports, Ecommerce, settings, profile, activity, notifications, and administration. The rack workspace exposes `/inventory/racks/ready-parcel` as a resumable, store-aware batch UI; it replaces the former rack-suggestions page. Print routes generate invoices and courier labels. Most pages include a route-specific `loading.tsx`; order pages also have route error boundaries.

## UI quality and known checks

UI tests cover application shell, responsive controls, picker shells, invoice dialogs, line-outcome/exchange panels, inventory cost visibility, Ecommerce site-directory controls and priority-template district-rate preview, order create/error paths, and stock badges. The latest full-suite run passed all 17 files / 68 tests; a concurrent typecheck/lint/UI run had previously caused resource-sensitive test timeouts. ESLint currently reports five `<img>` warnings in rack screens; optimizing those images is a performance follow-up, not a lint error. No manual browser acceptance or production build is claimed by this audit.
