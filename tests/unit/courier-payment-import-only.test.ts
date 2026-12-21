import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const listPage = readFileSync('src/app/(dashboard)/courier-payment/page.tsx', 'utf8');
const detailPage = readFileSync('src/app/(dashboard)/courier-payment/[id]/page.tsx', 'utf8');
const paymentActions = readFileSync('src/features/payments/server/actions.ts', 'utf8');
const syncCommand = readFileSync('src/features/payments/application/commands/payment-sync.ts', 'utf8');
const settlement = readFileSync('src/features/payments/application/commands/payment-sync-settlement.ts', 'utf8');
const snapshot = readFileSync('src/features/payments/application/commands/payment-sync-snapshot.ts', 'utf8');
const scheme = readFileSync('src/features/payments/schemas/payments.schema.ts', 'utf8');
const apiActions = readFileSync('src/lib/api/v1/actions.ts', 'utf8');
const courierService = readFileSync('src/integrations/courier/service.ts', 'utf8');
const capabilities = readFileSync('src/integrations/courier/index.ts', 'utf8');
const providerQueries = readFileSync('src/features/courier/application/queries/courier-provider-queries.ts', 'utf8');
const dialogs = readFileSync('src/features/payments/ui/components/payment-sync-dialogs.tsx', 'utf8');
const batchCommands = readFileSync('src/features/payment-batches/application/commands.ts', 'utf8');
const batchSchema = readFileSync('src/features/payment-batches/schemas/payment-batches.schema.ts', 'utf8');
const batchActions = readFileSync('src/features/payment-batches/server/actions.ts', 'utf8');
const batchDetail = readFileSync('src/features/payment-batches/ui/components/payment-batch-detail-workspace.tsx', 'utf8');

describe('courier payments are added by payment ID only', () => {
  it('offers no bulk payment-list synchronization in the list UI or its dialog', () => {
    expect(listPage).not.toContain('SyncPaymentsDialog');
    expect(listPage).not.toContain('canSync');
    expect(listPage).toContain('<AddPaymentDialog');
    expect(dialogs).not.toContain('export function SyncPaymentsDialog');
    expect(dialogs).not.toContain('syncCourierPaymentsAction');
    expect(dialogs).toContain('importCourierPaymentAction');
  });

  it('removes the list-level sync command, action, schema and API alias', () => {
    expect(syncCommand).not.toContain('listCourierPaymentSummaries');
    expect(syncCommand).not.toContain('export async function syncCourierPayments');
    expect(paymentActions).not.toContain('syncCourierPaymentsAction');
    expect(scheme).not.toContain('syncPaymentsSchema');
    expect(apiActions).not.toContain("'payments/sync-provider'");
    // The individual payment actions stay in place.
    expect(apiActions).toContain("'payments/import-provider-payment': Payments.importCourierPaymentAction");
    expect(apiActions).toContain("'payments/resync-provider-payment': Payments.resyncCourierPaymentAction");
  });

  it('drops the dead provider-statement query while keeping the adapter capability', () => {
    // No courier-feature query reads the whole provider payment list any more.
    expect(providerQueries).not.toContain('fetchCourierPaymentReport');
    expect(providerQueries).not.toContain('listCourierPaymentSummaries');
    // The provider client itself still exposes the statement endpoint with its adapter tests.
    expect(courierService).toContain('export async function listCourierPaymentSummaries');
    expect(capabilities).toContain("payments: ['listPayments', 'fetchPayment']");
  });

  it('imports exactly one provider payment through the detail lookup', () => {
    expect(syncCommand).toContain('fetchCourierPayment as fetchPaymentFromAdapter');
    expect(syncCommand).toContain('validatePaymentSnapshot');
    expect(syncCommand).toContain('upsertPaymentFromProvider');
  });
});

describe('payment-level figures are sourced from the courier payment API', () => {
  it('labels each payment-level figure with where it came from', () => {
    expect(snapshot).toContain("export type PaymentLevelSource = 'PAYMENT_API' | 'CONSIGNMENT_ROWS' | 'CARRIED_FORWARD'");
    expect(settlement).toContain('paymentLevelSources');
    expect(settlement).toContain('carryForward');
  });

  it('renders the detail cards and source table from the persisted payment-level snapshot', () => {
    for (const key of ['collected', 'received', 'deliveryCharge', 'codCharge']) {
      expect(detailPage).toContain(`paymentLevel.${key}.amount`);
    }
    expect(detailPage).toContain('Where each figure comes from');
    expect(detailPage).toContain("Matching orders' financial records");
    // Courier figures are no longer summed from the matched associations.
    expect(detailPage).not.toContain('sumReported(matchedAssociations');
  });

  it('keeps the list columns on the saved snapshot fields', () => {
    expect(listPage).toContain('row.apiTotalCollected');
    expect(listPage).toContain('row.apiTotalReceived');
    expect(listPage).toContain('row.deliveryCharge');
    expect(listPage).toContain('row.codCharge');
  });
});

describe('payment batch membership workflow', () => {
  it('adds orders through a locked, permission-checked command', () => {
    expect(batchCommands).toContain('export async function addOrdersToPaymentBatch');
    expect(batchCommands).toContain('requireOpenBatch(tx, input.paymentBatchId)');
    expect(batchCommands).toContain('evaluatePaymentBatchEligibility');
    expect(batchCommands).toContain('buildPaymentBatchSnapshot');
    expect(batchCommands).toContain('refreshAccountingBatchSummary');
    expect(batchSchema).toContain('export const addPaymentBatchOrdersSchema');
    expect(batchActions).toContain('addPaymentBatchOrdersAction');
    expect(batchDetail).toContain('addPaymentBatchOrdersAction');
    expect(batchDetail).toContain('listPaymentBatchCandidatesAction');
  });

  it('uses the accounting status as the only editability lock', () => {
    expect(batchCommands).toContain("locked.accountingStatus === 'ACCOUNTED'");
    expect(batchCommands).not.toContain('isLocked');
  });
});
