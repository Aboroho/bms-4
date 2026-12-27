// Feature server barrel — server-only entry point (commands, queries,
// workflows, infrastructure, actions).
import 'server-only';

export * from './application/commands/meta-accounts';
export * from './application/commands/meta-identities';
export * from './application/queries/meta-settings';
export * from './application/queries/communication-history';
export * from './application/queries/conversations';
export * from './application/commands/send-message';
export * from './application/commands/attachments';
export * from './application/commands/messenger-profile';
export * from './application/commands/conversation-read';
export * from './application/commands/sync-conversation';
export * from './application/commands/whatsapp-account';
export {
  createMessagingAdapters,
  createMessengerAdapter,
  createInstagramAdapter,
  createWhatsAppAdapter,
  MessagingSendError,
  type MessagingAdapter,
  type MessagingAdapterSet,
  type SendResult,
} from './infrastructure/messaging/adapters';
export { evaluateSendPolicy, describeWindowRemaining, MESSAGING_WINDOW_HOURS, type SendPolicyDecision } from './domain/messaging-policy';
export * from './application/workflows/process-meta-webhook';
export * from './infrastructure/meta-config';
export * from './infrastructure/meta-graph';
export * from './infrastructure/meta-webhook-auth';
export * from './infrastructure/meta-oauth-state';
export * from './infrastructure/credential-store';
export * from './infrastructure/inbox-resolver';
export * from './server/actions';
