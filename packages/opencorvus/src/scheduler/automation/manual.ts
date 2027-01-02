import {
  type AutomationRunView,
  AutomationManualRunPendingError,
  AutomationManualRunReceiptUnavailableError,
  type AutomationFireHistoryView,
  AutomationRunningConflictError,
  assertAutomationRevision,
  publishAutomationExecutionChange,
} from "./contracts"
import { Database, NotFoundError, eq } from "@/storage/db"
import {
  latestAutomationDefinitionInTransaction,
  projectAutomationFireInTransaction,
  projectAutomationFrontierInTransaction,
  type AutomationRow,
} from "../automation-projection"
import { AutomationFireTable, AutomationTable } from "../automation.sql"
import { listRunsForAutomation, fireHistoryView, assertPublicAutomation } from "./views"
import { manualApiFireID } from "./manual-identity"
import { acquireExecutionPermit, type ScheduleToolCausation, runtimeState, log } from "./runtime-state"
import { executeWithRuntimeSettlement } from "./settlement"
import { execute } from "./execute"
import { Identifier } from "@/id/id"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { assertScheduledToolOccurrenceInTransaction, scheduledToolOccurrenceConflict } from "../tool-occurrence"
import { activeAutomationSessionExecutionInTransaction, claim } from "./claim"
import { currentControlLeaseInTransaction } from "@/engine/control-lease"
import { createProcessBoundLeaseOwnerOccurrenceID } from "@/engine/process-liveness"
import {
  currentAutomationFireFrontierInTransaction,
  publishAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import { executeDueFire } from "./poll"

/** An accepted Fire takes precedence over later edits. Otherwise pin the
 * observed revision before waiting for execution capacity. */
function readManualRun(id: string, fireID: string, expectedRevisionId?: string): { runs: AutomationRunView[] } | { revisionId: string } {
  const fire = Database.transaction((db) => {
    const stored = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, fireID)).get()
    if (!stored) {
      const current = latestAutomationDefinitionInTransaction(db, id)
      if (!current || current.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
      if (expectedRevisionId !== undefined) assertAutomationRevision(id, expectedRevisionId, current.id)
      return { revisionId: current.id }
    }
    const owner = db
      .select({ id: AutomationTable.definition_id, kind: AutomationTable.kind })
      .from(AutomationTable)
      .where(eq(AutomationTable.id, stored.automation_revision_id))
      .get()
    if (owner?.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
    if (owner?.id !== id || owner.kind !== "recurring" || stored.origin !== "manual_api") {
      throw new AutomationRunningConflictError({
        message: `Automation ${id} has conflicting ownership for manual Fire ${fireID}`,
        automationID: id,
        fireID,
      })
    }
    return projectAutomationFireInTransaction(db, stored)
  })
  if ("revisionId" in fire) return fire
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
  return { runs }
}

export async function runNow(
  id: string, requestID?: string, signal?: AbortSignal, expectedRevisionId?: string,
): Promise<AutomationRunView[]> {
  const fireID = manualApiFireID(id, requestID)
  const request = readManualRun(id, fireID, expectedRevisionId)
  if ("runs" in request) return request.runs
  const release = await acquireExecutionPermit(signal)
  let handedOff = false
  try {
    signal?.throwIfAborted()
    return await runNowWithExecutor(
      id,
      (job, owner, now) => {
        const execution = executeWithRuntimeSettlement(job, owner, now, execute, signal, release)
        handedOff = true
        return execution
      },
      fireID,
      request.revisionId,
    )
  } finally {
    if (!handedOff) release()
  }
}

export async function runNowFromTool(
  id: string,
  causation: ScheduleToolCausation,
  signal?: AbortSignal,
): Promise<AutomationFireHistoryView> {
  signal?.throwIfAborted()
  const fireID = Identifier.deterministic("automation", `automation-manual-fire-v1\0${causation.occurrence.toolPartID}`)
  const retry = Symbol("manual-automation-session-owner-observation-changed")
  const receipt = (() => {
    while (true) {
      signal?.throwIfAborted()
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
        const now = runtimeState.claimClockForTest?.() ?? Date.now()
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
          return fireHistoryView(projectAutomationFireInTransaction(db, existing))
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
        const lease = currentControlLeaseInTransaction(db, "automation", id)
        if (lease && lease.expires_at > now) {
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
        publishAutomationFireFrontierInTransaction(db, { definition, fire, availableAt: now })
        publishAutomationExecutionChange(id)
        return fireHistoryView(projectAutomationFireInTransaction(db, fire))
      })
      if (result === retry) continue
      return result
    }
  })()
  // Only the durable frontier owns delivery. A Tool may itself be holding the last permit.
  const frontier = Database.use((db) => currentAutomationFireFrontierInTransaction(db, id))
  if (frontier?.fire_id === fireID && frontier.available_at <= (runtimeState.claimClockForTest?.() ?? Date.now())) {
    void executeDueFire(id, fireID, signal).catch((error) => {
      if (!signal?.aborted || error instanceof AggregateError)
        log.error("manual Tool Fire execution failed", { id, fireID, error })
    })
  }
  return receipt
}

export async function runNowWithExecutor(
  id: string,
  executeFire: (job: AutomationRow, owner: string, now: number) => Promise<string>,
  fireID = manualApiFireID(id),
  expectedRevisionId?: string,
): Promise<AutomationRunView[]> {
  const request = readManualRun(id, fireID, expectedRevisionId)
  if ("runs" in request) return request.runs
  const automation = assertPublicAutomation(id)
  if (automation.pending_fire_id) {
    const accepted = readManualRun(id, fireID, request.revisionId)
    if ("runs" in accepted) return accepted.runs
    throw new AutomationRunningConflictError({
      message: `Automation ${id} already has unsettled fire ${automation.pending_fire_id}`,
      automationID: id,
    })
  }
  const owner = createProcessBoundLeaseOwnerOccurrenceID()
  const row = claim(id, owner, true, fireID, undefined, request.revisionId)
  if (!row) {
    const accepted = readManualRun(id, fireID, request.revisionId)
    if ("runs" in accepted) return accepted.runs
    throw new AutomationRunningConflictError({
      message: `Automation ${id} is already running`,
      automationID: id,
    })
  }
  const executedFireID = await executeFire(row, owner, row.claimedAt)
  if (executedFireID !== fireID) throw new Error(`Automation ${id} settled a different Fire ${executedFireID}`)
  const receipt = readManualRun(id, fireID)
  if ("runs" in receipt) return receipt.runs
  throw new Error(`Automation ${id} lost its accepted Fire ${fireID}`)
}
