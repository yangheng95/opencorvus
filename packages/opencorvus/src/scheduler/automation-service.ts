import { randomUUID } from "node:crypto"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Database, NotFoundError, and, desc, eq, inArray, isNull, ne, or, sql } from "@/storage/db"
import {
  AutomationDefinitionTombstoneTable,
  AutomationFireAttemptReceiptTable,
  AutomationFireAttemptTable,
  AutomationFireTable,
  AutomationProjectTargetTable,
  AutomationRunReceiptTable,
  AutomationRunOutcomes,
  AutomationRunTable,
  AutomationTable,
} from "./automation.sql"
import {
  automationFrontierEntriesForDefinitionsInTransaction,
  currentAutomationDefinitionsInTransaction,
  currentDueAutomationFrontiersInTransaction,
  currentSessionDelayDefinitionsForSessionsInTransaction,
  latestAutomationDefinitionInTransaction,
  projectAutomationFireInTransaction,
  projectAutomationFrontierInTransaction,
  projectAutomationInTransaction,
  projectAutomationRunInTransaction,
  type AutomationFireProjection,
  type AutomationRunRow,
  type AutomationRow,
} from "./automation-projection"
import {
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  currentControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  renewControlLeaseInTransaction,
} from "@/engine/control-lease"
import { EngineControlActivationLeaseGrantTable } from "@/engine/engine.sql"
import {
  clearAutomationFireFrontierInTransaction,
  currentAutomationFireFrontierInTransaction,
  deferAutomationFireFrontierInTransaction,
  ensureScheduledAutomationFireFrontierInTransaction,
  publishAutomationFireFrontierInTransaction,
  restoreScheduledAutomationFireFrontierInTransaction,
  scheduledAutomationFireID,
} from "./automation-fire-frontier"
import { Recurrence } from "./recurrence"
import { Scheduler } from "./index"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { ExecutionCancellationError, isExecutionCancellationError, isOperatorSessionStop } from "@/session/prompt/cancellation"
import { createSchedulerExecutionInactivityFence } from "./execution-inactivity"
import type { SchedulerExecutionInactivityFence } from "./execution-inactivity"
import { Log } from "@/util/log"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Identifier } from "@/id/id"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Worktree } from "@/worktree"
import { PanelSurface } from "@/panel/capability"
import { Provider } from "@/provider/provider"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { rightSidebarConversationExperience, type ConversationExperience } from "@/chat/identity"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProjectTable } from "@/project/project.sql"
import { runWithInitializedIndependentProject } from "@/project/independent-project-owner"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import z from "zod"
import { missionProductPillar, requireMissionSession } from "@/mission/session"
import {
  admitMissionExecutionWake,
  MissionExecutionWakeClosedError,
  MissionExecutionWakeNotOpenedError,
  type MissionExecutionWakeAdmission,
} from "@/mission/execution-closure"
import type { ProductPillar } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { deterministicAutomationID } from "./automation-identity"
import { createRightSidebarConversationSession } from "@/chat/session"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Config } from "@/config/config"
import {
  assertMissionSchedulerOccurrenceAdmission,
  MissionSchedulerOccurrenceClosedError,
  missionSchedulerOccurrenceDisposition,
  type MissionSchedulerOccurrenceDisposition,
} from "@/protocol/delivery"
import { schedulerMissionReservationInTransaction } from "./mission-reservation"
import {
  assertScheduledToolOccurrenceInTransaction,
  scheduledToolOccurrenceConflict,
  type ScheduledToolOccurrence,
} from "./tool-occurrence"
import { FifoPermitPool, settledWork } from "@/util/queue"
import { globalExecutionCapacity } from "@/runtime/execution-capacity"
import { GlobalCreationAllocation } from "@/project/global-creation-allocation"
import { assertSchedulerProjectOwner, schedulerProjectDisposition } from "./project-owner"

export { AutomationRunOutcomes }

export const AutomationDefinitionChanged = BusEvent.define("automation.definition.changed", z.object({
  automationID: z.string().min(1),
  change: z.enum(["created", "updated", "deleted"]),
}))
export const AutomationExecutionChanged = BusEvent.define("automation.execution.changed", z.object({
  automationID: z.string().min(1),
}))

function publishAutomationDefinitionChange(properties: z.output<typeof AutomationDefinitionChanged.properties>) {
  Database.effect(async () => {
    await GlobalBus.emit("event", {
      directory: "global",
      payload: { type: AutomationDefinitionChanged.type, properties },
    })
  })
}

function publishAutomationExecutionChange(automationID: string): void {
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
  disposition: "mission_closed" | "target_deleted" | "superseded" | "owner_unresolved" | null
  closureEventID: string | null
  startedAt: number
  completedAt: number | null
  error: string | null
}

export type AutomationFireRunReceipt = {
  id: string
  targetScope: AutomationTarget["scope"]
  targetProjectId: string | null
  sessionId: string | null
  outcome: (typeof AutomationRunOutcomes)[number]
  disposition: "mission_closed" | "target_deleted" | "superseded" | "owner_unresolved" | null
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
  sessionID: string
  creationAllocation: Parameters<typeof GlobalCreationAllocation.materializeProject>[0]
}) => Promise<{ session: Session.Info }>

export const AutomationRunningConflictError = NamedError.create(
  "AutomationRunningConflictError",
  z.object({
    message: z.string(),
    automationID: z.string(),
  }),
)

const AutomationManualRunReceiptErrorData = z.object({
  message: z.string(),
  automationID: z.string(),
  fireID: z.string(),
  state: z.string(),
})

