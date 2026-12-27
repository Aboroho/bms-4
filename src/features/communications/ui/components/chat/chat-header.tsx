'use client';

import * as React from 'react';
import { ArrowLeft, Info, User } from 'lucide-react';
import type { CommunicationPlatformKey } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';
import { PlatformIcon } from './platform-icon';

/**
 * The one compact chat header — identical on desktop and mobile, rendered
 * exactly once per layout. Back (mobile inbox / contextual origin), a
 * circular profile area (real picture when the API provides one, otherwise
 * a neutral profile placeholder — never initials), customer name, platform
 * icon + label and the connected account/store line; customer/order details
 * themselves live in the context panel/sheet behind the info button, never
 * as permanent chrome.
 */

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
  /**
   * Real customer profile picture when the API exposes one (cropped/centered
   * in the circle; a broken URL falls back to the placeholder). This
   * integration does not currently receive profile pictures, so callers pass
   * nothing and the neutral placeholder renders.
   */
  avatarUrl?: string | null;
  onBack?: () => void;
  /** Accessible name for the back button (also its tooltip). */
  backLabel?: string;
  /** Also render the label text beside the chevron (contextual origin). */
  backLabelVisible?: boolean;
  onInfo?: () => void;
  actions?: React.ReactNode;
}) {
  const [avatarFailed, setAvatarFailed] = React.useState(false);
  React.useEffect(() => setAvatarFailed(false), [avatarUrl]);
  const showAvatarImage = Boolean(avatarUrl) && !avatarFailed;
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
        className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-muted-foreground"
        aria-hidden
        data-chat-avatar-placeholder={!showAvatarImage || undefined}
      >
        {showAvatarImage ? (
          // eslint-disable-next-line @next/next/no-img-element -- caller-provided profile URL, rendered cropped in the circle
          <img src={avatarUrl!} alt="" className="size-full object-cover" loading="lazy" onError={() => setAvatarFailed(true)} />
        ) : (
          <User className="size-5" aria-hidden />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold leading-tight">{title}</p>
        <p className="flex items-center gap-1 truncate text-[11px] leading-tight text-muted-foreground">
          <PlatformIcon platform={platform} className="size-3.5 shrink-0" />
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
