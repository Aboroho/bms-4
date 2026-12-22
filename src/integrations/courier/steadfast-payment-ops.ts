import { CourierIntegrationError } from '@/integrations/courier/types';
import type {
  CourierCredentials,
  CourierPaymentConsignment,
  CourierPaymentListOptions,
  CourierPaymentSnapshot,
  CourierPaymentSummary,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
import { callJson, MAX_STEADFAST_PAYMENT_PAGES } from './steadfast-transport';
import { asObject, asString, asFiniteNumber, paymentMoney, responseRows, hasRowsContainer, paymentListRows, steadfastPaymentId, steadfastPaymentRequestId, steadfastPaymentStatus, unwrapObject } from './steadfast-normalize';
import type { SteadfastProvider } from './steadfast-transport';
import { SteadfastBody } from './steadfast-transport';
import { normalizeSteadfastPaymentId } from './steadfast-normalize';
import { can } from '@/lib/auth/authorize';

/**
 * Bill counts are whole numbers. A count alias that carries anything else
 * (a fractional or negative amount) is ignored rather than stored in the
 * integer `dueBills` / `paidBills` columns or failing the whole import.
 */
function billCount(value: unknown): number | null {
  const count = asFiniteNumber(value);
  return count !== null && Number.isInteger(count) && count >= 0 ? count : null;
}

/**
 * Payment-level charge aliases, in priority order.
 *
 * Explicit charge fields win; Steadfast's documented payment fields are the
 * fallback: `due_bills` is the payment's courier **delivery** charge and
 * `charges` is its **COD** charge. Both are money for the entire payment and
 * are never derived from matched orders. The monetary `due_bills` deliberately
 * does not appear in the count aliases below.
 */
const PAYMENT_DELIVERY_CHARGE_KEYS = ['delivery_charge', 'deliveryCharge', 'delivery_fee', 'deliveryFee', 'due_bills'];
const PAYMENT_COD_CHARGE_KEYS = ['cod_charge', 'codCharge', 'cod_fee', 'codFee', 'charges'];

export const steadfastPaymentOps: Pick<SteadfastProvider, 'listPayments' | 'fetchPayment'> & ThisType<SteadfastProvider> = {
  async listPayments(credentials: CourierCredentials, options: CourierPaymentListOptions = {}): Promise<CourierPaymentSummary[]> {
    const payments: CourierPaymentSummary[] = [];
    const firstPage = Number.isInteger(options.page) && (options.page ?? 0) > 0 ? options.page! : 1;
    const singlePage = options.page !== undefined;
    const finalPage = singlePage ? firstPage : firstPage + MAX_STEADFAST_PAYMENT_PAGES - 1;
    for (let page = firstPage; page <= finalPage; page += 1) {
      const response = await callJson(credentials, '/payments', 'GET', undefined, {
        query: page > 1 ? { page: String(page) } : {},
      });
      const rawRows = paymentListRows(response);
      if (!rawRows) throw new CourierIntegrationError('steadfast', 'Steadfast payment list did not include a payment-row collection.');
      const rows = rawRows.map(asObject);
      if (rows.some((row) => !row)) throw new CourierIntegrationError('steadfast', 'Steadfast payment list contains a malformed payment row.');
      for (const row of rows as SteadfastBody[]) {
        const rawPaymentId = steadfastPaymentId(row);
        // Preserve malformed list entries so the payment service can reject the
        // entire sync atomically instead of silently importing only some batches.
        payments.push({
          paymentId: rawPaymentId ?? '',
          status: steadfastPaymentStatus(row) ?? 'unknown',
          statusLabel: asString(row.status_label),
          method: asString(row.method),
          createdAt: asString(row.created_at),
          readyAt: asString(row.ready_at),
          paidAt: asString(row.paid_at),
          amount: paymentMoney(row, ['total_received', 'totalReceived', 'received_amount', 'receivedAmount', 'total', 'amount']),
          total: paymentMoney(row, ['total']),
          // Steadfast uses `amount` for collected value when the batch response
          // also separates the net payout as `total`.
          totalCollected: paymentMoney(row, ['total_collected', 'totalCollected', 'total_collection', 'totalCollection', 'total_amount', 'totalAmount', 'collected_amount', 'collectedAmount', 'amount_collected', 'amountCollected', 'amount']),
          totalReceived: paymentMoney(row, ['total_received', 'totalReceived', 'received_amount', 'receivedAmount', 'total', 'amount']),
          totalOrderCount: asFiniteNumber(row.total_order_count ?? row.totalOrderCount ?? row.total_orders ?? row.totalOrders ?? row.consignment_count ?? row.consignmentCount),
          dueBills: billCount(row.due_bill_count ?? row.dueBillCount ?? row.due_bills_count ?? row.dueBillsCount),
          paidBills: billCount(row.paid_bill_count ?? row.paidBillCount ?? row.paid_bills_count ?? row.paidBillsCount ?? row.paid_bills),
          responsePayload: row,
        });
      }
      const data = asObject(response?.data);
      const pageInfo = asObject(response?.meta) ?? asObject(response?.pagination) ?? asObject(data?.meta);
      const lastPage = asFiniteNumber(pageInfo?.last_page ?? pageInfo?.total_pages);
      if (singlePage || rows.length === 0 || (lastPage !== null && page >= lastPage)) break;
      if (page === finalPage) {
        throw new CourierIntegrationError('steadfast', `Steadfast payment list exceeded the ${MAX_STEADFAST_PAYMENT_PAGES}-page sync limit. Nothing was imported.`);
      }
    }
    return payments;
  },

  async fetchPayment(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot> {
    const canonicalId = normalizeSteadfastPaymentId(paymentId);
    const requestId = steadfastPaymentRequestId(canonicalId);
    const response = await callJson(credentials, `/payments/${encodeURIComponent(requestId)}`, 'GET');
    const body = unwrapObject(response);
    if (!body) throw new CourierIntegrationError('steadfast', 'Steadfast returned an empty payment response.');
    const rowKeys = ['consignments', 'parcels', 'orders', 'data'];
    if (!hasRowsContainer(body, rowKeys)) {
      throw new CourierIntegrationError('steadfast', 'Steadfast payment detail did not include its associated order rows.');
    }
    const parcelRows = responseRows(body, rowKeys);
    const consignments: CourierPaymentConsignment[] = parcelRows.map((row) => {
      const consignmentId = asString(row.consignment_id) ?? asString(row.consignmentId);
      const invoice = asString(row.invoice);
      const trackingCode = asString(row.tracking_code) ?? asString(row.trackingCode);
      const reference = invoice ?? consignmentId ?? trackingCode ?? asString(row.reference) ?? '';
      const totalLot = asFiniteNumber(row.total_lot ?? row.totalLot);
      const exchange = typeof row.exchange === 'boolean' ? (row.exchange ? 'Yes' : 'No') : asString(row.exchange);
      return {
        consignmentId,
        reference,
        invoice,
        trackingCode,
        trackingLink: asString(row.tracking_link) ?? asString(row.tracking_url) ?? asString(row.trackingUrl),
        recipientName: asString(row.recipient_name) ?? asString(row.recipientName),
        recipientPhone: asString(row.recipient_phone) ?? asString(row.recipientPhone),
        recipientAddress: asString(row.recipient_address) ?? asString(row.recipientAddress),
        totalLot,
        codAmount: paymentMoney(row, ['cod_amount', 'codAmount']),
        exchange,
        status: asString(row.delivery_status) ?? asString(row.deliveryStatus) ?? asString(row.parcel_status) ?? asString(row.parcelStatus) ?? asString(row.status),
        note: asString(row.note) ?? asString(row.tracking_message) ?? asString(row.trackingMessage) ?? asString(row.message),
        createdAt: asString(row.created_at) ?? asString(row.createdAt),
        updatedAt: asString(row.updated_at) ?? asString(row.updatedAt),
        // Keep COD due distinct from collection; only explicit collection or received fields count here.
        collectedAmount: paymentMoney(row, [
          'collected_amount', 'collectedAmount', 'total_collected', 'totalCollected',
          'total_collection', 'totalCollection', 'collection_amount', 'collectionAmount',
          'amount_collected', 'amountCollected', 'received_amount', 'receivedAmount',
        ]),
        deliveryCharge: paymentMoney(row, ['delivery_charge', 'deliveryCharge', 'delivery_fee', 'deliveryFee']),
        codCharge: paymentMoney(row, ['cod_charge', 'codCharge', 'cod_fee', 'codFee']),
        otherCharge: paymentMoney(row, ['other_charge', 'otherCharge', 'additional_charge', 'additionalCharge']),
        returnCharge: paymentMoney(row, ['return_charge', 'returnCharge']),
        responsePayload: row,
      };
    });
    if (consignments.some((row) => !row.reference)) {
      throw new CourierIntegrationError('steadfast', 'Steadfast payment detail contains an order row without any usable reference.');
    }

    const resolvedPaymentId = steadfastPaymentId(body, canonicalId) ?? canonicalId;
    const totalReceived = paymentMoney(body, ['total_received', 'totalReceived', 'received_amount', 'receivedAmount', 'total', 'amount']);
    if (totalReceived === null) throw new CourierIntegrationError('steadfast', 'Steadfast payment detail did not include a documented total received.');
    return {
      paymentId: normalizeSteadfastPaymentId(resolvedPaymentId),
      status: steadfastPaymentStatus(body) ?? 'unknown',
      statusLabel: asString(body.status_label) ?? asString(body.statusLabel),
      method: asString(body.method) ?? asString(body.payment_method) ?? asString(body.paymentMethod),
      createdAt: asString(body.created_at) ?? asString(body.createdAt),
      readyAt: asString(body.ready_at) ?? asString(body.readyAt),
      paidAt: asString(body.paid_at) ?? asString(body.paidAt),
      amount: totalReceived,
      total: paymentMoney(body, ['total']),
      // Steadfast's `amount` is the collected total when `total` separately
      // reports the net payout; explicitly named collection fields take priority.
      totalCollected: paymentMoney(body, [
        'total_collected', 'totalCollected', 'total_collection', 'totalCollection',
        'total_amount', 'totalAmount', 'collected_amount', 'collectedAmount',
        'amount_collected', 'amountCollected', 'amount',
      ]),
      totalReceived,
      totalOrderCount: asFiniteNumber(body.total_order_count ?? body.totalOrderCount ?? body.total_orders ?? body.totalOrders ?? body.consignment_count ?? body.consignmentCount) ?? parcelRows.length,
      /*
       * Counts stay counts: `due_bills` in this response is money (mapped to
       * `deliveryCharge` below) and must never reach the integer `dueBills`.
       */
      dueBills: billCount(body.due_bill_count ?? body.dueBillCount ?? body.due_bills_count ?? body.dueBillsCount),
      paidBills: billCount(body.paid_bill_count ?? body.paidBillCount ?? body.paid_bills_count ?? body.paidBillsCount ?? body.paid_bills),
      // Payment-level charges as the courier reported them for the whole payment.
      deliveryCharge: paymentMoney(body, PAYMENT_DELIVERY_CHARGE_KEYS),
      codCharge: paymentMoney(body, PAYMENT_COD_CHARGE_KEYS),
      otherCharge: paymentMoney(body, ['other_charge', 'otherCharge', 'additional_charge', 'additionalCharge']),
      returnCharge: paymentMoney(body, ['return_charge', 'returnCharge']),
      consignments,
      responsePayload: response,
    };
  },

};
