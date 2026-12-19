/**
 * Compatibility shim for the reports module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './application/queries/reports/report-scopes';
export * from './application/queries/reports/sales';
export * from './application/queries/reports/inventory';
export * from './application/queries/reports/purchases';
export * from './application/queries/reports/courier';
export * from './application/queries/reports/payments';
export * from './application/queries/reports/returns';
export * from './application/queries/reports/financials';
export * from './application/queries/reports/dispatch';
export * from './application/report-engine';
