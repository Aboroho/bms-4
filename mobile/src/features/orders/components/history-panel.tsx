import { useState } from 'react';
import { View } from 'react-native';
import { formatDateTime } from '@/lib';
import { statusLabel } from '@/lib/status';
import type { OrderDetail } from '@/api/types';
import { Tabs, Badge } from '@/components/ui/overlays';
import { UText } from '@/components/ui/primitives';
import { SectionCard } from '@/components/shared/layout';
import { EmptyState } from '@/components/shared/states';

/** Timeline tab: status history, delivery events, and the audit trail. */
export function HistoryPanel({ order }: { order: OrderDetail }) {
  const [tab, setTab] = useState('status');

  return (
    <View className="gap-3">
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'status', label: 'Status' },
          { value: 'delivery', label: 'Delivery' },
          { value: 'audit', label: 'Audit' },
        ]}
      />

      {tab === 'status' && (
        <SectionCard title="Status history">
          {order.statusHistory.length === 0 ? (
            <EmptyState title="No status changes yet" />
          ) : (
            <View className="gap-3">
              {order.statusHistory.map((entry) => (
                <View key={entry.id} className="flex-row gap-3">
                  <View className="w-2 items-center">
                    <View className="h-2 w-2 rounded-full bg-primary mt-1.5" />
                    <View className="flex-1 w-px bg-border" />
                  </View>
                  <View className="flex-1 gap-0.5 pb-2">
                    <UText className="text-sm font-medium">
                      {entry.fromStatus ? `${statusLabel(entry.fromStatus)} → ` : ''}
                      {statusLabel(entry.toStatus)}
                      {entry.quantity ? ` × ${entry.quantity}` : ''}
                    </UText>
                    <UText variant="caption">
                      {formatDateTime(entry.createdAt)} · {entry.actorName ?? 'System'}
                      {entry.isSystem ? ' (system)' : ''}
                    </UText>
                    {entry.reason && (
                      <UText variant="caption" className="text-foreground">
                        {entry.reason}
                      </UText>
                    )}
                  </View>
                </View>
              ))}
            </View>
          )}
        </SectionCard>
      )}

      {tab === 'delivery' && (
        <SectionCard title="Delivery events">
          {order.deliveries.length === 0 ? (
            <EmptyState title="No delivery events" />
          ) : (
            <View className="gap-3">
              {order.deliveries.map((event) => (
                <View key={event.id} className="gap-0.5">
                  <UText className="text-sm font-medium">{event.event}</UText>
                  {event.detail && (
                    <UText variant="caption" className="text-foreground">
                      {event.detail}
                    </UText>
                  )}
                  <UText variant="caption">
                    {formatDateTime(event.createdAt)} · {event.actorName ?? 'System'}
                  </UText>
                </View>
              ))}
            </View>
          )}
        </SectionCard>
      )}

      {tab === 'audit' && (
        <SectionCard title="Audit trail">
          {order.activityLogs.length === 0 ? (
            <EmptyState title="No audit entries" />
          ) : (
            <View className="gap-3">
              {order.activityLogs.map((log) => (
                <View key={log.id} className="gap-0.5">
                  <View className="flex-row items-center gap-2">
                    <UText className="text-sm font-medium flex-1">{log.action}</UText>
                    <Badge>{log.module}</Badge>
                  </View>
                  <UText variant="caption">
                    {formatDateTime(log.createdAt)} · {log.actorName ?? 'System'}
                    {log.entityRef ? ` · ${log.entityRef}` : ''}
                  </UText>
                  {log.reason && (
                    <UText variant="caption" className="text-foreground">
                      Reason: {log.reason}
                    </UText>
                  )}
                </View>
              ))}
            </View>
          )}
        </SectionCard>
      )}
    </View>
  );
}
