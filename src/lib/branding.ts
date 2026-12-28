import type { Metadata } from 'next';

import { initials } from '@/lib/utils';

/**
 * Dashboard identity, resolved from the General settings (`businessName`,
 * `logoUrl`, `dashboardIconUrl`, `dashboardSubtitle` in `@/lib/settings`).
 *
 * This module is deliberately free of server-only imports so the client
 * shell, the settings preview and the server layouts all resolve branding
 * through the exact same rules. There is no hardcoded business name: when
 * nothing is configured the neutral {@link FALLBACK_BUSINESS_NAME} is used.
 */

export const FALLBACK_BUSINESS_NAME = 'Business dashboard';

export type DashboardBranding = {
  /** Display name: sidebar, mobile header, sign-in screen, browser titles. */
  name: string;
  /** Optional small line under the name in the sidebar. Empty hides it. */
  subtitle: string;
  /** Full (usually horizontal) logo URL as configured; '' when not set. */
  logoUrl: string;
  /** Optional square icon for collapsed/mobile/favicon use; '' when not set. */
  iconUrl: string;
};

/** Loose shape of the stored General settings document branding fields. */
export type BrandingGeneralSettings = {
  businessName?: string | null;
  logoUrl?: string | null;
  dashboardIconUrl?: string | null;
  dashboardSubtitle?: string | null;
};

/**
 * Resolves the stored settings into the identity every surface renders.
 * Older settings documents that predate the icon/subtitle fields simply
 * resolve those to ''.
 */
export function resolveBranding(general: BrandingGeneralSettings): DashboardBranding {
  return {
    name: general.businessName?.trim() || FALLBACK_BUSINESS_NAME,
    subtitle: general.dashboardSubtitle?.trim() ?? '',
    logoUrl: general.logoUrl?.trim() ?? '',
    iconUrl: general.dashboardIconUrl?.trim() ?? '',
  };
}

/** Neutral monogram letters derived from the configured name (never a fixed brand). */
export function brandingInitials(branding: Pick<DashboardBranding, 'name'>): string {
  return initials(branding.name) || 'B';
}

export function isLocalUploadUrl(url: string): boolean {
  return url.startsWith('/api/uploads/') || url.startsWith('/media/');
}

/** True for any URL served by the central media library (canonical or legacy). */
export function isManagedMediaUrl(url: string): boolean {
  return isLocalUploadUrl(url);
}

/**
 * The `src` to render for a configured branding image. Uploaded files are
 * served through the narrow public branding endpoint (the generic uploads
 * route requires a session, which the sign-in screen and favicon cannot
 * provide); external http(s) URLs are used directly.
 */
export function brandingImageSrc(url: string, kind: 'logo' | 'icon'): string {
  return isLocalUploadUrl(url) ? `/api/branding/${kind}` : url;
}

/**
 * Next.js metadata for the dashboard and authentication segments: page
 * titles become `{Page} · {name}`, the application name is the configured
 * name, and the favicon is the public branding endpoint (configured square
 * icon, or a generated neutral monogram — never a wide logo).
 */
export function dashboardMetadata(branding: DashboardBranding): Metadata {
  return {
    title: { default: branding.name, template: `%s · ${branding.name}` },
    applicationName: branding.name,
    icons: { icon: '/api/branding/icon' },
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * A neutral SVG monogram generated from the configured business name.
 * Served as the favicon (and as the branding endpoint's fallback) when no
 * square icon is configured, so logged-out surfaces always have a mark.
 */
export function brandingMonogramSvg(branding: Pick<DashboardBranding, 'name'>): string {
  const letters = escapeXml(brandingInitials(branding));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#941B24"/><text x="32" y="42" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700" fill="#FFFFFF" text-anchor="middle">${letters}</text></svg>`;
}
