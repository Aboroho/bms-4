import type { ApprovalHandler } from '../domain/handler';
import { ApprovalDomainError } from '../domain/errors';
import { productContentHandler } from './handlers/product-content';
import { productMediaHandler } from './handlers/product-media';
import { productClassificationHandler } from './handlers/product-classification';
import { productActivateHandler, productDeactivateHandler } from './handlers/product-status';
import { productStockPolicyHandler } from './handlers/product-stock-policy';
import { productVariantMediaHandler } from './handlers/product-variant-media';

/**
 * Source-controlled handler registry. Executable approval handlers are code
 * in this repository — never database rows — so registering an action is a
 * reviewed code change. Feature modules register their handlers here; the
 * approval engine itself stays feature-agnostic.
 */
const HANDLERS = new Map<string, ApprovalHandler>();

export function registerApprovalHandler(handler: ApprovalHandler): void {
  HANDLERS.set(handler.actionType, handler);
}

export function getApprovalHandler(actionType: string): ApprovalHandler | null {
  return HANDLERS.get(actionType) ?? null;
}

export function listApprovalHandlers(): ApprovalHandler[] {
  return [...HANDLERS.values()];
}

export function requireApprovalHandler(actionType: string): ApprovalHandler {
  const handler = getApprovalHandler(actionType);
  if (!handler) {
    throw new ApprovalDomainError(
      `No approval handler is registered for "${actionType}". Registered actions: ${[...HANDLERS.keys()].join(', ') || 'none'}.`,
      'APPROVAL_HANDLER_NOT_REGISTERED',
    );
  }
  return handler;
}

// Built-in registrations. Future features add their handlers here (or call
// registerApprovalHandler from their own infrastructure module).
registerApprovalHandler(productContentHandler);
registerApprovalHandler(productMediaHandler);
registerApprovalHandler(productClassificationHandler);
registerApprovalHandler(productActivateHandler);
registerApprovalHandler(productDeactivateHandler);
registerApprovalHandler(productStockPolicyHandler);
registerApprovalHandler(productVariantMediaHandler);
