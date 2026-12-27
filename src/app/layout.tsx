import type { Metadata, Viewport } from 'next';
import { FALLBACK_BUSINESS_NAME } from '@/lib/branding';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { ActionErrorGuard } from '@/components/shared/action-error-guard';
import { PerfProfiler } from '@/components/perf/perf-profiler';
import './globals.css';

/**
 * Neutral root defaults only. The configured business identity (page-title
 * template, application name, favicon) is applied by the dashboard and
 * authentication segments via `generateMetadata`, so unrelated public
 * routes keep their own metadata and never read branding settings.
 */
export const metadata: Metadata = {
  // Plain string (no template): segments that configure branding supply
  // their own title template; everything else keeps its own titles as-is.
  title: FALLBACK_BUSINESS_NAME,
  description: 'Business management dashboard: catalogue, inventory, purchasing, orders, courier, returns and settlement.',
  applicationName: FALLBACK_BUSINESS_NAME,
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#FBF9F8' },
    { media: '(prefers-color-scheme: dark)', color: '#211B1B' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className="font-sans">
      <body>
        <ThemeProvider>
          {process.env.NEXT_PUBLIC_PERF_PROFILER === '1' ? <PerfProfiler>{children}</PerfProfiler> : children}
          <ActionErrorGuard />
          <Toaster position="top-right" closeButton richColors />
        </ThemeProvider>
      </body>
    </html>
  );
}
