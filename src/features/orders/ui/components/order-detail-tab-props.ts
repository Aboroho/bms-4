import type { loadOrderDetailPage } from '@/features/orders/server';
import { can } from '@/lib/auth/authorize';

type Loader = Awaited<ReturnType<typeof loadOrderDetailPage>>;

/** The full read-model slice the order detail tab panels are rendered from. */
export type OrderDetailTabProps = Pick<Loader, 'user' | 'order' | 'isCancelledExchange' | 'showCosts' | 'canManageCourier' | 'can' | 'requiresEditReason' | 'canEditOrder' | 'canEditLineItems' | 'canRecordDelivery' | 'canStartReturn' | 'canReceiveReturn' | 'lineOutcomePermissions' | 'canCancelExchange' | 'canViewExchanges' | 'canStartExchange' | 'catalogueOptions' | 'returns' | 'returnStores' | 'pendingExchangeReceipts' | 'defaultReturnStoreId' | 'refundPanelEntries' | 'exchangeEligibleLines' | 'lineOutcomeAllocations' | 'previousExchangeOrder' | 'createdExchangeOrders' | 'courierOptions' | 'providerName' | 'defaultRecipientAddress' | 'orderEditorLines' | 'codDue' | 'financials' | 'canViewFinancialSummary' | 'dispatchedCost' | 'exchangeRelationshipBlocks' | 'relatedActivity' | 'activityTimeline'>;
