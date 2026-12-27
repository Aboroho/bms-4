'use client';

import * as React from 'react';
import { ArrowLeft, Info } from 'lucide-react';
import type { CommunicationPlatformKey } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';

/**
 * The one compact chat header — identical on desktop and mobile, rendered
 * exactly once per layout. Back (mobile inbox / contextual origin),
 * initials avatar, customer name, platform indicator and the connected
 * account/store line; customer/order details themselves live in the
 * context panel/sheet behind the info button, never as permanent chrome.
 */

const PLATFORM_DOT: Record<CommunicationPlatformKey, string> = {
  MESSENGER: 'bg-sky-500',
  INSTAGRAM: 'bg-pink-500',
  WHATSAPP: 'bg-emerald-500',
};

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0]!}${words[1]![0]!}`.toUpperCase();
}

export function ChatHeader({
  title,
  subtitle,
  platform,
  accountConnected,
  avatarUrl = null,
  onBack,
  backLabel,
  backLabelVisible = false,
  onInfo,
  actions,
}: {
  title: string;
  subtitle: string;
  platform: CommunicationPlatformKey;
  accountConnected: boolean;
  /** Profile pictures are not stored by this integration; initials stand in. */
  avatarUrl?: string | null;
  onBack?: () => void;
  /** Accessible name for the back button (also its tooltip). */
  backLabel?: string;
  /** Also render the label text beside the chevron (contextual origin). */
  backLabelVisible?: boolean;
  onInfo?: () => void;
  actions?: React.ReactNode;
}) {
  return (
    <div
      className="flex shrink-0 items-center gap-1.5 border-b bg-background px-1.5 pb-1.5 sm:px-2.5"
      style={{ paddingTop: 'max(0.375rem, env(safe-area-inset-top))' }}
      data-chat-header
    >
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 hover:bg-muted"
          aria-label={backLabel ?? 'Back to conversation list'}
          data-chat-back
        >
          <ArrowLeft className="size-5 shrink-0" aria-hidden />
          {backLabelVisible && backLabel ? <span className="max-w-24 truncate text-sm font-medium sm:max-w-none">{backLabel}</span> : null}
        </button>
      ) : null}
      <div
        className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10 text-xs font-semibold text-primary"
        aria-hidden
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- initials are the norm; a future avatar URL is a plain internal/proxied image */}
        {avatarUrl ? <img src={avatarUrl} alt="" className="size-full object-cover" loading="lazy" /> : initialsOf(title)}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold leading-tight">{title}</p>
        <p className="flex items-center gap-1 truncate text-[11px] leading-tight text-muted-foreground">
          <span className={`size-1.5 shrink-0 rounded-full ${PLATFORM_DOT[platform]}`} aria-hidden />
          <span className="shrink-0 font-medium">{PLATFORM_SHORT_LABELS[platform]}</span>
          <span className="truncate">· {subtitle}</span>
        </p>
      </div>
      {!accountConnected ? (
        <span className="shrink-0 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">Disconnected</span>
      ) : null}
      {actions}
      {onInfo ? (
        <button
          type="button"
          onClick={onInfo}
          className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md hover:bg-muted"
          aria-label="Conversation details"
          data-chat-info
        >
          <Info className="size-5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
