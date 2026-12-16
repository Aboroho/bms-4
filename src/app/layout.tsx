import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { ActionErrorGuard } from '@/components/shared/action-error-guard';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Shoes & Bags BMS', template: '%s · Shoes & Bags BMS' },
  description: 'Multi-store business management for a shoes and bags business: catalogue, inventory, purchasing, orders, courier, returns and settlement.',
  applicationName: 'Shoes & Bags BMS',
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
          {children}
          <ActionErrorGuard />
          <Toaster position="top-right" closeButton richColors />
        </ThemeProvider>
      </body>
    </html>
  );
}
