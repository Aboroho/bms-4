'use client';

import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export function FormBanner({
  tone = 'error',
  title,
  description,
}: {
  tone?: 'error' | 'success' | 'info';
  title?: string;
  description?: React.ReactNode;
}) {
  if (tone === 'success') {
    return (
      <Alert variant="success">
        <CheckCircle2 />
        <AlertTitle>{title ?? 'Saved'}</AlertTitle>
        {description ? <AlertDescription>{description}</AlertDescription> : null}
      </Alert>
    );
  }
  if (tone === 'info') {
    return (
      <Alert variant="info">
        <Info />
        <AlertTitle>{title ?? 'Heads up'}</AlertTitle>
        {description ? <AlertDescription>{description}</AlertDescription> : null}
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertTriangle />
      <AlertTitle>{title ?? 'Something went wrong'}</AlertTitle>
      {description ? <AlertDescription>{description}</AlertDescription> : null}
    </Alert>
  );
}
