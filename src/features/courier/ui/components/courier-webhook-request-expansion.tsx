'use client';

import * as React from 'react';
import { toast } from 'sonner';
import {
  loadCourierWebhookRequestDetailAction,
  revealCourierWebhookRawAction,
} from '@/features/courier/server/actions';
import { CourierWebhookRequestDetails } from './courier-webhook-request-details';

type Detail = Extract<Awaited<ReturnType<typeof loadCourierWebhookRequestDetailAction>>, { ok: true }>['data'];
type Raw = Extract<Awaited<ReturnType<typeof revealCourierWebhookRawAction>>, { ok: true }>['data'];

/**
 * Secondary, on-demand detail for one audited attempt.
 *
 * The list never carries a raw body, transport headers or a provider payload;
 * those are loaded only when the operator explicitly reveals them, and only if
 * the server grants the dedicated raw-data permission.
 */
export function CourierWebhookRequestExpansion({
  requestId,
  canRevealRaw,
}: {
  requestId: string;
  canRevealRaw: boolean;
}) {
  const [detail, setDetail] = React.useState<Detail | null>(null);
  const [raw, setRaw] = React.useState<Raw | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [revealing, setRevealing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void loadCourierWebhookRequestDetailAction({ requestId }).then((result) => {
      if (cancelled) return;
      if (result.ok) setDetail(result.data);
      else setError(result.error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [requestId]);

  const reveal = async () => {
    setRevealing(true);
    try {
      const result = await revealCourierWebhookRawAction({ requestId });
      if (result.ok) setRaw(result.data);
      else toast.error(result.error);
    } finally {
      setRevealing(false);
    }
  };

  if (loading) return <p className="text-xs text-muted-foreground">Loading request details…</p>;
  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!detail) return null;

  return (
    <CourierWebhookRequestDetails
      detail={detail}
      raw={raw}
      canRevealRaw={canRevealRaw}
      revealing={revealing}
      onReveal={reveal}
      onHideRaw={() => setRaw(null)}
    />
  );
}
