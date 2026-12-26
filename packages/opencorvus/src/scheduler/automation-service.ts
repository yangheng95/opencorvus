export { AutomationRunOutcomes } from "./automation.sql"
export { createAutomationChangeReader } from "./automation/change-reader"
export {
  AutomationDefinitionChanged,
  AutomationExecutionChanged,
  type AutomationTarget,
  type AutomationView,
  type AutomationDefinitionReceipt,
  type PendingDelayedWakeView,
  type CreateAutomationInput,
  type UpdateAutomationInput,
  type AutomationRunView,
  type AutomationFireRunReceipt,
  type AutomationFireHistoryView,
  type GlobalConversationCreator,
  AutomationRunningConflictError,
  AutomationManualRunPendingError,
  AutomationManualRunReceiptUnavailableError,
  AutomationRevisionConflictError,
  AutomationCreationConflictError,
  AutomationCreationUnavailableError,
  AutomationUpdateConflictError,
  AutomationUpdateUnavailableError,
  AutomationDeletionConflictError,
} from "./automation/contracts"

/**
 * AutomationService polls due automations and executes them with lease-based claims.
 *
 * Guarantees:
 * - public recurring definitions are global and processed by one global poller
 * - private delayed wakes retain exact project ownership
 * - job state is committed after successful wake (no one-shot loss on failure)
 * - failed jobs are retried with bounded exponential backoff
 */
export * as AutomationService from "./automation/runtime"
