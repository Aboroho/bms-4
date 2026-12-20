import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ExchangePanel } from '@/features/returns/ui/components//exchange-panel';
import { ExchangeHistoryTab } from '@/features/returns/ui/components//exchange-history-tab';
import { LineOutcomesPanel } from '@/features/orders/ui/components//line-outcomes-panel';
import type { OrderDetailTabProps } from './order-detail-tab-props';
import { OrderDetailLineItemsTab } from './order-detail-line-items-tab';
import { OrderDetailCustomerCourierTab } from './order-detail-customer-courier-tab';
import { OrderDetailFinancialTab } from './order-detail-financial-tab';
import { OrderDetailActivityTab } from './order-detail-activity-tab';

/**
 * Order detail tab panels: line items, customer/courier, delivery, audit.
 */
export function OrderDetailTabs(props: OrderDetailTabProps) {
  const { order, isCancelledExchange, can, canRecordDelivery, returnStores, pendingExchangeReceipts, defaultReturnStoreId, exchangeEligibleLines, lineOutcomeAllocations, previousExchangeOrder, createdExchangeOrders, canViewFinancialSummary } = props;
  return (
      <Tabs defaultValue="line-items" className="w-full space-y-4">
        <TabsList className="flex h-auto w-full flex-nowrap justify-start gap-1 overflow-x-auto scrollbar-thin [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:[scrollbar-width:thin]">
          <TabsTrigger value="line-items" className="shrink-0 flex-none sm:flex-initial">Line Items</TabsTrigger>
          <TabsTrigger value="customer-courier" className="shrink-0 flex-none sm:flex-initial">Customer &amp; Courier</TabsTrigger>
          <TabsTrigger value="return-delivery" className="shrink-0 flex-none sm:flex-initial">Return &amp; Delivery</TabsTrigger>
          <TabsTrigger value="exchange" className="shrink-0 flex-none sm:flex-initial">Exchange</TabsTrigger>
          {canViewFinancialSummary ? <TabsTrigger value="financial-summary" className="shrink-0 flex-none sm:flex-initial">Financial Summary</TabsTrigger> : null}
          <TabsTrigger value="related-activity" className="shrink-0 flex-none sm:flex-initial">Related Activity</TabsTrigger>
          <TabsTrigger value="exchange-history" className="shrink-0 flex-none sm:flex-initial">Exchange History</TabsTrigger>
        </TabsList>

        <OrderDetailLineItemsTab {...props} />

        <OrderDetailCustomerCourierTab {...props} />

        <TabsContent value="return-delivery" className="space-y-4">
          <LineOutcomesPanel
            orderId={order.id}
            version={order.version}
            allocations={lineOutcomeAllocations}
            canRecordDelivery={canRecordDelivery}
            canStartReturn={!isCancelledExchange && can('returns.process')}
            canReceiveReturn={!isCancelledExchange && can('returns.outcome')}
            stores={returnStores}
            defaultStoreId={defaultReturnStoreId}
          />
        </TabsContent>

        <TabsContent value="exchange" className="space-y-4">
          <ExchangePanel
            orderId={order.id}
            orderCode={order.code}
            lines={exchangeEligibleLines}
            canStartExchange={!isCancelledExchange && can('exchanges.manage') && can('orders.create')}
            pendingReceipts={pendingExchangeReceipts}
          />
        </TabsContent>

        <OrderDetailFinancialTab {...props} />

        <OrderDetailActivityTab {...props} />

        <TabsContent value="exchange-history" className="space-y-4">
          <ExchangeHistoryTab previousOrder={previousExchangeOrder} createdOrders={createdExchangeOrders} />
        </TabsContent>
      </Tabs>
  );
}
