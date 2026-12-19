'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { markAllNotificationsReadAction } from '@/features/notifications/server/actions';

export function NotificationActions({ hasUnread }: { hasUnread: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  if (!hasUnread) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      loading={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await markAllNotificationsReadAction();
          if (result.ok) {
            toast.success(`Marked ${result.data.count} notification(s) as read.`);
            router.refresh();
          } else {
            toast.error(result.error);
          }
        })
      }
    >
      Mark all as read
    </Button>
  );
}
