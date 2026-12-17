import { Identifier } from "@/id/id"
import { PanelSurface } from "@/panel/capability"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { AutomationTable } from "./automation.sql"
import { ensureScheduledAutomationFireFrontierInTransaction } from "./automation-fire-frontier"
import {
  assertScheduledToolOccurrenceInTransaction,
  scheduledToolOccurrenceConflict,
  scheduledToolInputDigest,
  type ScheduledToolOccurrence,
} from "./tool-occurrence"

export type CreateDelayedSessionWakeInput = {
  name: string
  prompt: string
  projectId: string
  sessionId: string
  durationMs: number
  surface?: string
  occurrence: Omit<ScheduledToolOccurrence, "toolName">
}

function assertDuration(durationMs: number, now: number): number {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error(`Invalid delay duration: ${durationMs}`)
  }
  const nextRun = now + durationMs
  if (!Number.isSafeInteger(nextRun)) {
    throw new Error(`Invalid delay duration: ${durationMs}`)
  }
  return nextRun
}

export async function createDelayedSessionWake(input: CreateDelayedSessionWakeInput): Promise<{
  id: string
  name: string
  nextRun: number
}> {
  const nextRun = assertDuration(input.durationMs, Date.now())
  const occurrence = { ...input.occurrence, toolName: "wait" as const }
  if (occurrence.sessionID !== input.sessionId) {
    throw scheduledToolOccurrenceConflict(occurrence, "targets a different Session")
  }
  const id = Identifier.deterministic("automation", `session-wait-v1\0${input.occurrence.toolPartID}`)
  const digest = scheduledToolInputDigest("wait", {
    sessionID: input.sessionId,
    durationMs: input.durationMs,
    prompt: input.prompt,
    surface: input.surface ?? null,
  })
  const row = Database.immediateTransaction((db) => {
    const existing = db.select().from(AutomationTable).where(eq(AutomationTable.tool_part_id, occurrence.toolPartID)).get()
    assertScheduledToolOccurrenceInTransaction(db, occurrence, existing ? "read" : "register")
    if (existing) {
      if (
        existing.id !== id ||
        existing.project_id !== input.projectId ||
        existing.session_id !== input.sessionId ||
        existing.tool_input_digest !== digest ||
        existing.kind !== "delay"
      ) {
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Session wait input")
      }
      return existing
    }
    Session.lineageInProjectInTransaction(db, { sessionID: input.sessionId, projectID: input.projectId })
    const inserted = db
      .insert(AutomationTable)
      .values({
        id,
        definition_id: id,
        revision: 1,
        project_id: input.projectId,
        session_id: input.sessionId,
        name: input.name,
        kind: "delay",
        surface: input.surface ? PanelSurface.parse(input.surface) : undefined,
        prompt: input.prompt,
        status: "active",
        due_at: nextRun,
        tool_part_id: input.occurrence.toolPartID,
        tool_input_digest: digest,
      })
      .returning()
      .get()
    ensureScheduledAutomationFireFrontierInTransaction(db, inserted, inserted.due_at!, inserted.time_created)
    return inserted
  })
  return { id, name: row.name, nextRun: row.due_at! }
}
