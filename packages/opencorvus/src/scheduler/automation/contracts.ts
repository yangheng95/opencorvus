import { BusEvent } from "@/bus/bus-event"
import z from "zod"
import { Database } from "@/storage/db"
import { GlobalBus } from "@/bus/global"
import { type AutomationFireProjection, type AutomationRow } from "../automation-projection"
import { Session } from "@/session"
import { type ConversationExperience } from "@/chat/identity"
import type { ProductPillar } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { AutomationRunOutcomes } from "../automation.sql"
import { GlobalCreationAllocation } from "@/project/global-creation-allocation"
import { NamedError } from "@opencorvus-ai/util/error"

export const AutomationDefinitionChanged = BusEvent.define(
  "automation.definition.changed",
  z.object({
    automationID: z.string().min(1),
    change: z.enum(["created", "updated", "deleted"]),
  }),
)
export const AutomationExecutionChanged = BusEvent.define(
  "automation.execution.changed",
  z.object({
    automationID: z.string().min(1),
  }),
)

export function publishAutomationDefinitionChange(properties: z.output<typeof AutomationDefinitionChanged.properties>) {
  Database.effect(async () => {
    await GlobalBus.emit("event", {
      directory: "global",
      payload: { type: AutomationDefinitionChanged.type, properties },
    })
  })
}

export function publishAutomationExecutionChange(automationID: string): void {
  Database.effect(async () => {
    await GlobalBus.emit("event", {
      directory: "global",
      payload: { type: AutomationExecutionChanged.type, properties: { automationID } },
    })
  })
}

export type AutomationTarget =
  | { scope: "session"; sessionId: string }
  | { scope: "project"; projectIds: string[] }
  | { scope: "global" }

export type AutomationView = {
  id: string
  revisionId: string
  name: string
  target: AutomationTarget
  targetSession: { id: string; title: string; directory: string } | null
  recurrence: string
  executionMode: "local" | "worktree"
  model: { providerID: string; modelID: string } | null
  reasoningEffort: string | null
  prompt: string
  status: "active" | "paused"
  lastRun: number | null
  pendingState: AutomationRow["pending_state"]
  nextRun: number | null
  failureCount: number
  lastError: string | null
}

export type AutomationDefinitionReceipt = {
  id: string
  revisionId: string
  revision: number
  name: string
  target: AutomationTarget
  recurrence: string
  executionMode: "local" | "worktree"
  model: { providerID: string; modelID: string } | null
  reasoningEffort: string | null
  prompt: string
  status: "active" | "paused"
  firstEligibleAt: number | null
}

export type PendingDelayedWakeView = {
  id: string
  projectID: string
  target: { scope: "session"; sessionID: string }
  nextRun: number
  leaseUntil: number
  state: "scheduled" | "leased"
  claim: {
    leaseID: string
    ownerOccurrenceID: string
    activatedAt: number
  } | null
}

export type CreateAutomationInput = {
  name: string
  target: AutomationTarget
  recurrence: string
  executionMode?: "local" | "worktree"
  model?: { providerID: string; modelID: string }
  reasoningEffort?: string
  prompt: string
}

export type UpdateAutomationInput = {
  id: string
  expectedRevisionId: string
  name?: string
  target?: AutomationTarget
  recurrence?: string
  executionMode?: "local" | "worktree"
  model?: { providerID: string; modelID: string } | null
  reasoningEffort?: string | null
  prompt?: string
  status?: "active" | "paused"
}

export type AutomationRunView = {
  id: string
  automationId: string
  fireId: string
  origin: "scheduled" | "manual_api" | "manual_tool"
  targetScope: AutomationTarget["scope"]
  targetProjectId: string | null
  session: {
    id: string
    title: string
    directory: string
    kind: Session.Info["kind"]
    experience: ConversationExperience | null
    productPillar: ProductPillar | null
  } | null
  outcome: (typeof AutomationRunOutcomes)[number]
  disposition: "mission_closed" | "target_deleted" | "target_archived" | "superseded" | "owner_unresolved" | null
  closureEventID: string | null
  fireStartedAt: number
  startedAt: number
  completedAt: number | null
  error: string | null
}

type AutomationFireRunReceipt = {
  id: string
  targetScope: AutomationTarget["scope"]
  targetProjectId: string | null
  sessionId: string | null
  outcome: (typeof AutomationRunOutcomes)[number]
  disposition: "mission_closed" | "target_deleted" | "target_archived" | "superseded" | "owner_unresolved" | null
  closureEventID: string | null
  startedAt: number
  completedAt: number | null
  error: string | null
}

export type AutomationFireHistoryView = {
  fireId: string
  automationId: string
  automationRevisionId: string
  origin: "scheduled" | "manual_api" | "manual_tool"
  scheduledDueAt: number
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  state: AutomationFireProjection["state"]
  attemptCount: number
  retryAt: number | null
  error: string | null
  runs: AutomationFireRunReceipt[]
}

export type GlobalConversationCreator = (input: {
  experience: ConversationExperience
  model?: string
  title?: string
  sessionID: string
  creationAllocation: Parameters<typeof GlobalCreationAllocation.materializeProject>[0]
}) => Promise<{ session: Session.Info }>

export const AutomationRunningConflictError = NamedError.create(
  "AutomationRunningConflictError",
  z.object({
    message: z.string(),
    automationID: z.string(),
    fireID: z.string().optional(),
    state: z.enum(["running", "retry_wait", "scheduled"]).optional(),
    retryAt: z.number().int().nullable().optional(),
  }),
)

const AutomationManualRunReceiptErrorData = z.object({
  message: z.string(),
  automationID: z.string(),
  fireID: z.string(),
  state: z.string(),
})

export const AutomationManualRunPendingError = NamedError.create(
  "AutomationManualRunPendingError",
  AutomationManualRunReceiptErrorData,
)
export const AutomationManualRunReceiptUnavailableError = NamedError.create(
  "AutomationManualRunReceiptUnavailableError",
  AutomationManualRunReceiptErrorData,
)

export const AutomationRevisionConflictError = NamedError.create(
  "AutomationRevisionConflictError",
  z.object({
    message: z.string(),
    automationID: z.string(),
    expectedRevisionId: z.string(),
    currentRevisionId: z.string(),
  }),
)

export function assertAutomationRevision(id: string, expectedRevisionId: string, currentRevisionId: string) {
  if (currentRevisionId === expectedRevisionId) return
  throw new AutomationRevisionConflictError({
    message: `Automation ${id} changed from observed revision ${expectedRevisionId} to ${currentRevisionId}. Reload the current definition before applying your change.`,
    automationID: id,
    expectedRevisionId,
    currentRevisionId,
  })
}

const AutomationMutationRequestErrorData = z.object({ message: z.string(), automationID: z.string() })

export const AutomationCreationConflictError = NamedError.create(
  "AutomationCreationConflictError",
  AutomationMutationRequestErrorData,
)
export const AutomationCreationUnavailableError = NamedError.create(
  "AutomationCreationUnavailableError",
  AutomationMutationRequestErrorData,
)
export const AutomationUpdateConflictError = NamedError.create(
  "AutomationUpdateConflictError",
  AutomationMutationRequestErrorData,
)
export const AutomationUpdateUnavailableError = NamedError.create(
  "AutomationUpdateUnavailableError",
  AutomationMutationRequestErrorData,
)
export const AutomationDeletionConflictError = NamedError.create(
  "AutomationDeletionConflictError",
  AutomationMutationRequestErrorData,
)
