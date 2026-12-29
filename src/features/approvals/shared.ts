/**
 * Client-safe surface of the approvals feature (types only — no server code).
 */
export type {
  ApprovalEventView,
  ApprovalItemView,
  ApprovalRequestView,
} from './application/queries';
export type { ApplyItemOutcome, ApplyRequestOutcome } from './application/apply';