export const AutomationManualRunPendingError = NamedError.create(
  "AutomationManualRunPendingError", AutomationManualRunReceiptErrorData,
)
export const AutomationManualRunReceiptUnavailableError = NamedError.create(
  "AutomationManualRunReceiptUnavailableError", AutomationManualRunReceiptErrorData,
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

const AutomationMutationRequestErrorData = z.object({ message: z.string(), automationID: z.string() })

export const AutomationCreationConflictError = NamedError.create(
  "AutomationCreationConflictError", AutomationMutationRequestErrorData,
)
export const AutomationCreationUnavailableError = NamedError.create(
  "AutomationCreationUnavailableError", AutomationMutationRequestErrorData,
)
export const AutomationUpdateConflictError = NamedError.create(
  "AutomationUpdateConflictError", AutomationMutationRequestErrorData,
)
export const AutomationUpdateUnavailableError = NamedError.create(
  "AutomationUpdateUnavailableError", AutomationMutationRequestErrorData,
)
export const AutomationDeletionConflictError = NamedError.create(
  "AutomationDeletionConflictError", AutomationMutationRequestErrorData,
)

/**
 * AutomationService polls due automations and executes them with lease-based claims.
 *
 * Guarantees:
 * - public recurring definitions are global and processed by one global poller
 * - private delayed wakes retain exact project ownership
 * - job state is committed after successful wake (no one-shot loss on failure)
 * - failed jobs are retried with bounded exponential backoff
 */
export namespace AutomationService {
  let wakeSessionForTest: typeof SessionWake.wakeWithReceipt | undefined
  let beforeMissionSessionAdmissionForTest: (() => void | Promise<void>) | undefined
  let beforeRunReservationForTest: (() => void | Promise<void>) | undefined
  let afterRunReservationForTest: ((input: { runIDs: string[] }) => void | Promise<void>) | undefined
  let afterExecutionPermitForTest: (() => void | Promise<void>) | undefined
  let claimClockForTest: (() => number) | undefined
  let globalConversationCreator: GlobalConversationCreator | undefined
  const log = Log.create({ service: "automation-service" })

  const POLL_INTERVAL_MS = 1_000
  const LEASE_MS = 2 * 60 * 1000
  const LEASE_RENEW_MS = 30 * 1000
  const HEARTBEAT_BUSY_RETRY_MS = 30 * 1000
  const MAX_BACKOFF_MS = 5 * 60 * 1000
  const MAX_FIRE_ATTEMPTS = 5
  const executionPermits = new FifoPermitPool(4)
  let executionCapacityForTest: number | undefined

  async function executionCapacity(): Promise<number> {
    return executionCapacityForTest ?? (await globalExecutionCapacity("automation"))
  }

  async function acquireExecutionPermit(signal?: AbortSignal): Promise<() => void> {
    executionPermits.resize(await executionCapacity())
    return executionPermits.acquire(signal)
  }

  type ScheduleToolCausation = {
    occurrence: ScheduledToolOccurrence
    inputDigest: string
  }

  type AutomationDefinitionWriteSource =
    | { kind: "http"; requestID: string }
    | { kind: "tool"; causation: ScheduleToolCausation }

  const state = createInstanceState(
    () => ({
      running: false,
    }),
    async () => undefined,
    "automation-service",
  )
  let globalRunning = false
  let wakeActivePoll: (() => void) | undefined

  function appendAutomationTombstoneInTransaction(
    db: Database.TxOrDb,
    row: typeof AutomationTable.$inferSelect,
    now: number,
    identity?: { id: string; causation?: ScheduleToolCausation },
  ) {
    const causation = identity?.causation
    const id = identity?.id ?? Identifier.ascending("automation")
    db.insert(AutomationDefinitionTombstoneTable)
      .values({
        id,
        definition_id: row.definition_id,
        revision: row.revision + 1,
        tool_part_id: causation?.occurrence.toolPartID,
        tool_input_digest: causation?.inputDigest,
        time_created: now,
      })
      .run()
    clearAutomationFireFrontierInTransaction(db, row.definition_id)
    return id
  }

  export function init() {
    log.info("automation project hooks initialized", { projectID: Instance.project.id })
  }

  export function initGlobal(input: { createGlobalConversation: GlobalConversationCreator }) {
    if (globalConversationCreator && globalConversationCreator !== input.createGlobalConversation) {
      throw new Error("Global Automation conversation creator is already bound to another implementation.")
    }
    globalConversationCreator = input.createGlobalConversation
    Scheduler.register({
      id: "automation-service.poll",
      interval: POLL_INTERVAL_MS,
      runAtStart: true,
      // Long-lived while active automation runs settle; each execution enforces
      // its own progress bound via createSchedulerExecutionInactivityFence.
      runTimeoutMs: null,
      run: poll,
    })
    log.info("global automation service initialized")
  }

  export async function runDueNow() {
    await poll()
  }

  function requireGlobalConversationCreator(): GlobalConversationCreator {
    if (!globalConversationCreator) {
      throw new Error("Global Automation conversation creator is not bound by the process runtime.")
    }
    return globalConversationCreator
  }

  export function list(): AutomationView[] {
    return Database.use((db) => currentAutomationDefinitionsInTransaction(db)
      .filter((row) => row.kind !== "delay")
      .map((row) => view(db, projectAutomationInTransaction(db, row))))
      .sort(
        (left, right) => Number(right.pendingState === "running") - Number(left.pendingState === "running") ||
          (left.nextRun ?? Infinity) - (right.nextRun ?? Infinity) || left.id.localeCompare(right.id),
      )
  }

  /** Read the exact active one-shot wake facts for known runtime owners.
   * This is a physical scheduling projection only: it never claims, fires,
   * consumes, or otherwise changes an Automation. */
  export function pendingDelayedWakeSchedule(input: {
    projectID: string
    sessionIDs: readonly string[]
    now?: number
  }): PendingDelayedWakeView[] {
    const sessionIDs = new Set(input.sessionIDs)
    if (sessionIDs.size === 0) return []
    const now = input.now ?? Date.now()
    return Database.use((db) => {
      const definitions = currentSessionDelayDefinitionsForSessionsInTransaction(db, input.sessionIDs).filter(
        (row) => row.project_id === input.projectID,
      )
      return automationFrontierEntriesForDefinitionsInTransaction(db, definitions)
    })
      .flatMap(({ row, lease }): PendingDelayedWakeView[] => {
        const target =
          row.session_id && sessionIDs.has(row.session_id)
            ? ({ scope: "session", sessionID: row.session_id } as const)
            : undefined
        if (!target || !row.project_id) return []
        const activeLease = lease && lease.expires_at > now ? lease : undefined
        return [
          {
            id: row.id,
            projectID: row.project_id,
            target,
            nextRun: row.next_run!,
            leaseUntil: lease?.expires_at ?? 0,
            state: activeLease ? "leased" : "scheduled",
            claim: activeLease
              ? {
                  leaseID: activeLease.id,
                  ownerOccurrenceID: activeLease.owner_occurrence_id,
                  activatedAt: activeLease.time_activated,
                }
              : null,
          },
        ]
      })
      .sort(
        (left, right) => (left.nextRun ?? Infinity) - (right.nextRun ?? Infinity) || left.id.localeCompare(right.id),
      )
  }

  export function listRuns(id: string): AutomationRunView[] {
    assertPublicAutomation(id)
    return listRunsForAutomation(id)
  }

  export function listFireHistory(id: string): AutomationFireHistoryView[] {
    assertPublicAutomation(id)
    const revisionIDs = Database.use((db) =>
      db
        .select({ id: AutomationTable.id })
        .from(AutomationTable)
        .where(eq(AutomationTable.definition_id, id))
        .all()
        .map((row) => row.id),
    )
    if (revisionIDs.length === 0) return []
    return Database.use((db) =>
      db
        .select()
        .from(AutomationFireTable)
        .where(inArray(AutomationFireTable.automation_revision_id, revisionIDs))
        .orderBy(
          desc(AutomationFireTable.scheduled_due_at),
          desc(AutomationFireTable.time_created),
          desc(AutomationFireTable.id),
        )
        .all()
        .map((fire) => fireHistoryView(projectAutomationFireInTransaction(db, fire))),
    )
  }

  function fireHistoryForID(fireID: string): AutomationFireHistoryView {
    return Database.use((db) => {
      const fire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, fireID)).get()
      if (!fire) throw new NotFoundError({ message: `Automation fire not found: ${fireID}` })
      return fireHistoryView(projectAutomationFireInTransaction(db, fire))
    })
  }

  function fireHistoryView(fire: AutomationFireProjection): AutomationFireHistoryView {
    return {
      fireId: fire.id,
      automationId: fire.automationID,
      automationRevisionId: fire.automationRevisionID,
      origin: fire.origin,
      scheduledDueAt: fire.scheduledDueAt,
      createdAt: fire.createdAt,
      startedAt: fire.startedAt,
      completedAt: fire.completedAt,
      state: fire.state,
      attemptCount: fire.attemptCount,
      retryAt: fire.retryAt,
      error: fire.error,
      runs: fire.runs.map((run) => ({
        id: run.id,
        targetScope: run.target_scope,
        targetProjectId: run.project_id,
        sessionId: run.session_id,
        outcome: run.outcome,
        disposition: run.disposition,
        closureEventID: run.closure_event_id,
        startedAt: run.started_at,
        completedAt: run.completed_at,
        error: run.error,
      })),
    }
  }

  function listRunsForAutomation(id: string, fireID?: string): AutomationRunView[] {
    const rows = Database.use((db) =>
      db
        .select({ run: AutomationRunTable })
        .from(AutomationRunTable)
        .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationRunTable.automation_revision_id))
        .where(
          fireID
            ? and(eq(AutomationTable.definition_id, id), eq(AutomationRunTable.fire_id, fireID))
            : eq(AutomationTable.definition_id, id),
        )
        .orderBy(desc(AutomationRunTable.started_at), desc(AutomationRunTable.id))
        .all(),
    )
    return rows.map((row) => {
      const run = Database.use((db) => projectAutomationRunInTransaction(db, row.run))
      const session = run.session_id
        ? Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, run.session_id!)).get())
        : undefined
      return {
        id: run.id,
        automationId: run.automation_id,
        fireId: run.fire_id,
        targetScope: run.target_scope,
        targetProjectId: run.project_id ?? null,
        session: session
          ? {
              id: session.id,
              title: session.title,
              directory: session.directory,
              kind: session.kind,
              experience:
                rightSidebarConversationExperience({
                  kind: session.kind,
                  metadata: session.metadata,
                }) ?? null,
              productPillar:
                session.kind === "mission" ? missionProductPillar({ metadata: session.metadata ?? undefined }) : null,
            }
          : null,
        outcome: run.outcome,
        disposition: run.disposition,
        closureEventID: run.closure_event_id,
        startedAt: run.started_at,
        completedAt: run.completed_at,
        error: run.error,
      }
    })
  }

  function sessionTargetView(db: Database.TxOrDb, target: AutomationTarget): AutomationView["targetSession"] {
    if (target.scope !== "session") return null
    try {
      const { id, title, directory } = Session.readLiveInTransaction(db, { sessionID: target.sessionId })
      return { id, title, directory }
    } catch (error) {
      if (error instanceof NotFoundError) return null
      throw error
    }
  }

  function view(db: Database.TxOrDb, row: AutomationRow): AutomationView {
    if (row.kind === "delay" || !row.recurrence) {
      throw new Error(`Automation ${row.id} is not a public recurring automation`)
    }
    const target = targetForRevision(db, { revisionID: row.revision_id, scope: row.scope, sessionID: row.session_id })
    return {
      id: row.id,
      revisionId: row.revision_id,
      name: row.name,
      target,
      targetSession: sessionTargetView(db, target),
      recurrence: row.recurrence,
      executionMode: row.execution_mode,
      model:
        row.model_provider_id && row.model_id ? { providerID: row.model_provider_id, modelID: row.model_id } : null,
      reasoningEffort: row.reasoning_effort ?? null,
      prompt: row.prompt,
      status: row.status,
      lastRun: row.last_run,
      pendingState: row.pending_state,
      // The scheduler retains the current due instant until settlement for recovery.
      nextRun: row.pending_state === "running" ? null : row.next_run,
      failureCount: row.failure_count,
      lastError: row.last_error ?? null,
    }
  }

  function targetForRevision(
    db: Database.TxOrDb,
    input: {
      revisionID: string
      scope: typeof AutomationTable.$inferSelect.scope
      sessionID: string | null
    },
  ): AutomationTarget {
    if (input.scope === "session" && input.sessionID) return { scope: "session", sessionId: input.sessionID }
    if (input.scope === "global") return { scope: "global" }
    if (input.scope === "project") {
      const projectIds = db
        .select({ projectID: AutomationProjectTargetTable.project_id })
        .from(AutomationProjectTargetTable)
        .where(eq(AutomationProjectTargetTable.automation_revision_id, input.revisionID))
        .orderBy(AutomationProjectTargetTable.position, AutomationProjectTargetTable.project_id)
        .all()
        .map((target) => target.projectID)
      return { scope: "project", projectIds }
    }
    throw new Error(`Automation revision ${input.revisionID} has invalid public target`)
  }

  export function definitionReceiptInTransaction(
    db: Database.TxOrDb,
    row: typeof AutomationTable.$inferSelect,
  ): AutomationDefinitionReceipt {
    if (row.kind !== "recurring" || !row.recurrence) {
      throw new Error(`Automation revision ${row.id} is not a public recurring definition`)
    }
    const target = targetForRevision(db, { revisionID: row.id, scope: row.scope, sessionID: row.session_id })
    return {
      id: row.definition_id,
      revisionId: row.id,
      revision: row.revision,
      name: row.name,
      target,
      recurrence: row.recurrence,
      executionMode: row.execution_mode,
      model:
        row.model_provider_id && row.model_id ? { providerID: row.model_provider_id, modelID: row.model_id } : null,
      reasoningEffort: row.reasoning_effort ?? null,
      prompt: row.prompt,
      status: row.status,
      firstEligibleAt: Recurrence.nextRun(row.recurrence, row.time_created),
    }
  }

  export async function create(
    input: CreateAutomationInput,
    requestID: string = randomUUID(),
  ): Promise<{ id: string; revisionId: string; name: string; nextRun: number | null }> {
    const receipt = await createAutomation(input, { kind: "http", requestID })
    return { id: receipt.id, revisionId: receipt.revisionId, name: receipt.name, nextRun: receipt.firstEligibleAt }
  }

  export async function createFromTool(
    input: CreateAutomationInput,
    causation: ScheduleToolCausation,
  ): Promise<AutomationDefinitionReceipt> {
    return createAutomation(input, { kind: "tool", causation })
  }

  function definitionTargetKey(target: AutomationTarget): string {
    switch (target.scope) {
      case "global": return target.scope
      case "session": return JSON.stringify([target.scope, target.sessionId])
      case "project": return JSON.stringify([target.scope, ...target.projectIds])
    }
  }

  function matchesDefinitionInput(
    db: Database.TxOrDb,
    row: typeof AutomationTable.$inferSelect,
    input: CreateAutomationInput & { status: "active" | "paused" },
  ): boolean {
    const target = targetForRevision(db, { revisionID: row.id, scope: row.scope, sessionID: row.session_id })
    return row.name === input.name && row.prompt === input.prompt && row.status === input.status &&
      row.recurrence === Recurrence.normalize(input.recurrence) && row.execution_mode === (input.executionMode ?? "local") &&
      row.model_provider_id === (input.model?.providerID ?? null) && row.model_id === (input.model?.modelID ?? null) &&
      row.reasoning_effort === (input.reasoningEffort ?? null) && definitionTargetKey(target) === definitionTargetKey(input.target)
  }

  function readToolDefinitionWrite(
    db: Database.TxOrDb,
    definitionID: string,
    causation: ScheduleToolCausation,
    operation: "create" | "update",
  ) {
    const accepted = db.select().from(AutomationTable)
      .where(eq(AutomationTable.tool_part_id, causation.occurrence.toolPartID)).get()
    assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, accepted ? "read" : "register")
    if (accepted && (accepted.definition_id !== definitionID || accepted.tool_input_digest !== causation.inputDigest)) {
      throw scheduledToolOccurrenceConflict(causation.occurrence, `changed its Automation ${operation} input`)
    }
    return accepted
  }

  async function createAutomation(
    input: CreateAutomationInput,
    source: AutomationDefinitionWriteSource,
  ): Promise<AutomationDefinitionReceipt> {
    const causation = source.kind === "tool" ? source.causation : undefined
    const id = Identifier.deterministic("automation", source.kind === "tool"
      ? `automation-definition-v1\0${source.causation.occurrence.toolPartID}`
      : JSON.stringify(["automation-http-creation-v1", source.requestID]))
    const executionMode = input.executionMode ?? "local"
    const readAccepted = (db: Database.TxOrDb): AutomationDefinitionReceipt | undefined => {
      if (causation) {
        const existing = readToolDefinitionWrite(db, id, causation, "create")
        return existing ? definitionReceiptInTransaction(db, existing) : undefined
      }
      const original = db.select().from(AutomationTable).where(eq(AutomationTable.id, id)).get()
      if (!original) return undefined
      if (
        original.kind !== "recurring" || original.definition_id !== id || original.revision !== 1 ||
        original.tool_part_id !== null || !matchesDefinitionInput(db, original, { ...input, status: "active" })
      ) {
        throw new AutomationCreationConflictError({
          message: "This scheduled task creation request is bound to a different definition.",
          automationID: id,
        })
      }
      if (!latestAutomationDefinitionInTransaction(db, id)) {
        throw new AutomationCreationUnavailableError({
          message: "The scheduled task accepted for this creation request was deleted.",
          automationID: id,
        })
      }
      return definitionReceiptInTransaction(db, original)
    }

    const accepted = Database.immediateTransaction(readAccepted)
    if (accepted) return accepted
    await assertPublicInput(input)
    const now = Date.now()
    const recurrence = Recurrence.normalize(input.recurrence)
    return Database.immediateTransaction((tx) => {
      const accepted = readAccepted(tx)
      if (accepted) return accepted
      tx.insert(AutomationTable)
        .values({
          id,
          definition_id: id,
          revision: 1,
          project_id: null,
          session_id: input.target.scope === "session" ? input.target.sessionId : null,
          name: input.name,
          kind: "recurring",
          scope: input.target.scope,
          recurrence,
          execution_mode: executionMode,
          model_provider_id: input.model?.providerID,
          model_id: input.model?.modelID,
          reasoning_effort: input.reasoningEffort,
          prompt: input.prompt,
          status: "active",
          tool_part_id: causation?.occurrence.toolPartID,
          tool_input_digest: causation?.inputDigest,
          time_created: now,
        })
        .run()
      if (input.target.scope === "project") {
        tx.insert(AutomationProjectTargetTable)
          .values(
            input.target.projectIds.map((projectID, position) => ({
              automation_revision_id: id,
              project_id: projectID,
              position,
            })),
          )
          .run()
      }
      const inserted = tx.select().from(AutomationTable).where(eq(AutomationTable.id, id)).get()!
      ensureScheduledAutomationFireFrontierInTransaction(tx, inserted, Recurrence.nextRun(recurrence, now), now)
      publishAutomationDefinitionChange({ automationID: id, change: "created" })
      return definitionReceiptInTransaction(tx, inserted)
    })
  }

  export async function update(input: UpdateAutomationInput, requestID: string = randomUUID()): Promise<AutomationView> {
    const row = await updateAutomation(input, { kind: "http", requestID })
    return Database.use((db) => view(db, projectAutomationInTransaction(db, row)))
  }

  export async function updateFromTool(
    input: UpdateAutomationInput,
    causation: ScheduleToolCausation,
  ): Promise<AutomationDefinitionReceipt> {
    const row = await updateAutomation(input, { kind: "tool", causation })
    return Database.use((db) => definitionReceiptInTransaction(db, row))
  }

  function definitionInputForUpdate(
    db: Database.TxOrDb,
    observed: typeof AutomationTable.$inferSelect,
    input: UpdateAutomationInput,
  ) {
    const observedModel = observed.model_provider_id && observed.model_id
      ? { providerID: observed.model_provider_id, modelID: observed.model_id }
      : undefined
    return {
      name: input.name ?? observed.name,
      target: input.target ?? targetForRevision(db, {
        revisionID: observed.id, scope: observed.scope, sessionID: observed.session_id,
      }),
      recurrence: input.recurrence ?? observed.recurrence ?? "",
      executionMode: input.executionMode ?? observed.execution_mode,
      model: input.model === undefined ? observedModel : input.model ?? undefined,
      reasoningEffort: (input.reasoningEffort === undefined ? observed.reasoning_effort : input.reasoningEffort) ?? undefined,
      prompt: input.prompt ?? observed.prompt,
      status: input.status ?? observed.status,
    }
  }

  async function updateAutomation(
    input: UpdateAutomationInput,
    source: AutomationDefinitionWriteSource,
  ): Promise<typeof AutomationTable.$inferSelect> {
    const causation = source.kind === "tool" ? source.causation : undefined
    const revisionID = Identifier.deterministic("automation", source.kind === "tool"
      ? `automation-revision-v1\0${source.causation.occurrence.toolPartID}`
      : JSON.stringify(["automation-http-update-v1", input.id, source.requestID]))
    const readAccepted = (db: Database.TxOrDb) => {
      if (causation) return readToolDefinitionWrite(db, input.id, causation, "update")
      const accepted = db.select().from(AutomationTable).where(eq(AutomationTable.id, revisionID)).get()
      if (!accepted) return undefined
      const observed = db.select().from(AutomationTable).where(eq(AutomationTable.id, input.expectedRevisionId)).get()
      if (
        accepted.kind !== "recurring" || accepted.definition_id !== input.id || accepted.tool_part_id !== null ||
        !observed || observed.kind !== "recurring" || observed.definition_id !== input.id ||
        accepted.revision !== observed.revision + 1 ||
        !matchesDefinitionInput(db, accepted, definitionInputForUpdate(db, observed, input))
      ) {
        throw new AutomationUpdateConflictError({
          message: "This scheduled task update request is bound to a different revision or definition.",
          automationID: input.id,
        })
      }
      if (!latestAutomationDefinitionInTransaction(db, input.id)) {
        throw new AutomationUpdateUnavailableError({
          message: "The scheduled task accepted for this update request was deleted.",
          automationID: input.id,
        })
      }
      return accepted
    }
    const observed = Database.immediateTransaction((db) => {
      const accepted = readAccepted(db)
      if (accepted) return { kind: "accepted", row: accepted } as const
      const row = assertMutationDefinitionInTransaction(db, input.id, input.expectedRevisionId)
      return { kind: "pending", next: definitionInputForUpdate(db, row, input) } as const
    })
    if (observed.kind === "accepted") return observed.row
    const { next } = observed
    await assertPublicInput(next)
    const recurrence = Recurrence.normalize(next.recurrence)
    const committedAt = Date.now()
    return Database.immediateTransaction((tx) => {
      const accepted = readAccepted(tx)
      if (accepted) return accepted
      const latest = assertMutationDefinitionInTransaction(tx, input.id, input.expectedRevisionId)
      tx.insert(AutomationTable)
        .values({
          ...latest,
          id: revisionID,
          definition_id: input.id,
          revision: latest.revision + 1,
          name: next.name,
          kind: "recurring",
          scope: next.target.scope,
          recurrence,
          execution_mode: next.executionMode,
          model_provider_id: next.model?.providerID,
          model_id: next.model?.modelID,
          reasoning_effort: next.reasoningEffort,
          prompt: next.prompt,
          session_id: next.target.scope === "session" ? next.target.sessionId : null,
          status: next.status,
          tool_part_id: causation?.occurrence.toolPartID ?? null,
          tool_input_digest: causation?.inputDigest ?? null,
          time_created: committedAt,
        })
        .run()
      if (next.target.scope === "project") {
        tx.insert(AutomationProjectTargetTable)
          .values(
            next.target.projectIds.map((projectID, position) => ({
              automation_revision_id: revisionID,
              project_id: projectID,
              position,
            })),
          )
          .run()
      }
      const inserted = tx.select().from(AutomationTable).where(eq(AutomationTable.id, revisionID)).get()!
      if (inserted.status === "active") {
        ensureScheduledAutomationFireFrontierInTransaction(
          tx,
          inserted,
          Recurrence.nextRun(inserted.recurrence!, committedAt),
          committedAt,
        )
      } else {
        clearAutomationFireFrontierInTransaction(tx, inserted.definition_id)
      }
      publishAutomationDefinitionChange({ automationID: inserted.definition_id, change: "updated" })
      return inserted
    })
  }

  function manualApiFireID(id: string, requestID: string = randomUUID()): string {
    return Identifier.deterministic("automation", `automation-manual-api-fire-v1\0${id}\0${requestID}`)
  }

  /** Read only the exact already-accepted public Fire, even after a later
   * definition revision. The original frontier owns any remaining recovery. */
  function manualApiRunReceipt(id: string, fireID: string): AutomationRunView[] | undefined {
    const fire = Database.transaction((db) => {
      const current = latestAutomationDefinitionInTransaction(db, id)
      if (!current || current.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
      const stored = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, fireID)).get()
      if (!stored) return undefined
      const owner = db.select({ id: AutomationTable.definition_id })
        .from(AutomationTable).where(eq(AutomationTable.id, stored.automation_revision_id)).get()
      if (owner?.id !== id || stored.origin !== "manual_api") {
        throw new Error(`Automation ${id} has conflicting ownership for manual Fire ${fireID}`)
      }
      return projectAutomationFireInTransaction(db, stored)
    })
    if (!fire) return undefined
    const runs = listRunsForAutomation(id, fireID)
    const identity = { automationID: id, fireID, state: fire.state }
    if (fire.state === "scheduled" || fire.state === "running" || (fire.state === "retry_wait" && !runs.length)) {
      throw new AutomationManualRunPendingError({
        ...identity,
        message: `Automation ${id} accepted Fire ${fireID} and its target results are still pending.`,
      })
    }
    if (!runs.length) {
      throw new AutomationManualRunReceiptUnavailableError({
        ...identity,
        message: fire.error ?? `Automation ${id} Fire ${fireID} settled without target run records.`,
      })
    }
    return runs
  }

  export async function runNow(id: string, requestID?: string): Promise<AutomationRunView[]> {
    const fireID = manualApiFireID(id, requestID)
    const replay = manualApiRunReceipt(id, fireID)
    if (replay) return replay
    const release = await acquireExecutionPermit()
    let handedOff = false
    try {
      return await runNowWithExecutor(id, (job, owner, now) => {
        const execution = executeWithRuntimeSettlement(job, owner, now, execute, undefined, release)
        handedOff = true
        return execution
      }, fireID)
    } finally {
      if (!handedOff) release()
    }
  }

  export async function runNowFromTool(
    id: string,
    causation: ScheduleToolCausation,
  ): Promise<AutomationFireHistoryView> {
    const release = await acquireExecutionPermit()
    let handedOff = false
    try {
      const result = await runNowFromToolWithPermit(id, causation, release, () => {
        handedOff = true
      })
      return result
    } finally {
      if (!handedOff) release()
    }
  }

  async function runNowFromToolWithPermit(
    id: string,
    causation: ScheduleToolCausation,
    capacityRelease: () => void,
    handOffCapacity: () => void,
  ): Promise<AutomationFireHistoryView> {
    const now = claimClockForTest?.() ?? Date.now()
    const fireID = Identifier.deterministic(
      "automation",
      `automation-manual-fire-v1\0${causation.occurrence.toolPartID}`,
    )
    const owner = `manual-tool:${process.pid}:${causation.occurrence.toolPartID}`
    const retry = Symbol("manual-automation-session-owner-observation-changed")
    const reserved = (() => {
      while (true) {
        const observedDefinition = Database.use((db) => {
          const existing = db
            .select({ revisionID: AutomationFireTable.automation_revision_id })
            .from(AutomationFireTable)
            .where(eq(AutomationFireTable.tool_part_id, causation.occurrence.toolPartID))
            .get()
          return existing
            ? db.select().from(AutomationTable).where(eq(AutomationTable.id, existing.revisionID)).get()
            : latestAutomationDefinitionInTransaction(db, id)
        })
        const observedOwner =
          observedDefinition?.kind === "recurring" &&
          observedDefinition.scope === "session" &&
          observedDefinition.session_id
            ? SessionPromptOwner.observeCurrent(observedDefinition.session_id)
            : undefined
        const result = Database.immediateTransaction((db) => {
          const existing = db
            .select()
            .from(AutomationFireTable)
            .where(eq(AutomationFireTable.tool_part_id, causation.occurrence.toolPartID))
            .get()
          assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, existing ? "read" : "register")
          if (existing) {
            const definition = db
              .select()
              .from(AutomationTable)
              .where(eq(AutomationTable.id, existing.automation_revision_id))
              .get()
            if (definition?.id !== observedDefinition?.id) return retry
            if (
              !definition ||
              definition.definition_id !== id ||
              existing.id !== fireID ||
              existing.input_digest !== causation.inputDigest ||
              existing.origin !== "manual_tool"
            ) {
              throw scheduledToolOccurrenceConflict(causation.occurrence, "changed its manual run input")
            }
            const projectedFire = projectAutomationFireInTransaction(db, existing)
            const terminal = ["succeeded", "failed", "partial", "disposition"].includes(projectedFire.state)
            if (terminal) return { fire: existing, terminal: true as const }
            const activeExecutionResult = activeAutomationSessionExecutionInTransaction(db, definition, observedOwner)
            if (!activeExecutionResult.stable) return retry
            const activeExecution = activeExecutionResult.active
            if (activeExecution) {
              throw new AutomationRunningConflictError({
                message: `Automation ${id} cannot run while session ${definition.session_id} is busy`,
                automationID: id,
              })
            }
            const acquired = acquireControlLeaseInTransaction(db, {
              target: "automation",
              targetID: id,
              ownerOccurrenceID: owner,
              now,
              leaseMilliseconds: LEASE_MS,
            })
            if (!acquired.acquired) return { fire: existing, terminal: false as const, acquired: false as const }
            publishAutomationFireFrontierInTransaction(db, {
              definition,
              fire: existing,
              availableAt: acquired.lease.expires_at,
            })
            reserveAutomationFireAttemptInTransaction(db, { fireID: existing.id, owner, now })
            return { fire: existing, terminal: false as const, acquired: true as const, definition }
          }
          const definition = latestAutomationDefinitionInTransaction(db, id)
          if (definition?.id !== observedDefinition?.id) return retry
          if (!definition || definition.kind === "delay") {
            throw new NotFoundError({ message: `Automation not found: ${id}` })
          }
          const activeExecutionResult = activeAutomationSessionExecutionInTransaction(db, definition, observedOwner)
          if (!activeExecutionResult.stable) return retry
          const activeExecution = activeExecutionResult.active
          if (activeExecution) {
            throw new AutomationRunningConflictError({
              message: `Automation ${id} cannot run while session ${definition.session_id} is busy`,
              automationID: id,
            })
          }
          const pendingFireID = projectAutomationFrontierInTransaction(db, definition).pending_fire_id
          if (pendingFireID) {
            throw new AutomationRunningConflictError({
              message: `Automation ${id} already has unsettled fire ${pendingFireID}`,
              automationID: id,
            })
          }
          const acquired = acquireControlLeaseInTransaction(db, {
            target: "automation",
            targetID: id,
            ownerOccurrenceID: owner,
            now,
            leaseMilliseconds: LEASE_MS,
          })
          if (!acquired.acquired) {
            throw new AutomationRunningConflictError({
              message: `Automation ${id} manual Tool occurrence is owned by another runtime`,
              automationID: id,
            })
          }
          db.insert(AutomationFireTable)
            .values({
              id: fireID,
              automation_revision_id: definition.id,
              scheduled_due_at: now,
              origin: "manual_tool",
              tool_part_id: causation.occurrence.toolPartID,
              input_digest: causation.inputDigest,
              time_created: now,
            })
            .run()
          const fire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, fireID)).get()!
          publishAutomationFireFrontierInTransaction(db, {
            definition,
            fire,
            availableAt: acquired.lease.expires_at,
          })
          reserveAutomationFireAttemptInTransaction(db, { fireID, owner, now })
          return {
            fire,
            terminal: false as const,
            acquired: true as const,
            definition,
          }
        })
        if (result === retry) continue
        return result
      }
    })()
    if (reserved.terminal) return fireHistoryForID(fireID)
    if (!reserved.acquired || !reserved.definition) {
      throw new AutomationRunningConflictError({
        message: `Automation ${id} manual Tool occurrence is owned by another runtime`,
        automationID: id,
      })
    }
    const projected = Database.use((db) => projectAutomationInTransaction(db, reserved.definition!))
    const job: AutomationRow = {
      ...projected,
      pending_fire_id: reserved.fire.id,
      scheduled_due_at: reserved.fire.scheduled_due_at,
      lease_owner: owner,
      lease_until: now + LEASE_MS,
    }
    try {
      const execution = executeWithRuntimeSettlement(job, owner, now, execute, undefined, capacityRelease)
      handOffCapacity()
      await execution
    } catch (error) {
      const fire = fireHistoryForID(fireID)
      if (["succeeded", "failed", "partial", "disposition"].includes(fire.state)) return fire
      throw error
    }
    return fireHistoryForID(fireID)
  }

  async function runNowWithExecutor(
    id: string,
    executeFire: (job: AutomationRow, owner: string, now: number) => Promise<string>,
    fireID = manualApiFireID(id),
  ): Promise<AutomationRunView[]> {
    const replay = manualApiRunReceipt(id, fireID)
    if (replay) return replay
    const automation = assertPublicAutomation(id)
    if (automation.pending_fire_id) {
      const accepted = manualApiRunReceipt(id, fireID)
      if (accepted) return accepted
      throw new AutomationRunningConflictError({
        message: `Automation ${id} already has unsettled fire ${automation.pending_fire_id}`,
        automationID: id,
      })
    }
    const now = Date.now()
    const owner = `manual:${process.pid}:${fireID}`
    const row = claim(id, owner, now, true, fireID)
    if (!row) {
      const accepted = manualApiRunReceipt(id, fireID)
      if (accepted) return accepted
      throw new AutomationRunningConflictError({
        message: `Automation ${id} is already running`,
        automationID: id,
      })
    }
    const executedFireID = await executeFire(row, owner, now)
    if (executedFireID !== fireID) throw new Error(`Automation ${id} settled a different Fire ${executedFireID}`)
    const runs = manualApiRunReceipt(id, fireID)
    if (!runs) throw new Error(`Automation ${id} lost its accepted Fire ${fireID}`)
    return runs
  }

  export const TestHooks = {
    runNowWithExecutor,
    acquireExecutionPermit,
    claim,
    runDueWithSignal(signal: AbortSignal): Promise<void> {
      return poll(signal)
    },
    installAfterExecutionPermit(hook: () => void | Promise<void>): Disposable {
      if (afterExecutionPermitForTest) throw new Error("Automation post-permit test hook is already installed")
      afterExecutionPermitForTest = hook
      return {
        [Symbol.dispose]() {
          if (afterExecutionPermitForTest === hook) afterExecutionPermitForTest = undefined
        },
      }
    },
    installExecutionCapacity(limit: number): Disposable {
      if (executionCapacityForTest !== undefined) {
        throw new Error("Automation execution capacity test override is installed")
      }
      executionCapacityForTest = limit
      executionPermits.resize(limit)
      return {
        [Symbol.dispose]() {
          executionCapacityForTest = undefined
        },
      }
    },
    isolateGlobalConversationCreator(): Disposable {
      const prior = globalConversationCreator
      globalConversationCreator = undefined
      return {
        [Symbol.dispose]() {
          globalConversationCreator = prior
        },
      }
    },
    executeClaimedOccurrence(input: { job: AutomationRow; owner: string; now: number; runtimeSignal?: AbortSignal }) {
      return execute(input.job, input.owner, input.now, input.runtimeSignal ?? new AbortController().signal)
    },
    createLeaseFence: createAutomationLeaseFence,
    installLeaseRenewTimerFactory(factory: LeaseRenewTimerFactory): Disposable {
      if (leaseRenewTimerFactoryForTest) throw new Error("Automation lease renew timer factory is already installed")
      leaseRenewTimerFactoryForTest = factory
      return {
        [Symbol.dispose]() {
          if (leaseRenewTimerFactoryForTest === factory) leaseRenewTimerFactoryForTest = undefined
        },
      }
    },
    installWakeExecutor(executor: typeof SessionWake.wakeWithReceipt): Disposable {
      if (wakeSessionForTest) throw new Error("Automation wake executor is already installed")
      wakeSessionForTest = executor
      return {
        [Symbol.dispose]() {
          if (wakeSessionForTest === executor) wakeSessionForTest = undefined
        },
      }
    },
    installBeforeMissionSessionAdmission(hook: () => void | Promise<void>): Disposable {
      if (beforeMissionSessionAdmissionForTest)
        throw new Error("Automation Mission-admission test hook is already installed")
      beforeMissionSessionAdmissionForTest = hook
      return {
        [Symbol.dispose]() {
          if (beforeMissionSessionAdmissionForTest === hook) beforeMissionSessionAdmissionForTest = undefined
        },
      }
    },
    installAfterRunReservation(hook: (input: { runIDs: string[] }) => void | Promise<void>): Disposable {
      if (afterRunReservationForTest) throw new Error("Automation run-reservation test hook is already installed")
      afterRunReservationForTest = hook
      return {
        [Symbol.dispose]() {
          if (afterRunReservationForTest === hook) afterRunReservationForTest = undefined
        },
      }
    },
    installBeforeRunReservation(hook: () => void | Promise<void>): Disposable {
      if (beforeRunReservationForTest) throw new Error("Automation pre-reservation test hook is already installed")
      beforeRunReservationForTest = hook
      return {
        [Symbol.dispose]() {
          if (beforeRunReservationForTest === hook) beforeRunReservationForTest = undefined
        },
      }
    },
    installFailurePersistenceHook(hook: (phase: "before" | "after") => void | Promise<void>): Disposable {
      if (failurePersistenceHookForTest)
        throw new Error("Automation failure persistence test hook is already installed")
      failurePersistenceHookForTest = hook
      return {
        [Symbol.dispose]() {
          if (failurePersistenceHookForTest === hook) failurePersistenceHookForTest = undefined
        },
      }
    },
    installClaimClock(clock: () => number): Disposable {
      if (claimClockForTest) throw new Error("Automation claim clock is already installed")
      claimClockForTest = clock
      return {
        [Symbol.dispose]() {
          if (claimClockForTest === clock) claimClockForTest = undefined
        },
      }
    },
    executeWithRuntimeSettlement,
  }

  function assertPublicAutomation(id: string) {
    const row = Database.use((db) => latestAutomationDefinitionInTransaction(db, id))
    if (!row || row.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
    if (!row) throw new NotFoundError({ message: `Automation not found: ${id}` })
    return Database.use((db) => projectAutomationInTransaction(db, row))
  }

  async function assertPublicInput(input: CreateAutomationInput) {
    if (!input.name.trim()) throw new Error("Automation name is required")
    if (!input.prompt.trim()) throw new Error("Automation prompt is required")
    Recurrence.parse(input.recurrence)
    if (input.target.scope === "session" && input.executionMode === "worktree") {
      throw new Error("Session automation executes in its exact conversation and requires local execution mode")
    }
    if (input.target.scope === "session") {
      await Session.get(input.target.sessionId)
    }
    if (input.target.scope === "project") {
      const projectIds = [...new Set(input.target.projectIds)]
      if (projectIds.length === 0 || projectIds.length !== input.target.projectIds.length) {
        throw new Error("Project automation requires one or more unique project IDs")
      }
      const projects = Database.use((db) =>
        projectIds.map((projectID) =>
          db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get(),
        ),
      )
      if (projects.some((project) => !project))
        throw new NotFoundError({ message: "Automation target project not found" })
    }
    if (input.model && (!input.model.providerID.trim() || !input.model.modelID.trim())) {
      throw new Error("Automation model requires providerID and modelID")
    }
    if (!input.model && input.reasoningEffort) {
      throw new Error("Automation reasoning effort requires an explicit model")
    }
    if (input.model && input.target.scope === "global") {
      const modelInput = input.model
      const config = await Config.getGlobal()
      const model = await Provider.getModelGlobal(modelInput.providerID, modelInput.modelID, config)
      if (input.reasoningEffort && !model.variants?.[input.reasoningEffort]) {
        throw new Error(
          `Automation reasoning effort ${input.reasoningEffort} is not available for ${modelInput.providerID}/${modelInput.modelID}`,
        )
      }
    }
    if (input.model && input.target.scope !== "global") {
      const modelInput = input.model
      const target = input.target
      const directories =
        target.scope === "session"
          ? [(await Session.get(target.sessionId)).directory]
          : Database.use((db) =>
              target.projectIds.map(
                (projectID) =>
                  db
                    .select({ worktree: ProjectTable.worktree })
                    .from(ProjectTable)
                    .where(eq(ProjectTable.id, projectID))
                    .get()!.worktree,
              ),
            )
      for (const directory of directories) {
        await runInTargetProject({
          directory,
          fn: async () => {
            const model = await Provider.getModel(modelInput.providerID, modelInput.modelID)
            if (input.reasoningEffort && !model.variants?.[input.reasoningEffort]) {
              throw new Error(
                `Automation reasoning effort ${input.reasoningEffort} is not available for ${modelInput.providerID}/${modelInput.modelID}`,
              )
            }
          },
        })
      }
    }
  }

  export function deletionReceiptInTransaction(
    db: Database.TxOrDb,
    tombstone: typeof AutomationDefinitionTombstoneTable.$inferSelect,
  ): { id: string; name: string } {
    const definition = definitionBeforeTombstone(db, tombstone)
    return { id: definition.definition_id, name: definition.name }
  }

  function definitionBeforeTombstone(db: Database.TxOrDb, tombstone: typeof AutomationDefinitionTombstoneTable.$inferSelect) {
    const definition = db
      .select()
      .from(AutomationTable)
      .where(
        and(
          eq(AutomationTable.definition_id, tombstone.definition_id),
          eq(AutomationTable.revision, tombstone.revision - 1),
        ),
      )
      .get()
    if (!definition) throw new Error(`Automation tombstone ${tombstone.id} has no terminated definition`)
    return definition
  }

  function assertMutationDefinitionInTransaction(db: Database.TxOrDb, id: string, expectedRevisionId: string) {
    const latest = latestAutomationDefinitionInTransaction(db, id)
    if (!latest || latest.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
    if (latest.id !== expectedRevisionId) {
      throw new AutomationRevisionConflictError({
        message: `Automation ${id} changed from observed revision ${expectedRevisionId} to ${latest.id}. Reload the current definition before applying your change.`,
        automationID: id,
        expectedRevisionId,
        currentRevisionId: latest.id,
      })
    }
    const lease = currentControlLeaseInTransaction(db, "automation", id)
    if (
      projectAutomationFrontierInTransaction(db, latest).pending_fire_id ||
      (lease && lease.expires_at > Date.now())
    ) {
      throw new AutomationRunningConflictError({
        message: `Automation ${id} cannot be changed while it is running`,
        automationID: id,
      })
    }
    return latest
  }

  export function remove(id: string, expectedRevisionId: string, requestID: string = randomUUID()): { id: string; name: string } {
    return removeAutomation(id, expectedRevisionId, { kind: "http", requestID })
  }

  export function removeFromTool(
    id: string,
    expectedRevisionId: string,
    causation: ScheduleToolCausation,
  ): { id: string; name: string } {
    return removeAutomation(id, expectedRevisionId, { kind: "tool", causation })
  }

  function removeAutomation(
    id: string,
    expectedRevisionId: string,
    source: AutomationDefinitionWriteSource,
  ): { id: string; name: string } {
    const causation = source.kind === "tool" ? source.causation : undefined
    const tombstoneID = Identifier.deterministic("automation", source.kind === "tool"
      ? `automation-tombstone-v1\0${source.causation.occurrence.toolPartID}`
      : JSON.stringify(["automation-http-delete-v1", id, source.requestID]))
    return Database.immediateTransaction((db) => {
      const tombstone = db.select().from(AutomationDefinitionTombstoneTable)
        .where(causation
          ? eq(AutomationDefinitionTombstoneTable.tool_part_id, causation.occurrence.toolPartID)
          : eq(AutomationDefinitionTombstoneTable.id, tombstoneID)).get()
      if (causation) assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, tombstone ? "read" : "register")
      if (tombstone) {
        if (causation) {
          if (tombstone.definition_id !== id || tombstone.tool_input_digest !== causation.inputDigest) {
            throw scheduledToolOccurrenceConflict(causation.occurrence, "changed its Automation delete input")
          }
          return deletionReceiptInTransaction(db, tombstone)
        }
        const definition = definitionBeforeTombstone(db, tombstone)
        if (definition.definition_id !== id || definition.kind !== "recurring" ||
          definition.id !== expectedRevisionId || tombstone.tool_part_id !== null) {
          throw new AutomationDeletionConflictError({
            message: "This scheduled task deletion request is bound to a different revision.",
            automationID: id,
          })
        }
        return { id, name: definition.name }
      }
      const latest = assertMutationDefinitionInTransaction(db, id, expectedRevisionId)
      appendAutomationTombstoneInTransaction(db, latest, Date.now(), { id: tombstoneID, causation })
      publishAutomationDefinitionChange({ automationID: id, change: "deleted" })
      return { id, name: latest.name }
    })
  }

  async function poll(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (globalRunning) {
      wakeActivePoll?.()
      return
    }
    globalRunning = true
    await run(Date.now(), signal).finally(() => {
      globalRunning = false
      wakeActivePoll = undefined
    })
  }

  async function run(now: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    let active = 0
    let wakeRequested = false
    let wakeWaiter: (() => void) | undefined
    const wake = () => {
      wakeRequested = true
      wakeWaiter?.()
    }
    wakeActivePoll = wake
    async function waitForWake() {
      if (!wakeRequested) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer)
            signal?.removeEventListener("abort", finish)
            wakeWaiter = undefined
            resolve()
          }
          const timer = setTimeout(finish, POLL_INTERVAL_MS)
          wakeWaiter = finish
          signal?.addEventListener("abort", finish, { once: true })
          if (signal?.aborted) finish()
        })
      }
      wakeRequested = false
      signal?.throwIfAborted()
    }
    async function* dueFrontiers() {
      let cursor: { effectiveDueAt: number; definitionID: string; fireID: string } | undefined
      while (true) {
        const page = Database.use((db) => currentDueAutomationFrontiersInTransaction(db, now, undefined, cursor))
        if (page.length === 0) {
          if (active === 0) return
          await waitForWake()
          now = Date.now()
          cursor = undefined
          continue
        }
        for (const candidate of page) {
          cursor = {
            effectiveDueAt: candidate.effectiveDueAt,
            definitionID: candidate.row.id,
            fireID: candidate.fireID,
          }
          active++
          yield candidate
        }
      }
    }

    executionPermits.resize(await executionCapacity())
    let firstFailure: PromiseRejectedResult | undefined
    await settledWork({
      concurrency: executionPermits.limit,
      items: dueFrontiers(),
      signal,
      onSettled: (result) => {
        if (result.status === "rejected") firstFailure ??= result
      },
      run: async (candidate) => {
        let release: (() => void) | undefined
        let handedOff = false
        try {
          release = await executionPermits.acquire(signal)
          await afterExecutionPermitForTest?.()
          signal?.throwIfAborted()
          const claimNow = (claimClockForTest ?? Date.now)()
          const owner = `${process.pid}:${claimNow}:${Identifier.ascending("call")}`
          const job = claim(candidate.row.id, owner, claimNow, false, candidate.fireID ?? undefined)
          if (!job) return
          const execution = executeWithRuntimeSettlement(job, owner, claimNow, execute, signal, release)
          handedOff = true
          await execution.catch((error) => {
            signal?.throwIfAborted()
            return undefined
          })
        } finally {
          if (!handedOff) release?.()
          active--
          wake()
        }
      },
    })
    if (firstFailure) throw firstFailure.reason
  }

  function activeAutomationSessionExecutionInTransaction(
    db: Database.TxOrDb,
    definition: typeof AutomationTable.$inferSelect,
    observedOwner: SessionPromptOwner.ObservedAuthority | undefined,
  ) {
    if (definition.kind !== "recurring" || definition.scope !== "session" || !definition.session_id) {
      return { stable: true as const }
    }
    return SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, definition.session_id, observedOwner)
  }

  /**
   * Take the fire owner for the exact revision that is being claimed.
   *
   * Reading the definition, deciding it is claimable and acquiring its lease
   * happen under one write transaction. Split across transactions, a revision
   * committed in between leaves an acquired lease that this claim then walks
   * away from: no fire owner runs, yet update, delete, manual rerun and due
   * selection all keep seeing the target as running until the lease expires.
   */
  function claim(id: string, owner: string, now: number, force = false, requestedFireID?: string) {
    const manualFireID = force ? (requestedFireID ?? manualApiFireID(id)) : undefined
    const retry = Symbol("automation-session-owner-observation-changed")
    while (true) {
      const observedDefinition = Database.use((db) => latestAutomationDefinitionInTransaction(db, id))
      const observedOwner =
        observedDefinition?.kind === "recurring" &&
        observedDefinition.scope === "session" &&
        observedDefinition.session_id
          ? SessionPromptOwner.observeCurrent(observedDefinition.session_id)
          : undefined
      const result = Database.immediateTransaction((db) => {
        const persisted = latestAutomationDefinitionInTransaction(db, id)
        if (persisted?.id !== observedDefinition?.id) return retry
        if (!persisted) return undefined
        if (manualFireID && db.select({ id: AutomationFireTable.id }).from(AutomationFireTable)
          .where(eq(AutomationFireTable.id, manualFireID)).get()) return undefined
        const projected = projectAutomationFrontierInTransaction(db, persisted)
        const frontier = currentAutomationFireFrontierInTransaction(db, id)
        if (!force && (!frontier || frontier.automation_revision_id !== persisted.id)) return undefined
        if (force && projected.pending_fire_id) return undefined
        if (!force && (frontier!.available_at > now || (requestedFireID && frontier!.fire_id !== requestedFireID))) {
          return undefined
        }
        const exactScheduledFire = frontier
          ? db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, frontier.fire_id)).get()
          : undefined
        if (!force && (!exactScheduledFire || exactScheduledFire.automation_revision_id !== persisted.id)) {
          return undefined
        }
        if (!force && persisted.status !== "active" && exactScheduledFire!.origin === "scheduled") return undefined
        const activeExecutionResult = activeAutomationSessionExecutionInTransaction(db, persisted, observedOwner)
        if (!activeExecutionResult.stable) return retry
        const activeExecution = activeExecutionResult.active
        if (activeExecution) {
          if (force) return undefined
          const ownerOccurrenceID = Identifier.deterministic(
            "call",
            `automation-busy-session-delay-v1\0${id}\0${projected.next_run}`,
          )
          const delayed = acquireControlLeaseInTransaction(db, {
            target: "automation",
            targetID: id,
            ownerOccurrenceID,
            now,
            leaseMilliseconds: HEARTBEAT_BUSY_RETRY_MS,
          })
          if (delayed.acquired) {
            deferAutomationFireFrontierInTransaction(db, {
              definitionID: id,
              fireID: frontier!.fire_id,
              availableAt: delayed.lease.expires_at,
            })
            log.info("session automation delayed while its conversation is busy", {
              automationID: id,
              sessionID: persisted.session_id,
              assistantMessageID: activeExecution.assistantMessageID,
              promptOwnerGeneration: activeExecution.authority.generation,
              promptOwnerObservation: activeExecution.observation,
              ownerOccurrenceID,
              retryAt: new Date(delayed.lease.expires_at).toISOString(),
            })
          }
          return undefined
        }
        const acquired = acquireControlLeaseInTransaction(db, {
          target: "automation",
          targetID: id,
          ownerOccurrenceID: owner,
          now,
          leaseMilliseconds: LEASE_MS,
        })
        if (!acquired.acquired) return undefined
        const scheduledDueAt = force ? now : exactScheduledFire!.scheduled_due_at
        const fireID = manualFireID ?? exactScheduledFire!.id
        ensureAutomationFireInTransaction(db, {
          job: projected,
          fireID,
          scheduledDueAt,
          now,
          origin: force ? "manual_api" : exactScheduledFire!.origin,
        })
        const claimedFire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, fireID)).get()!
        if (force) {
          publishAutomationFireFrontierInTransaction(db, {
            definition: persisted,
            fire: claimedFire,
            availableAt: acquired.lease.expires_at,
          })
        } else {
          deferAutomationFireFrontierInTransaction(db, {
            definitionID: id,
            fireID,
            availableAt: acquired.lease.expires_at,
          })
        }
        reserveAutomationFireAttemptInTransaction(db, {
          fireID,
          owner,
          now,
        })
        const claimed = projectAutomationFrontierInTransaction(db, persisted)
        return {
          ...claimed,
          lease_owner: acquired.lease.owner_occurrence_id,
          lease_until: acquired.lease.expires_at,
        }
      })
      if (result === retry) continue
      return result
    }
  }

  function missionDispositionForAutomationRun(
    run: AutomationRunRow | typeof AutomationRunTable.$inferSelect,
  ): MissionSchedulerOccurrenceDisposition | undefined {
    const projected = "session_id" in run ? run : Database.use((db) => projectAutomationRunInTransaction(db, run))
    if (!projected.session_id) return undefined
    const mission = Database.use((db) =>
      db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(and(eq(SessionTable.id, projected.session_id!), eq(SessionTable.kind, "mission")))
        .get(),
    )
    if (!mission) return undefined
    if (projected.mission_disposition === "mission_closed" && projected.mission_closure_event_id) {
      return {
        kind: "mission_closed",
        openedEventID: null,
        closureEventID: projected.mission_closure_event_id,
      }
    }
    return missionSchedulerOccurrenceDisposition({
      sessionID: mission.id,
      openedEventID: projected.mission_opened_event_id,
    })
  }

  function settleDelayedDisposition(
    job: AutomationRow,
    runID: string,
    owner: string,
    closureEventID: string | null,
    disposition: NonNullable<AutomationRunRow["disposition"]> = "mission_closed",
  ): void {
    const now = Date.now()
    Database.immediateTransaction((db) => {
      const existing = db
        .select()
        .from(AutomationRunReceiptTable)
        .where(eq(AutomationRunReceiptTable.run_id, runID))
        .all()
        .find((receipt) => receipt.outcome !== "retry_wait")
      if (existing) {
        if (
          existing.outcome !== "disposition" ||
          existing.disposition !== disposition ||
          existing.closure_event_id !== closureEventID
        ) {
          throw new Error(`Automation run ${runID} conflicts with its terminal disposition`)
        }
        return
      }
      const lease = currentControlLeaseInTransaction(db, "automation", job.id)
      if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= now) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} lost its lease before terminal disposition`,
          automationID: job.id,
        })
      }
      const latest = latestAutomationDefinitionInTransaction(db, job.id)
      if (!latest || latest.id !== job.revision_id) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} definition changed before terminal disposition`,
          automationID: job.id,
        })
      }
      appendAutomationTombstoneInTransaction(db, latest, now)
      db.insert(AutomationRunReceiptTable)
        .values({
          id: Identifier.ascending("automation"),
          run_id: runID,
          outcome: "disposition",
          disposition,
          closure_event_id: closureEventID,
          time_created: now,
        })
        .run()
      releaseControlLeaseInTransaction(db, {
        target: "automation",
        targetID: job.id,
        leaseID: lease.id,
        ownerOccurrenceID: owner,
        now,
      })
    })
  }

  async function execute(
    job: AutomationRow,
    owner: string,
    now: number,
    runtimeSignal: AbortSignal,
    capacityRelease?: () => void,
  ): Promise<string> {
    let reservedCapacityRelease = capacityRelease
    try {
      reservedCapacityRelease ??= await acquireExecutionPermit(runtimeSignal)
      const fire = Database.use((db) =>
        job.pending_fire_id
          ? db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, job.pending_fire_id)).get()
          : undefined,
      )
      if (!fire || fire.automation_revision_id !== job.revision_id) {
        throw new Error(`Automation ${job.id} execution requires its exact claimed Fire`)
      }
      const scheduledDue = fire.scheduled_due_at
      const fireID = fire.id
      const reschedule = fire.origin === "scheduled"
      log.info("executing automation", { jobId: job.id, fireID, name: job.name, prompt: job.prompt.slice(0, 100) })

      const leaseFence = createAutomationLeaseFence(job.id, owner, fireID)
      using inactivityFence = await createSchedulerExecutionInactivityFence({
        occurrence: `Automation fire ${fireID}`,
        signals: [leaseFence.signal, runtimeSignal],
        initialPhase: "claimed",
        configurationOwner: "global",
      })
      const executionSignal = inactivityFence.signal
      using _leaseRenewTimer = startLeaseRenewTimer(() => leaseFence.renewOrAbort())
      if (job.kind === "delay") {
        const runID = deterministicAutomationID("atr", fireID, "delay")
        if (!job.session_id) throw new Error(`Session delay ${job.id} has no Session target`)
        const targetSession = await Session.get(job.session_id).catch((error) => {
          if (error instanceof NotFoundError) return undefined
          throw error
        })
        if (!targetSession) {
          Database.immediateTransaction((db) => {
            const lease = currentControlLeaseInTransaction(db, "automation", job.id)
            if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= Date.now()) {
              throw new AutomationRunningConflictError({
                message: `Automation ${job.id} lost its lease before deleted-target settlement`,
                automationID: job.id,
              })
            }
            ensureAutomationFireInTransaction(db, {
              job,
              fireID,
              scheduledDueAt: scheduledDue,
              now,
              origin: fire.origin,
            })
            settleAutomationFireAttemptReservedInTransaction(db, job, Date.now())
            db.insert(AutomationRunTable)
              .values({
                id: runID,
                automation_revision_id: job.revision_id,
                fire_id: fireID,
                started_at: now,
              })
              .onConflictDoNothing()
              .run()
            const projected = projectAutomationRunInTransaction(
              db,
              db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()!,
            )
            const latest = latestAutomationDefinitionInTransaction(db, job.id)
            if (latest?.id === job.revision_id) appendAutomationTombstoneInTransaction(db, latest, Date.now())
            if (projected.outcome === "running" || projected.outcome === "retry_wait") {
              db.insert(AutomationRunReceiptTable)
                .values({
                  id: Identifier.ascending("automation"),
                  run_id: runID,
                  outcome: "disposition",
                  disposition: "target_deleted",
                  time_created: Date.now(),
                })
                .run()
            }
            releaseControlLeaseInTransaction(db, {
              target: "automation",
              targetID: job.id,
              leaseID: lease.id,
              ownerOccurrenceID: owner,
              now: Date.now(),
            })
          })
          return fireID
        }
        Database.immediateTransaction((db) => {
          const lease = currentControlLeaseInTransaction(db, "automation", job.id)
          if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= Date.now()) {
            throw new AutomationRunningConflictError({
              message: `Automation ${job.id} lost its lease before delay reservation`,
              automationID: job.id,
            })
          }
          ensureAutomationFireInTransaction(db, {
            job,
            fireID,
            scheduledDueAt: scheduledDue,
            now,
            origin: fire.origin,
          })
          settleAutomationFireAttemptReservedInTransaction(db, job, now)
          const reservation = schedulerMissionReservationInTransaction(db, job.session_id)
          const inserted = db
            .insert(AutomationRunTable)
            .values({
              id: runID,
              automation_revision_id: job.revision_id,
              fire_id: fireID,
              target_project_id: targetSession.projectID,
              target_project_generation: db
                .select({ generation: ProjectTable.generation })
                .from(ProjectTable)
                .where(eq(ProjectTable.id, targetSession.projectID))
                .get()?.generation,
              mission_opened_event_id: reservation.openedEventID,
              mission_disposition: reservation.disposition,
              mission_closure_event_id: reservation.closureEventID,
              started_at: now,
            })
            .onConflictDoNothing()
            .returning()
            .get()
          if (inserted && reservation.kind === "mission_closed") {
            const latest = latestAutomationDefinitionInTransaction(db, job.id)
            if (!latest || latest.id !== job.revision_id) {
              throw new AutomationRunningConflictError({
                message: `Automation ${job.id} definition changed before terminal Mission reservation`,
                automationID: job.id,
              })
            }
            appendAutomationTombstoneInTransaction(db, latest, now)
            db.insert(AutomationRunReceiptTable)
              .values({
                id: Identifier.ascending("automation"),
                run_id: runID,
                outcome: "disposition",
                disposition: "mission_closed",
                closure_event_id: reservation.closureEventID,
                time_created: now,
              })
              .run()
            releaseControlLeaseInTransaction(db, {
              target: "automation",
              targetID: job.id,
              leaseID: lease.id,
              ownerOccurrenceID: owner,
              now,
            })
          }
        })
        await afterRunReservationForTest?.({ runIDs: [runID] })
        const reserved = Database.use((db) =>
          db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get(),
        )
        if (!reserved) throw new Error(`Automation delay run ${runID} was not reserved`)
        const missionDisposition = missionDispositionForAutomationRun(reserved)
        if (missionDisposition?.kind === "mission_closed") {
          settleDelayedDisposition(job, runID, owner, missionDisposition.closureEventID)
          return fireID
        }
        const run = Database.use((db) => projectAutomationRunInTransaction(db, reserved))
        const ownerDisposition = Database.use((db) =>
          schedulerProjectDisposition(db, {
            projectID: run.project_id,
            generation: run.target_project_generation,
          }),
        )
        if (ownerDisposition) {
          settleDelayedDisposition(job, runID, owner, null, ownerDisposition)
          return fireID
        }
        inactivityFence.touch("delayed wake dispatch")
        let outcome: Awaited<ReturnType<typeof executeDelayedWake>>
        try {
          outcome = await executeDelayedWake(job, fireID, runID, owner, executionSignal, inactivityFence)
        } catch (error) {
          const ownerDisposition = Database.use((db) =>
            schedulerProjectDisposition(db, {
              projectID: run.project_id,
              generation: run.target_project_generation,
            }),
          )
          if (ownerDisposition) {
            settleDelayedDisposition(job, runID, owner, null, ownerDisposition)
            return fireID
          }
          if (operatorStoppedTarget(error, job.session_id)) {
            settleDelayedDisposition(job, runID, owner, null, "superseded")
            return fireID
          }
          const missionAdmissionRejected =
            MissionExecutionWakeClosedError.isInstance(error) ||
            MissionExecutionWakeNotOpenedError.isInstance(error) ||
            MissionSchedulerOccurrenceClosedError.isInstance(error)
          const disposition = missionAdmissionRejected ? missionDispositionForAutomationRun(reserved) : undefined
          if (disposition?.kind !== "mission_closed") throw error
          settleDelayedDisposition(job, runID, owner, disposition.closureEventID)
          return fireID
        }
        const completedAt = Date.now()
        // One terminal transaction: the succeeded receipt, the one-shot
        // tombstone and the end of this fire's lease are the same fact, so a
        // lost fence must leave none of them behind.
        Database.immediateTransaction((db) => {
          assertAutomationRunProjectOwner(db, run, false)
          const lease = currentControlLeaseInTransaction(db, "automation", job.id)
          if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= completedAt) {
            throw new AutomationRunningConflictError({
              message: `Automation ${job.id} lost its execution lease before one-shot completion`,
              automationID: job.id,
            })
          }
          const existing = db
            .select()
            .from(AutomationRunReceiptTable)
            .where(eq(AutomationRunReceiptTable.run_id, runID))
            .all()
            .find((receipt) => receipt.outcome === "succeeded")
          const latest = latestAutomationDefinitionInTransaction(db, job.id)
          if (!latest || latest.id !== job.revision_id) {
            throw new AutomationRunningConflictError({
              message: `Automation ${job.id} definition changed before one-shot completion`,
              automationID: job.id,
            })
          }
          appendAutomationTombstoneInTransaction(db, latest, completedAt)
          if (!existing)
            db.insert(AutomationRunReceiptTable)
              .values({
                id: Identifier.ascending("automation"),
                run_id: runID,
                outcome: "succeeded",
                time_created: completedAt,
              })
              .run()
          releaseControlLeaseInTransaction(db, {
            target: "automation",
            targetID: job.id,
            leaseID: lease.id,
            ownerOccurrenceID: owner,
            now: completedAt,
          })
        })
        log.info("automation triggered session wake", {
          jobId: job.id,
          fireID,
          name: job.name,
          ...outcome,
          nextRun: "completed",
        })
        return fireID
      }

      if (!job.recurrence) throw new Error(`Automation ${job.id} has no recurrence rule`)
      inactivityFence.touch("target resolution")
      const targets = await executionTargets(job, fireID)
      const runIDs = targets.map((target) => deterministicAutomationID("atr", fireID, automationTargetIdentity(target)))
      await beforeRunReservationForTest?.()
      const terminalAtReservation = Database.immediateTransaction((db) => {
        const lease = currentControlLeaseInTransaction(db, "automation", job.id)
        if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= Date.now()) {
          throw new AutomationRunningConflictError({
            message: `Automation ${job.id} lost its execution lease before fire reservation`,
            automationID: job.id,
          })
        }
        ensureAutomationFireInTransaction(db, {
          job,
          fireID,
          scheduledDueAt: scheduledDue,
          now,
          origin: fire.origin,
        })
        settleAutomationFireAttemptReservedInTransaction(db, job, now)
        const terminalReceipts: (typeof AutomationRunReceiptTable.$inferInsert)[] = []
        targets.forEach((target, index) => {
          const reservation = schedulerMissionReservationInTransaction(db, target.sessionID)
          const ownerDisposition =
            target.disposition ??
            schedulerProjectDisposition(db, {
              projectID: target.projectID,
              generation: target.generation ?? null,
            })
          const inserted = db
            .insert(AutomationRunTable)
            .values({
              id: runIDs[index],
              automation_revision_id: job.revision_id,
              fire_id: fireID,
              target_project_id: target.projectID,
              target_project_generation: target.generation,
              mission_opened_event_id: reservation.openedEventID,
              mission_disposition: reservation.disposition,
              mission_closure_event_id: reservation.closureEventID,
              started_at: now,
            })
            .onConflictDoNothing()
            .returning()
            .get()
          if (inserted && target.allocation)
            GlobalCreationAllocation.acceptInTransaction(db, {
              allocationID: target.allocation.id,
              kind: "automation_run",
              projectID: target.projectID!,
              targetID: inserted.id,
              acceptedAt: Date.now(),
            })
          if (inserted && reservation.kind === "mission_closed") {
            terminalReceipts.push({
              id: Identifier.ascending("automation"),
              run_id: inserted.id,
              outcome: "disposition",
              disposition: "mission_closed",
              closure_event_id: reservation.closureEventID,
              time_created: now,
            })
          }
          if (inserted && ownerDisposition && reservation.kind !== "mission_closed") {
            terminalReceipts.push({
              id: Identifier.ascending("automation"),
              run_id: inserted.id,
              outcome: "disposition",
              disposition: ownerDisposition,
              time_created: now,
            })
          }
        })
        const plannedTerminalRunIDs = new Set(terminalReceipts.map((receipt) => receipt.run_id))
        const reserved = runIDs.map((runID) =>
          db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get(),
        )
        const existingTerminalRuns = new Map(
          reserved
            .filter((run): run is NonNullable<typeof run> => !!run && !plannedTerminalRunIDs.has(run.id))
            .map((run) => [run.id, projectAutomationRunInTransaction(db, run)] as const),
        )
        const allTerminal =
          targets.length > 0 &&
          reserved.length === targets.length &&
          reserved.every(
            (run) =>
              run &&
              (plannedTerminalRunIDs.has(run.id) ||
                existingTerminalRuns.get(run.id)?.outcome === "succeeded" ||
                existingTerminalRuns.get(run.id)?.outcome === "failed" ||
                existingTerminalRuns.get(run.id)?.outcome === "disposition"),
          )
        if (allTerminal) {
          const latest = latestAutomationDefinitionInTransaction(db, job.id)
          if (!latest || latest.id !== job.revision_id) {
            throw new AutomationRunningConflictError({
              message: `Automation ${job.id} definition changed before terminal reservation frontier settlement`,
              automationID: job.id,
            })
          }
          if (reschedule) {
            const completedAt = Math.max(
              now,
              ...[...existingTerminalRuns.values()].map((run) => run.completed_at ?? now),
            )
            ensureScheduledAutomationFireFrontierInTransaction(
              db,
              latest,
              Recurrence.nextRun(job.recurrence!, completedAt),
              completedAt,
            )
          } else {
            restoreScheduledAutomationFireFrontierInTransaction(db, latest)
          }
        }
        if (terminalReceipts.length > 0) db.insert(AutomationRunReceiptTable).values(terminalReceipts).run()
        if (allTerminal) {
          releaseControlLeaseInTransaction(db, {
            target: "automation",
            targetID: job.id,
            leaseID: lease.id,
            ownerOccurrenceID: owner,
            now,
          })
          publishAutomationExecutionChange(job.id)
          return true
        }
        return false
      })
      await afterRunReservationForTest?.({ runIDs })
      if (terminalAtReservation) return fireID
      inactivityFence.touch("target occurrences reserved")
      const reservedRuns = new Map(
        Database.use((db) =>
          db
            .select()
            .from(AutomationRunTable)
            .where(inArray(AutomationRunTable.id, runIDs))
            .all()
            .map((run) => projectAutomationRunInTransaction(db, run)),
        ).map((run) => [run.id, run] as const),
      )
      type TargetResult =
        | { kind: "succeeded"; sessionID: string }
        | { kind: "target_deleted" }
        | { kind: "owner_unresolved" }
        | { kind: "superseded" }
        | Extract<MissionSchedulerOccurrenceDisposition, { kind: "mission_closed" }>
      const completionLease = (tx: Database.TxOrDb, committedAt: number) => {
        const lease = currentControlLeaseInTransaction(tx, "automation", job.id)
        if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= committedAt) {
          throw new AutomationRunningConflictError({
            message: `Automation ${job.id} lost its execution lease before completion`,
            automationID: job.id,
          })
        }
        return lease
      }
      const recordResult = (
        tx: Database.TxOrDb,
        index: number,
        result: PromiseSettledResult<TargetResult>,
        committedAt: number,
        retryAt: number | null,
      ) => {
        const runID = runIDs[index]!
        const persisted = tx.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
        if (!persisted || persisted.fire_id !== fireID || persisted.automation_revision_id !== job.revision_id)
          throw new Error(`Automation run ${runID} was not reserved by this Fire`)
        const prior = projectAutomationRunInTransaction(tx, persisted)
        if (prior.outcome !== "running" && prior.outcome !== "retry_wait") return
        const value = result.status === "fulfilled" ? result.value : undefined
        if (value?.kind === "succeeded") assertAutomationRunProjectOwner(tx, prior, false)
        tx.insert(AutomationRunReceiptTable)
          .values({
            id: Identifier.ascending("automation"),
            run_id: runID,
            outcome: value
              ? value.kind === "succeeded" ? "succeeded" : "disposition"
              : retryAt === null ? "failed" : "retry_wait",
            disposition: value && value.kind !== "succeeded" ? value.kind : null,
            closure_event_id: value?.kind === "mission_closed" ? value.closureEventID : null,
            retry_at: value ? null : retryAt,
            error: result.status === "rejected"
              ? result.reason instanceof Error ? result.reason.message : String(result.reason)
              : null,
            time_created: committedAt,
          })
          .run()
      }
      const outstanding = new Set([...reservedRuns.values()]
        .filter((run) => run.outcome === "running" || run.outcome === "retry_wait")
        .map((run) => run.id))
      const deferred = new Map<number, PromiseSettledResult<TargetResult>>()
      await settledWork<ExecutionTarget, TargetResult>({
        concurrency: executionPermits.limit,
        items: targets,
        onSettled(result, index) {
          if (!outstanding.delete(runIDs[index]!)) {
            if (result.status === "rejected") throw result.reason
            return
          }
          // The final pending member advances the Fire frontier atomically.
          // Retry times also belong to that transaction, after all peers settle.
          if (!outstanding.size || result.status === "rejected") {
            deferred.set(index, result)
            return
          }
          Database.immediateTransaction((tx) => {
            const now = Date.now()
            completionLease(tx, now)
            recordResult(tx, index, result, now, null)
            publishAutomationExecutionChange(job.id)
          })
        },
        run: async (target, index) => {
          const release =
            index === 0 && reservedCapacityRelease
              ? (() => {
                  const reserved = reservedCapacityRelease
                  reservedCapacityRelease = undefined
                  return reserved
                })()
              : await acquireExecutionPermit(executionSignal)
          const reserved = reservedRuns.get(runIDs[index]!)
          try {
            if (reserved?.outcome === "succeeded") {
              if (!reserved.session_id)
                throw new Error(`Succeeded Automation run ${reserved.id} has no Session authority`)
              return { kind: "succeeded" as const, sessionID: reserved.session_id }
            }
            if (reserved?.outcome === "disposition") {
              if (reserved.disposition === "target_deleted" || reserved.disposition === "owner_unresolved" ||
                  reserved.disposition === "superseded")
                return { kind: reserved.disposition }
              if (reserved.disposition !== "mission_closed" || !reserved.closure_event_id) {
                throw new Error(`Automation run ${reserved.id} has an invalid terminal disposition`)
              }
              const exact = missionDispositionForAutomationRun(reserved)
              if (exact?.kind !== "mission_closed" || exact.closureEventID !== reserved.closure_event_id) {
                throw new Error(`Automation run ${reserved.id} has a conflicting Mission closure disposition`)
              }
              return exact
            }
            if (!reserved) throw new Error(`Automation run ${runIDs[index]} was not reserved`)
            const ownerDisposition = Database.use((db) =>
              schedulerProjectDisposition(db, {
                projectID: reserved.project_id,
                generation: reserved.target_project_generation,
              }),
            )
            if (ownerDisposition) return { kind: ownerDisposition }
            const missionDisposition = missionDispositionForAutomationRun(reserved)
            if (missionDisposition?.kind === "mission_closed") return missionDisposition
            const existing = findAutomationWake(job.id, fireID, target)
            if (existing) {
              return {
                kind: "succeeded" as const,
                sessionID: await resumeAutomationWake(existing, inactivityFence, reserved.id),
              }
            }
            return {
              kind: "succeeded" as const,
              ...(await executePublicWake(
                job,
                target,
                fireID,
                runIDs[index]!,
                owner,
                executionSignal,
                inactivityFence,
              )),
            }
          } catch (error) {
            const ownerDisposition = reserved
              ? Database.use((db) =>
                  schedulerProjectDisposition(db, {
                    projectID: reserved.project_id,
                    generation: reserved.target_project_generation,
                  }),
                )
              : undefined
            if (ownerDisposition) return { kind: ownerDisposition }
            const missionAdmissionRejected =
              MissionExecutionWakeClosedError.isInstance(error) ||
              MissionExecutionWakeNotOpenedError.isInstance(error) ||
              MissionSchedulerOccurrenceClosedError.isInstance(error)
            if (missionAdmissionRejected && reserved) {
              const disposition = missionDispositionForAutomationRun(reserved)
              if (disposition?.kind === "mission_closed") return disposition
            }
            if (reserved && operatorStoppedTarget(error, reserved.session_id)) return { kind: "superseded" as const }
            throw error
          } finally {
            inactivityFence.touch(`target ${index + 1}/${targets.length} settled`)
            release()
          }
        },
      })
      const committedAt = Date.now()
      const failures = [...deferred.values()].filter((result) => result.status === "rejected")
      const exhausted = job.failure_count + 1 >= MAX_FIRE_ATTEMPTS
      const retryAt = failures.length && !exhausted ? automationRetryAt(job.failure_count + 1, committedAt) : null
      const nextRun = retryAt ? retryAt : reschedule ? Recurrence.nextRun(job.recurrence, committedAt) : job.next_run
      inactivityFence.touch("durable fire settlement")
      Database.immediateTransaction((tx) => {
        const lease = completionLease(tx, committedAt)
        if (retryAt) {
          deferAutomationFireFrontierInTransaction(tx, {
            definitionID: job.id,
            fireID,
            availableAt: retryAt,
          })
        } else if (reschedule) {
          const latest = latestAutomationDefinitionInTransaction(tx, job.id)
          if (!latest || latest.id !== job.revision_id) {
            throw new AutomationRunningConflictError({
              message: `Automation ${job.id} definition changed before successor publication`,
              automationID: job.id,
            })
          }
          ensureScheduledAutomationFireFrontierInTransaction(tx, latest, nextRun, committedAt)
        } else if (job.kind === "recurring") {
          const latest = latestAutomationDefinitionInTransaction(tx, job.id)
          if (!latest || latest.id !== job.revision_id) {
            throw new AutomationRunningConflictError({
              message: `Automation ${job.id} definition changed before manual frontier restoration`,
              automationID: job.id,
            })
          }
          restoreScheduledAutomationFireFrontierInTransaction(tx, latest)
        }
        deferred.forEach((result, index) => recordResult(tx, index, result, committedAt, retryAt))
        // This fire is settled. Its lease ends with the receipts that settle
        // it, so the recorded retry time — or the next recurrence — is the
        // only thing deferring the target, and an immediately following
        // update, delete or manual rerun is not refused by a dead owner.
        releaseControlLeaseInTransaction(tx, {
          target: "automation",
          targetID: job.id,
          leaseID: lease.id,
          ownerOccurrenceID: owner,
          now: committedAt,
        })
        publishAutomationExecutionChange(job.id)
      })
      log.info("automation fire completed", {
        jobId: job.id,
        fireID,
        name: job.name,
        targets: targets.length,
        failures: failures.length,
        nextRun: nextRun === null ? null : new Date(nextRun).toISOString(),
        ...(retryAt ? { retryAt: new Date(retryAt).toISOString() } : {}),
      })
      return fireID
    } finally {
      reservedCapacityRelease?.()
    }
  }

  function executeWithRuntimeSettlement(
    job: AutomationRow,
    owner: string,
    now: number,
    executeFire: typeof execute = execute,
    lifecycleSignal?: AbortSignal,
    capacityRelease?: () => void,
  ): Promise<string> {
    const reservation = RuntimeExecutionSettlement.reserve(
      "scheduler_automation_fire",
      `automation-fire:${job.id}:${job.pending_fire_id ?? job.next_run}`,
    )
    const signal = lifecycleSignal ? AbortSignal.any([reservation.signal, lifecycleSignal]) : reservation.signal
    const operation = executeFire(job, owner, now, signal, capacityRelease).catch(async (error) => {
      await fail(job, owner, error, now)
      throw error
    })
    reservation.settleWith(operation)
    return operation
  }

  type ExecutionTarget = {
    scope: AutomationTarget["scope"]
    projectID: string | null
    directory?: string
    generation?: string
    allocation?: ReturnType<typeof GlobalCreationAllocation.reserve>
    sessionID?: string
    disposition?: "target_deleted"
  }

  function ensureAutomationFireInTransaction(
    db: Database.TxOrDb,
    input: {
      job: AutomationRow
      fireID: string
      scheduledDueAt: number
      now: number
      origin: "scheduled" | "manual_api" | "manual_tool"
    },
  ): void {
    const existing = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, input.fireID)).get()
    if (existing) {
      if (
        existing.automation_revision_id !== input.job.revision_id ||
        existing.scheduled_due_at !== input.scheduledDueAt ||
        existing.origin !== input.origin
      ) {
        throw new Error(`Automation logical fire ${input.fireID} changed its immutable occurrence`)
      }
      return
    }
    if (input.origin === "manual_tool")
      throw new Error(`Automation manual Tool Fire ${input.fireID} lost its occurrence`)
    db.insert(AutomationFireTable)
      .values({
        id: input.fireID,
        automation_revision_id: input.job.revision_id,
        scheduled_due_at: input.scheduledDueAt,
        origin: input.origin,
        time_created: input.now,
      })
      .onConflictDoNothing()
      .run()
    const fire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, input.fireID)).get()
    if (
      !fire ||
      fire.automation_revision_id !== input.job.revision_id ||
      fire.scheduled_due_at !== input.scheduledDueAt ||
      fire.origin !== input.origin
    ) {
      throw new Error(`Automation logical fire ${input.fireID} changed its immutable occurrence`)
    }
  }

  function reserveAutomationFireAttemptInTransaction(
    db: Database.TxOrDb,
    input: { fireID: string; owner: string; now: number },
  ): typeof AutomationFireAttemptTable.$inferSelect {
    const fire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, input.fireID)).get()
    const definition = fire
      ? db.select().from(AutomationTable).where(eq(AutomationTable.id, fire.automation_revision_id)).get()
      : undefined
    const lease = definition ? currentControlLeaseInTransaction(db, "automation", definition.definition_id) : undefined
    if (!lease || lease.owner_occurrence_id !== input.owner || lease.expires_at <= input.now) {
      throw new Error(`Automation fire ${input.fireID} has no live owner admission`)
    }
    const leaseGrant = db
      .select()
      .from(EngineControlActivationLeaseGrantTable)
      .where(eq(EngineControlActivationLeaseGrantTable.lease_id, lease.id))
      .orderBy(desc(EngineControlActivationLeaseGrantTable.ordinal))
      .limit(1)
      .get()
    if (!leaseGrant || leaseGrant.expires_at !== lease.expires_at || leaseGrant.time_created > input.now) {
      throw new Error(`Automation fire ${input.fireID} has no current immutable lease grant`)
    }
    const latest = db
      .select()
      .from(AutomationFireAttemptTable)
      .where(eq(AutomationFireAttemptTable.fire_id, input.fireID))
      .orderBy(desc(AutomationFireAttemptTable.ordinal), desc(AutomationFireAttemptTable.id))
      .limit(1)
      .get()
    if (latest) {
      const receipt = db
        .select()
        .from(AutomationFireAttemptReceiptTable)
        .where(eq(AutomationFireAttemptReceiptTable.attempt_id, latest.id))
        .get()
      if (!receipt) {
        db.insert(AutomationFireAttemptReceiptTable)
          .values({
            attempt_id: latest.id,
            outcome: "retry_wait",
            retry_at: input.now,
            error: `Automation fire owner ${latest.owner_occurrence_id} expired before target reservation`,
            time_created: input.now,
          })
          .run()
      } else if (receipt.outcome === "failed") {
        throw new AutomationRunningConflictError({
          message: `Automation fire ${input.fireID} is already terminal`,
          automationID: input.fireID,
        })
      } else if (receipt.outcome === "retry_wait" && receipt.retry_at! > input.now) {
        throw new AutomationRunningConflictError({
          message: `Automation fire ${input.fireID} is not ready for its next attempt`,
          automationID: input.fireID,
        })
      }
    }
    const ordinal = (latest?.ordinal ?? 0) + 1
    const attemptID = Identifier.deterministic("automation", `automation-fire-attempt-v1\0${input.fireID}\0${ordinal}`)
    db.insert(AutomationFireAttemptTable)
      .values({
        id: attemptID,
        fire_id: input.fireID,
        ordinal,
        owner_occurrence_id: input.owner,
        lease_id: lease.id,
        lease_grant_ordinal: leaseGrant.ordinal,
        lease_expires_at: lease.expires_at,
        time_created: input.now,
      })
      .run()
    return db.select().from(AutomationFireAttemptTable).where(eq(AutomationFireAttemptTable.id, attemptID)).get()!
  }

  function settleAutomationFireAttemptReservedInTransaction(
    db: Database.TxOrDb,
    job: AutomationRow,
    now: number,
  ): void {
    if (!job.attempt_id) throw new Error(`Automation fire ${job.pending_fire_id ?? job.id} has no physical attempt`)
    const existing = db
      .select()
      .from(AutomationFireAttemptReceiptTable)
      .where(eq(AutomationFireAttemptReceiptTable.attempt_id, job.attempt_id))
      .get()
    if (existing) {
      if (existing.outcome !== "reserved") {
        throw new Error(`Automation fire attempt ${job.attempt_id} was already settled as ${existing.outcome}`)
      }
      return
    }
    db.insert(AutomationFireAttemptReceiptTable)
      .values({ attempt_id: job.attempt_id, outcome: "reserved", time_created: now })
      .run()
  }

  function automationTargetIdentity(target: ExecutionTarget): string {
    if (target.scope === "session") return `session:${target.sessionID}`
    if (target.scope === "project") return `project:${target.projectID}`
    return "global"
  }

  function automationTargetSessionID(target: ExecutionTarget, runID: string): string {
    return target.sessionID ?? deterministicAutomationID("ses", runID)
  }

  function findAutomationWake(
    jobID: string,
    fireID: string,
    target: ExecutionTarget,
  ): { sessionID: string; messageID: string } | undefined {
    const sessionID = automationTargetSessionID(
      target,
      deterministicAutomationID("atr", fireID, automationTargetIdentity(target)),
    )
    const messageID = deterministicAutomationID(
      "msg",
      deterministicAutomationID("atr", fireID, automationTargetIdentity(target)),
    )
    return findExactAutomationWake({ jobID, fireID, sessionID, messageID })
  }

  async function admitAutomationSessionWake<Receipt extends { activation: Promise<unknown> }>(
    session: Session.Info,
    runID: string | undefined,
    wake: (admission?: MissionExecutionWakeAdmission) => Receipt | Promise<Receipt>,
  ): Promise<Receipt> {
    if (session.kind !== "mission") return wake()
    if (!runID) throw new Error(`Mission Automation wake for Session ${session.id} has no exact run identity`)
    const run = Database.use((db) => db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get())
    if (!run?.mission_opened_event_id || run.mission_disposition !== null || run.mission_closure_event_id !== null) {
      throw new Error(`Automation run ${runID} has no exact Mission opened occurrence binding`)
    }
    await beforeMissionSessionAdmissionForTest?.()
    const mission = await requireMissionSession(session.id)
    return admitMissionExecutionWake({
      missionID: mission.missionID,
      sessionID: mission.id,
      wake: (admission) => {
        assertMissionSchedulerOccurrenceAdmission({
          sessionID: mission.id,
          openedEventID: run.mission_opened_event_id!,
          admissionOpenedEventID: admission.closureEventID,
        })
        return wake(admission)
      },
    })
  }

  async function resumeAutomationWake(
    existing: { sessionID: string; messageID: string },
    inactivityFence: SchedulerExecutionInactivityFence,
    runID: string,
  ): Promise<string> {
    Database.use((db) => {
      const row = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
      if (!row) throw new Error(`Automation Run ${runID} is missing`)
      assertAutomationRunProjectOwner(db, projectAutomationRunInTransaction(db, row), false)
    })
    const session = await Session.get(existing.sessionID)
    const receipt = await admitAutomationSessionWake(session, runID, (missionAdmission) =>
      SessionWake.resumePersistedWakeWithReceipt({
        sessionID: existing.sessionID,
        messageID: existing.messageID,
        directory: session.directory,
        signal: inactivityFence.signal,
        retryFailedReply: true,
        ownerPreflight: (db) => {
          const row = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
          if (!row) throw new Error(`Automation Run ${runID} is missing`)
          assertAutomationRunProjectOwner(db, projectAutomationRunInTransaction(db, row))
          missionAdmission?.ownerPreflight?.(db)
        },
        ownerLifecycle: missionAdmission?.ownerLifecycle,
      }),
    )
    await receipt.activation
    const completion = await inactivityFence.runDelegated("Session owner reply completion", () => receipt.completion)
    assertWakeCompleted(completion)
    return existing.sessionID
  }

  function operatorStoppedTarget(error: unknown, sessionID: string | null): boolean {
    return !!sessionID && isExecutionCancellationError(error) && isOperatorSessionStop(error.origin, sessionID)
  }

  function assertWakeCompleted(completion: SessionWake.WakeCompletion): void {
    if (completion.ok) return
    if (completion.cancellation) {
      throw new ExecutionCancellationError({
        source: "session_prompt", sessionID: completion.cancellation.targetSessionID,
        message: completion.error, origin: completion.cancellation,
      })
    }
    throw new Error(`Scheduled Automation Session wake failed: ${completion.error}`)
  }

  function findExactAutomationWake(input: {
    jobID: string
    fireID: string
    sessionID: string
    messageID: string
  }): { sessionID: string; messageID: string } | undefined {
    const row = Database.use((db) =>
      db
        .select({ id: MessageTable.id, sessionID: MessageTable.session_id })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.id, input.messageID),
            eq(MessageTable.session_id, input.sessionID),
            sql`json_extract(${MessageTable.data}, ${SessionWake.reasonJSONPath("source")}) = 'scheduler.automation'`,
            sql`json_extract(${MessageTable.data}, ${SessionWake.reasonJSONPath("jobID")}) = ${input.jobID}`,
            sql`json_extract(${MessageTable.data}, ${SessionWake.reasonJSONPath("fireID")}) = ${input.fireID}`,
          ),
        )
        .get(),
    )
    return row ? { sessionID: row.sessionID, messageID: row.id } : undefined
  }

  async function executionTargets(job: AutomationRow, fireID: string): Promise<ExecutionTarget[]> {
    const target = Database.use((db) =>
      targetForRevision(db, { revisionID: job.revision_id, scope: job.scope, sessionID: job.session_id }),
    )
    if (target.scope === "session") {
      const session = await Session.get(target.sessionId).catch((error) => {
        if (error instanceof NotFoundError) return undefined
        throw error
      })
      return session
        ? [
            {
              scope: "session",
              projectID: session.projectID,
              directory: session.directory,
              sessionID: session.id,
              generation: Database.use(
                (db) =>
                  db
                    .select({ generation: ProjectTable.generation })
                    .from(ProjectTable)
                    .where(eq(ProjectTable.id, session.projectID))
                    .get()?.generation,
              ),
            },
          ]
        : [{ scope: "session", projectID: null, sessionID: target.sessionId, disposition: "target_deleted" }]
    }
    if (target.scope === "global") {
      const runID = deterministicAutomationID("atr", fireID, "global")
      const reserved = Database.use((db) =>
        db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get(),
      )
      if (reserved && !reserved.target_project_generation)
        return [{ scope: "global", projectID: reserved.target_project_id }]
      const requestContract = { protocol: "automation-run-project-v1", revisionID: job.revision_id, fireID, runID }
      const allocation = reserved
        ? GlobalCreationAllocation.find({ kind: "automation_run", requestID: runID, requestContract })
        : GlobalCreationAllocation.reserve({
            kind: "automation_run",
            requestID: runID,
            requestContract,
            resolutionSeed: {},
          })
      if (!allocation) throw new Error(`Automation global Run ${runID} has no original Project allocation`)
      if (reserved) {
        const project = reserved.target_project_id
          ? Database.use((db) =>
              db.select().from(ProjectTable).where(eq(ProjectTable.id, reserved.target_project_id!)).get(),
            )
          : undefined
        return [
          {
            scope: "global",
            projectID: reserved.target_project_id,
            generation: reserved.target_project_generation ?? undefined,
            directory: project?.worktree,
            allocation,
          },
        ]
      }
      const created = await GlobalCreationAllocation.materializeProject(allocation)
      const project = Database.use((db) =>
        db.select().from(ProjectTable).where(eq(ProjectTable.id, created.project.id)).get(),
      )
      if (!project) throw new Error(`Automation global allocation ${allocation.id} lost its Project before reservation`)
      return [
        {
          scope: "global",
          projectID: project.id,
          generation: project.generation,
          directory: project.worktree,
          allocation,
        },
      ]
    }
    return target.projectIds.map((projectID) => {
      const project = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get())
      if (!project) return { scope: "project" as const, projectID, disposition: "target_deleted" as const }
      return { scope: "project" as const, projectID, generation: project.generation, directory: project.worktree }
    })
  }

  async function executePublicWake(
    job: AutomationRow,
    target: ExecutionTarget,
    fireID: string,
    runID: string,
    owner: string,
    signal: AbortSignal,
    inactivityFence: SchedulerExecutionInactivityFence,
  ): Promise<{ sessionID: string }> {
    const targetSessionID = automationTargetSessionID(target, runID)
    const readOwner = () =>
      Database.use((db) => {
        const row = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
        if (!row) throw new Error(`Automation Run ${runID} is missing`)
        return projectAutomationRunInTransaction(db, row)
      })
    Database.use((db) => assertAutomationRunProjectOwner(db, readOwner(), false))
    if (target.scope === "global") {
      let globalSession = await Session.get(targetSessionID).catch((error) => {
        if (error instanceof NotFoundError) return undefined
        throw error
      })
      if (!globalSession) {
        if (!target.allocation) throw new Error(`Global Automation Run ${runID} has no allocated Project`)
        try {
          const created = await requireGlobalConversationCreator()({
            experience: "chat",
            model: job.model_provider_id && job.model_id ? `${job.model_provider_id}/${job.model_id}` : undefined,
            sessionID: targetSessionID,
            creationAllocation: target.allocation,
          })
          globalSession = created.session
        } catch (error) {
          globalSession = await Session.get(targetSessionID).catch(() => {
            throw error
          })
        }
      }
      return await runInTargetProject({
        directory: globalSession.directory,
        fn: async () => {
          Database.use((db) => assertAutomationRunProjectOwner(db, readOwner()))
          return {
            sessionID: await wakeSession(job, fireID, globalSession.id, runID, runID, owner, signal, inactivityFence),
          }
        },
      })
    }
    if (!target.directory) throw new Error(`Automation target ${target.projectID ?? target.scope} has no directory`)
    return await runInTargetProject({
      directory: target.directory,
      fn: async () => {
        Database.use((db) => assertAutomationRunProjectOwner(db, readOwner()))
        if (target.scope === "session") {
          if (!target.sessionID) throw new Error(`Session automation ${job.id} has no session target`)
          return {
            sessionID: await wakeSession(job, fireID, target.sessionID, runID, runID, owner, signal, inactivityFence),
          }
        }
        if (job.execution_mode === "worktree") {
          const worktree = await Worktree.create({ name: `automation-${job.id}`, reuseIfValid: true })
          Worktree.assertReady(worktree)
          return await Instance.provide({
            directory: worktree.directory,
            fn: async () => {
              await ensureAutomationTargetSession(targetSessionID, job.name)
              return {
                sessionID: await wakeSession(
                  job,
                  fireID,
                  targetSessionID,
                  runID,
                  runID,
                  owner,
                  signal,
                  inactivityFence,
                ),
              }
            },
          })
        }
        await ensureAutomationTargetSession(targetSessionID, job.name)
        return {
          sessionID: await wakeSession(job, fireID, targetSessionID, runID, runID, owner, signal, inactivityFence),
        }
      },
    })
  }

  async function ensureAutomationTargetSession(sessionID: string, title: string): Promise<void> {
    const existing = await Session.getInProject({ sessionID, projectID: Instance.project.id }).catch((error) => {
      if (error instanceof NotFoundError) return undefined
      throw error
    })
    if (existing) return
    try {
      await createRightSidebarConversationSession("work", {
        id: sessionID,
        title,
      })
    } catch (error) {
      const converged = await Session.getInProject({ sessionID, projectID: Instance.project.id }).catch(() => undefined)
      if (!converged) throw error
    }
  }

  async function wakeSession(
    job: AutomationRow,
    fireID: string,
    sessionID: string,
    identityID: string,
    runID: string | undefined,
    owner: string,
    signal: AbortSignal,
    inactivityFence: SchedulerExecutionInactivityFence,
  ): Promise<string> {
    const scope = job.kind === "delay" ? "session" : job.scope
    if (!scope) throw new Error(`Automation ${job.id} has no execution scope`)
    const messageID = deterministicAutomationID("msg", identityID)
    const textPartID = deterministicAutomationID("prt", identityID)
    const session = await Session.get(sessionID)
    const receipt = await admitAutomationSessionWake(session, runID, (missionAdmission) =>
      (wakeSessionForTest ?? SessionWake.wakeWithReceipt)({
        sessionID,
        messageID,
        textPartID,
        signal,
        prompt: job.prompt,
        author: "orchestrator",
        agent: job.agent === "default" ? undefined : job.agent,
        model:
          job.model_provider_id && job.model_id
            ? { providerID: job.model_provider_id, modelID: job.model_id }
            : undefined,
        variant: job.reasoning_effort ?? undefined,
        surface: persistedSurface(job.surface),
        commitBundle: (message, parts) => {
          if (message.id !== messageID || !parts.some((part) => part.id === textPartID)) {
            throw new Error(`Automation ${job.id} wake materialized identities outside fire ${fireID}`)
          }
          fenceAutomationWakeCommit({ automationID: job.id, runID, owner, sessionID: message.sessionID })
        },
        preflightBundle: missionAdmission?.preflightBundle,
        ownerPreflight: (db) => {
          if (runID) {
            const row = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
            if (!row) throw new Error(`Automation Run ${runID} is missing`)
            assertAutomationRunProjectOwner(db, projectAutomationRunInTransaction(db, row))
          }
          missionAdmission?.ownerPreflight?.(db)
        },
        ownerLifecycle: missionAdmission?.ownerLifecycle,
        reason: {
          source: "scheduler.automation",
          jobID: job.id,
          jobName: job.name,
          fireID,
          scope,
          recurrence: job.recurrence,
        },
      }),
    )
    await receipt.activation
    const completion = await inactivityFence.runDelegated("Session owner reply completion", () => receipt.completion)
    assertWakeCompleted(completion)
    return receipt.sessionID
  }

  function fenceAutomationWakeCommit(input: {
    automationID: string
    runID?: string
    owner: string
    sessionID: string
  }): void {
    Database.use((db) => {
      const lease = currentControlLeaseInTransaction(db, "automation", input.automationID)
      if (!lease || lease.owner_occurrence_id !== input.owner || lease.expires_at <= Date.now()) {
        throw new AutomationRunningConflictError({
          message: `Automation ${input.automationID} lost its lease before wake Message commit`,
          automationID: input.automationID,
        })
      }
      if (!input.runID) return
      const persisted = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, input.runID)).get()
      const definition = persisted
        ? db
            .select({ definitionID: AutomationTable.definition_id })
            .from(AutomationTable)
            .where(eq(AutomationTable.id, persisted.automation_revision_id))
            .get()
        : undefined
      if (definition?.definitionID !== input.automationID)
        throw new AutomationRunningConflictError({
          message: `Automation run ${input.runID} belongs to another definition`,
          automationID: input.automationID,
        })
      const run = persisted ? projectAutomationRunInTransaction(db, persisted) : undefined
      if (run) assertAutomationRunProjectOwner(db, run)
      if (!run || run.outcome !== "running" || run.session_id !== input.sessionID) {
        throw new AutomationRunningConflictError({
          message: `Automation run ${input.runID} lost ownership before wake Message commit`,
          automationID: input.automationID,
        })
      }
    })
  }

  function assertAutomationRunProjectOwner(db: Database.TxOrDb, run: AutomationRunRow, requireInstance = true): void {
    assertSchedulerProjectOwner(
      db,
      { occurrenceID: run.id, projectID: run.project_id, generation: run.target_project_generation },
      requireInstance,
    )
    if (run.session_id) {
      const session = db
        .select({ projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, run.session_id))
        .get()
      if (session && session.projectID !== run.project_id)
        throw new Error(`Automation Run ${run.id} Session has another Project owner`)
    }
  }

  async function executeDelayedWake(
    job: AutomationRow,
    fireID: string,
    runID: string,
    owner: string,
    signal: AbortSignal,
    inactivityFence: SchedulerExecutionInactivityFence,
  ): Promise<{
    sessionID?: string
    taskID?: string
    wakeID?: string
    dispatchResult?: string
    dispatchError?: string
  }> {
    if (!job.project_id) throw new Error(`Delayed session wake ${job.id} has no project owner`)
    const session = job.session_id
      ? await Session.assertLineageInProject({ sessionID: job.session_id, projectID: job.project_id })
      : undefined
    if (!session) throw new Error(`Delayed session wake ${job.id} has no Session target`)
    const identityID = deterministicAutomationID("atr", fireID, `session:${session.id}`)
    const existing = findExactAutomationWake({
      jobID: job.id,
      fireID,
      sessionID: session.id,
      messageID: deterministicAutomationID("msg", identityID),
    })
    if (existing) return { sessionID: await resumeAutomationWake(existing, inactivityFence, runID) }
    const project = Database.use((db) =>
      db
        .select({ worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, job.project_id!))
        .get(),
    )
    if (!project) throw new NotFoundError({ message: `Delayed wake project not found: ${job.project_id}` })
    const sessionID = await runInTargetProject({
      directory: session.directory ?? project.worktree,
      fn: () => wakeSession(job, fireID, session.id, identityID, runID, owner, signal, inactivityFence),
    })
    return { sessionID }
  }

  async function runInTargetProject<R>(input: { directory: string; fn: () => R }): Promise<Awaited<R>> {
    const current = ProjectInstanceContext.tryUse()
    if (current && Filesystem.resolve(current.directory) === Filesystem.resolve(input.directory)) {
      return await input.fn()
    }
    return await runWithInitializedIndependentProject(input)
  }

  function persistedSurface(value: string | null) {
    if (!value) return undefined
    return PanelSurface.parse(value)
  }

  function renew(id: string, owner: string): boolean {
    return Database.immediateTransaction((db) => {
      const lease = currentControlLeaseInTransaction(db, "automation", id)
      if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= Date.now()) return false
      const frontier = currentAutomationFireFrontierInTransaction(db, id)
      if (!frontier) return false
      const expiresAt = renewControlLeaseInTransaction(db, {
        target: "automation",
        targetID: id,
        leaseID: lease.id,
        ownerOccurrenceID: owner,
        leaseMilliseconds: LEASE_MS,
      })
      deferAutomationFireFrontierInTransaction(db, {
        definitionID: id,
        fireID: frontier.fire_id,
        availableAt: expiresAt,
      })
      return true
    })
  }

  function createAutomationLeaseFence(automationID: string, owner: string, fireID: string) {
    const controller = new AbortController()
    const lose = (cause: unknown) => {
      if (controller.signal.aborted) return
      const reason =
        cause instanceof AutomationRunningConflictError || cause instanceof Error ? cause : new Error(String(cause))
      controller.abort(reason)
      log.warn("automation lease fence lost", {
        automationID,
        fireID,
        owner,
        error: reason.message,
      })
    }
    return {
      signal: controller.signal,
      renewOrAbort(): boolean {
        try {
          if (renew(automationID, owner)) return true
          lose(
            new AutomationRunningConflictError({
              message: `Automation ${automationID} lost its execution lease during fire ${fireID}`,
              automationID,
            }),
          )
        } catch (error) {
          lose(error)
        }
        return false
      },
    }
  }

  type LeaseRenewTimerFactory = (renew: () => boolean) => Disposable
  let leaseRenewTimerFactoryForTest: LeaseRenewTimerFactory | undefined
  let failurePersistenceHookForTest: ((phase: "before" | "after") => void | Promise<void>) | undefined

  function startLeaseRenewTimer(renew: () => boolean): Disposable {
    if (leaseRenewTimerFactoryForTest) return leaseRenewTimerFactoryForTest(renew)
    const timer = setInterval(() => {
      if (!renew()) clearInterval(timer)
    }, LEASE_RENEW_MS)
    timer.unref()
    return {
      [Symbol.dispose]() {
        clearInterval(timer)
      },
    }
  }

  function automationRetryAt(step: number, now: number): number {
    return now + Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(step, 30))
  }

  async function fail(job: AutomationRow, owner: string, err: unknown, executionStartedAt?: number): Promise<void> {
    await failurePersistenceHookForTest?.("before")
    const now = Date.now()
    const step = job.failure_count + 1
    const retryAt = step >= MAX_FIRE_ATTEMPTS ? null : automationRetryAt(step, now)
    const msg = err instanceof Error ? err.message : String(err)

    const finalized = Database.immediateTransaction((tx) => {
      const lease = currentControlLeaseInTransaction(tx, "automation", job.id)
      if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= now) return false
      const fire = job.pending_fire_id
        ? tx.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, job.pending_fire_id)).get()
        : undefined
      if (retryAt !== null && fire) {
        deferAutomationFireFrontierInTransaction(tx, {
          definitionID: job.id,
          fireID: fire.id,
          availableAt: retryAt,
        })
      } else if (job.kind === "recurring" && job.recurrence) {
        const latest = latestAutomationDefinitionInTransaction(tx, job.id)
        if (fire?.origin === "scheduled" && latest?.id === job.revision_id && latest.status === "active") {
          ensureScheduledAutomationFireFrontierInTransaction(tx, latest, Recurrence.nextRun(job.recurrence, now), now)
        } else if (fire && latest?.id === job.revision_id) {
          restoreScheduledAutomationFireFrontierInTransaction(tx, latest)
        }
      } else if (job.kind === "delay") {
        const latest = latestAutomationDefinitionInTransaction(tx, job.id)
        if (!latest || latest.id !== job.revision_id) {
          throw new AutomationRunningConflictError({
            message: `Automation ${job.id} definition changed before terminal attempt settlement`,
            automationID: job.id,
          })
        }
        appendAutomationTombstoneInTransaction(tx, latest, now)
      }
      appendAutomationFailureReceipts(tx, job, msg, retryAt, now, executionStartedAt)
      // The failure receipt owns the retry time; keeping the lease past it
      // would silently replace that retry time with the lease duration.
      releaseControlLeaseInTransaction(tx, {
        target: "automation",
        targetID: job.id,
        leaseID: lease.id,
        ownerOccurrenceID: owner,
        now,
      })
      if (job.kind === "recurring") publishAutomationExecutionChange(job.id)
      return true
    })

    if (finalized) {
      log.error("automation execution failed", {
        jobId: job.id,
        name: job.name,
        error: msg,
        ...(retryAt === null ? { exhausted: true } : { retryAt: new Date(retryAt).toISOString() }),
      })
    }
    await failurePersistenceHookForTest?.("after")
  }

  function appendAutomationFailureReceipts(
    db: Database.TxOrDb,
    job: AutomationRow,
    message: string,
    retryAt: number | null,
    now: number,
    executionStartedAt?: number,
  ): void {
    if (!job.attempt_id) throw new Error(`Automation ${job.id} failure has no physical fire attempt`)
    const attemptReceipt = db
      .select()
      .from(AutomationFireAttemptReceiptTable)
      .where(eq(AutomationFireAttemptReceiptTable.attempt_id, job.attempt_id))
      .get()
    if (!attemptReceipt) {
      db.insert(AutomationFireAttemptReceiptTable)
        .values({
          attempt_id: job.attempt_id,
          outcome: retryAt === null ? "failed" : "retry_wait",
          retry_at: retryAt,
          error: message,
          time_created: now,
        })
        .run()
      return
    }
    if (attemptReceipt.outcome !== "reserved") return
    if (!job.pending_fire_id) throw new Error(`Automation attempt ${job.attempt_id} has no Fire identity`)
    const projectedRuns = db
      .select()
      .from(AutomationRunTable)
      .where(eq(AutomationRunTable.fire_id, job.pending_fire_id))
      .all()
      .map((run) => projectAutomationRunInTransaction(db, run))
    const runs = projectedRuns.filter((run) => run.outcome === "running" || run.outcome === "retry_wait")
    if (runs.length === 0) {
      if (executionStartedAt !== undefined && projectedRuns.some((run) => run.started_at === executionStartedAt)) return
      throw new Error(`Reserved Automation attempt ${job.attempt_id} has no target occurrence to settle`)
    }
    for (const run of runs) {
      db.insert(AutomationRunReceiptTable)
        .values({
          id: Identifier.ascending("automation"),
          run_id: run.id,
          outcome: retryAt === null ? "failed" : "retry_wait",
          retry_at: retryAt,
          error: message,
          time_created: now,
        })
        .run()
    }
  }
}
