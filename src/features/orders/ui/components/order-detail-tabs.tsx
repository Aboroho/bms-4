import { TabsContent } from '@/components/ui/tabs';
import { ExchangePanel } from '@/features/returns/ui/components//exchange-panel';
import { ExchangeHistoryTab } from '@/features/returns/ui/components//exchange-history-tab';
import { LineOutcomesPanel } from '@/features/orders/ui/components//line-outcomes-panel';
import type { OrderDetailTabProps } from './order-detail-tab-props';
import { OrderDetailLineItemsTab } from './order-detail-line-items-tab';
import { OrderDetailCustomerCourierTab } from './order-detail-customer-courier-tab';
import { OrderDetailFinancialTab } from './order-detail-financial-tab';
import { OrderDetailActivityTab } from './order-detail-activity-tab';
import { OrderDetailTabsShell } from './order-detail-tabs-shell';
import { can } from '@/lib/auth/authorize';

/**
 * Order detail tab panels: line items, customer/courier, delivery, audit.
 *
 * The panels are built here on the server and handed to the client shell, which
 * only decides which one is visible and how the section switch is presented on a
 * phone versus a tablet or desktop.
 */
export function OrderDetailTabs(props: OrderDetailTabProps) {
  const { order, isCancelledExchange, can, canRecordDelivery, canCancelExchange, returnStores, pendingExchangeReceipts, defaultReturnStoreId, exchangeEligibleLines, lineOutcomeAllocations, previousExchangeOrder, createdExchangeOrders, canViewFinancialSummary } = props;

  const sections = [
    { value: 'line-items', label: 'Overview and Items' },
    { value: 'customer-courier', label: 'Customer & courier' },
    { value: 'return-delivery', label: 'Return & delivery' },
    { value: 'exchange', label: 'Exchange' },
    ...(canViewFinancialSummary ? [{ value: 'financial-summary', label: 'Financial summary' }] : []),
    { value: 'related-activity', label: 'Related activity' },
    { value: 'exchange-history', label: 'Exchange history' },
  ];

  const panels = {
    'line-items': <OrderDetailLineItemsTab {...props} />,
    'customer-courier': <OrderDetailCustomerCourierTab {...props} />,
    'return-delivery': (
      <TabsContent value="return-delivery" className="space-y-4">
        <LineOutcomesPanel
          orderId={order.id}
          version={order.version}
          allocations={lineOutcomeAllocations}
          canRecordDelivery={canRecordDelivery}
          canStartReturn={!isCancelledExchange && can('returns.process')}
          canReceiveReturn={!isCancelledExchange && can('returns.outcome')}
          canCancelExchange={canCancelExchange}
          stores={returnStores}
          defaultStoreId={defaultReturnStoreId}
        />
      </TabsContent>
    ),
    exchange: (
      <TabsContent value="exchange" className="space-y-4">
        <ExchangePanel
          orderId={order.id}
          orderCode={order.code}
          lines={exchangeEligibleLines}
          canStartExchange={!isCancelledExchange && can('exchanges.manage') && can('orders.create')}
          pendingReceipts={pendingExchangeReceipts}
        />
      </TabsContent>
    ),
    ...(canViewFinancialSummary ? { 'financial-summary': <OrderDetailFinancialTab {...props} /> } : {}),
    'related-activity': <OrderDetailActivityTab {...props} />,
    'exchange-history': (
      <TabsContent value="exchange-history" className="space-y-4">
        <ExchangeHistoryTab previousOrder={previousExchangeOrder} createdOrders={createdExchangeOrders} />
      </TabsContent>
    ),
  };

  return <OrderDetailTabsShell sections={sections} panels={panels} />;
}
