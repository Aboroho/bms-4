import type { Metadata } from 'next';
import Link from 'next/link';
import { requireUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { formatRelative } from '@/lib/dates';
import { BellRing, CheckCircle2 } from 'lucide-react';
import { NotificationActions } from '@/features/notifications/components/notification-actions';

export const metadata: Metadata = { title: 'Notifications' };

export default async function NotificationsPage() {
  const user = await requireUser();
  const notifications = await prisma.notification.findMany({
    where: {
      isResolved: false,
      ...(user.isAdministrator ? {} : { OR: [{ storeId: null }, { storeId: { in: user.storeIds } }] }),
    },
    orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
    take: 100,
    select: { id: true, title: true, body: true, severity: true, link: true, code: true, createdAt: true, isRead: true },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Notifications"
        description="Condition-driven alerts. A warning clears automatically once the underlying issue is resolved."
        breadcrumbs={[{ label: 'Notifications' }]}
        actions={<NotificationActions hasUnread={notifications.some((notification) => !notification.isRead)} />}
      />
      {notifications.length === 0 ? (
        <EmptyState icon={CheckCircle2} title="You're all caught up" description="No unresolved alerts right now." />
      ) : (
        <div className="space-y-2">
          {notifications.map((notification) => (
            <Card key={notification.id} className={notification.isRead ? undefined : 'border-primary/40'}>
              <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <BellRing className="size-4 text-muted-foreground" aria-hidden />
                    <p className="text-sm font-medium">{notification.title}</p>
                    <Badge variant={notification.severity === 'CRITICAL' ? 'destructive' : 'warning'}>{notification.severity}</Badge>
                    {!notification.isRead ? <Badge variant="info">New</Badge> : null}
                  </div>
                  {notification.body ? <p className="text-sm text-muted-foreground">{notification.body}</p> : null}
                  <p className="text-xs text-muted-foreground">{formatRelative(notification.createdAt)}</p>
                </div>
                {notification.link ? (
                  <Link href={notification.link} className="text-sm font-medium text-primary underline-offset-2 hover:underline">
                    Review
                  </Link>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
