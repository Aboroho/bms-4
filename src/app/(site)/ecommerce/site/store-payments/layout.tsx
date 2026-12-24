/**
 * Store payment settings are reached from a site's Payments page. They share the
 * Ecommerce site route group so they never inherit the main BMS dashboard shell.
 */
export default function StorePaymentsLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-muted/30">{children}</div>;
}
