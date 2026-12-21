import { scheduleExecution } from "@/application/execution"
import { recoveryOccurrence, type RecoveredToolResult } from "./tool-recovery-input"
import { EngineTaskWaitRegistrationTable } from "@/engine/engine.sql"
import { Instance } from "@/project/instance"
import type { Message } from "@/session/message"
import { Database, eq } from "@/storage/db"
import { WaitToolParameters } from "@/tool/wait-contract"
import { AutomationTable } from "./automation.sql"
import {
  assertScheduledToolOccurrenceInTransaction,
  scheduledToolInputDigest,
  scheduledToolOccurrenceConflict,
} from "./tool-occurrence"

async function recoverWait(part: Message.ToolPart): Promise<RecoveredToolResult | undefined> {
  const occurrence = recoveryOccurrence(part, "wait")
  const facts = Database.transaction((db) => {
    assertScheduledToolOccurrenceInTransaction(db, occurrence, "read")
    const task = db
      .select()
      .from(EngineTaskWaitRegistrationTable)
      .where(eq(EngineTaskWaitRegistrationTable.tool_part_id, part.id))
      .get()
    const session = db.select().from(AutomationTable).where(eq(AutomationTable.tool_part_id, part.id)).get()
    return { task, session }
  })
  if (facts.task && facts.session) {
    throw scheduledToolOccurrenceConflict(occurrence, "owns multiple scheduling facts")
  }
  const owner = facts.task ?? facts.session
  if (!owner) return
  if (owner.project_id !== Instance.project.id) {
    throw scheduledToolOccurrenceConflict(occurrence, "belongs to a different Project")
  }
  const parsed = WaitToolParameters.safeParse(part.state.input)
  if (!parsed.success) throw scheduledToolOccurrenceConflict(occurrence, "has invalid persisted wait input")
  const { duration_ms: requestedMs, reason } = parsed.data
  const { completedWaitToolResult, sessionWaitPrompt } = await import("@/tool/wait-result")
  if ("creator_ingress_id" in owner) {
    const digest = scheduledToolInputDigest("wait", {
      taskID: owner.task_id,
      executionEpoch: owner.execution_epoch,
      durationMs: requestedMs,
      reason,
    })
    if (owner.input_digest !== digest || owner.reason !== reason) {
      throw scheduledToolOccurrenceConflict(occurrence, "does not match its native Task wait fact")
    }
    return completedWaitToolResult({ jobID: owner.id, nextRun: owner.due_at, requestedMs, reason, mode: "task" })
  }
  if (owner.kind !== "delay" || owner.due_at === null) {
    throw scheduledToolOccurrenceConflict(occurrence, "owns a non-delay Automation")
  }
  const digest = scheduledToolInputDigest("wait", {
    sessionID: part.sessionID,
    durationMs: requestedMs,
    prompt: sessionWaitPrompt(requestedMs, reason),
    surface: owner.surface ?? null,
  })
  if (owner.tool_input_digest !== digest || owner.session_id !== part.sessionID) {
    throw scheduledToolOccurrenceConflict(occurrence, "does not match its Session delay fact")
  }
  return completedWaitToolResult({
    jobID: owner.definition_id,
    nextRun: owner.due_at,
    requestedMs,
    reason,
    mode: "session",
  })
}

export async function recoverScheduledToolPart(
  part: Message.ToolPart,
  signal?: AbortSignal,
): Promise<RecoveredToolResult | undefined> {
  if (part.tool === "wait") return recoverWait(part)
  if (part.tool === "schedule") return scheduleExecution.get().recover(part, signal)
  return undefined
}
