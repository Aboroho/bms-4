/**
 * Approval domain errors. Messages are always safe to surface to an approver
 * or the agent: they never embed credentials, tokens, or provider payloads.
 * `code` is the stable machine-readable code MCP clients branch on.
 */
export class ApprovalDomainError extends Error {
  readonly code: string;
  constructor(message: string, code = 'APPROVAL_ERROR') {
    super(message);
    this.name = 'ApprovalDomainError';
    this.code = code;
  }
}

/** The proposal no longer matches the target resource (changed since proposal). */
export class ApprovalConflictError extends ApprovalDomainError {
  constructor(message = 'The target has changed since this proposal was made. A fresh proposal is required.') {
    super(message, 'RESOURCE_VERSION_CONFLICT');
    this.name = 'ApprovalConflictError';
  }
}

/** The request passed its expiry and can no longer be decided or executed. */
export class ApprovalExpiredError extends ApprovalDomainError {
  constructor(message = 'This approval request has expired. Create a fresh proposal.') {
    super(message, 'APPROVAL_EXPIRED');
    this.name = 'ApprovalExpiredError';
  }
}

/** The item was already applied (or is being applied) — one-time execution. */
export class ApprovalAlreadyUsedError extends ApprovalDomainError {
  constructor(message = 'This approved change has already been executed.') {
    super(message, 'APPROVAL_ALREADY_USED');
    this.name = 'ApprovalAlreadyUsedError';
  }
}
