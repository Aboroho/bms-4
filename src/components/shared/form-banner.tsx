'use client';

import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export function FormBanner({
  tone = 'error',
  title,
  description,
  id,
}: {
  tone?: 'error' | 'success' | 'info';
  title?: string;
  description?: React.ReactNode;
  /** Anchor for `focusById`/scroll-to-banner when a submit fails for a non-field reason. */
  id?: string;
}) {
  if (tone === 'success') {
    return (
      <Alert variant="success" id={id}>
        <CheckCircle2 />
        <AlertTitle>{title ?? 'Saved'}</AlertTitle>
        {description ? <AlertDescription>{description}</AlertDescription> : null}
      </Alert>
    );
  }
  if (tone === 'info') {
    return (
      <Alert variant="info" id={id}>
        <Info />
        <AlertTitle>{title ?? 'Heads up'}</AlertTitle>
        {description ? <AlertDescription>{description}</AlertDescription> : null}
      </Alert>
    );
  }
  return (
    <Alert variant="destructive" id={id}>
      <AlertTriangle />
      <AlertTitle>{title ?? 'Something went wrong'}</AlertTitle>
      {description ? <AlertDescription>{description}</AlertDescription> : null}
    </Alert>
  );
}
