import { objectInput, recoveryOccurrence, type RecoveredToolResult } from "./tool-recovery-input"
import { Instance } from "@/project/instance"
import type { Message } from "@/session/message"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { AutomationTable, AutomationDefinitionTombstoneTable, AutomationFireTable } from "./automation.sql"
import { EventJobDefinitionTombstoneTable, EventJobTable } from "./event.sql"
import {
  assertScheduledToolOccurrenceInTransaction,
  scheduledToolInputDigest,
  scheduledToolOccurrenceConflict,
} from "./tool-occurrence"

export async function recoverSchedule(
  part: Message.ToolPart,
  signal?: AbortSignal,
): Promise<RecoveredToolResult | undefined> {
  const { AutomationService } = await import("./automation-service")
  const { EventService } = await import("./event-service")
  const {
    executeScheduleToolInput,
    normalizeScheduleToolInputForDigest,
    formatScheduleDefinitionResult,
    formatScheduleDeletionResult,
    formatScheduleEventCreationResult,
    formatScheduleEventCancellationResult,
  } = await import("./schedule-operation")
  const occurrence = recoveryOccurrence(part, "schedule")
  const recovered = Database.immediateTransaction((db) => {
    assertScheduledToolOccurrenceInTransaction(db, occurrence, "read")
    const facts = {
      definition: db.select().from(AutomationTable).where(eq(AutomationTable.tool_part_id, part.id)).get(),
      tombstone: db
        .select()
        .from(AutomationDefinitionTombstoneTable)
        .where(eq(AutomationDefinitionTombstoneTable.tool_part_id, part.id))
        .get(),
      fire: db.select().from(AutomationFireTable).where(eq(AutomationFireTable.tool_part_id, part.id)).get(),
      eventDefinition: db.select().from(EventJobTable).where(eq(EventJobTable.tool_part_id, part.id)).get(),
      eventTombstone: db
        .select()
        .from(EventJobDefinitionTombstoneTable)
        .where(eq(EventJobDefinitionTombstoneTable.tool_part_id, part.id))
        .get(),
    }
    const count = Object.values(facts).filter(Boolean).length
    if (count === 0) return undefined
    if (count !== 1) throw scheduledToolOccurrenceConflict(occurrence, `owns ${count} domain facts`)
    let input: Record<string, unknown>
    try {
      input = normalizeScheduleToolInputForDigest(objectInput(part))
    } catch {
      throw scheduledToolOccurrenceConflict(occurrence, "has invalid persisted scheduling input")
    }
    const digest =
      facts.definition?.tool_input_digest ??
      facts.tombstone?.tool_input_digest ??
      facts.fire?.input_digest ??
      facts.eventDefinition?.tool_input_digest ??
      facts.eventTombstone?.tool_input_digest
    if (digest !== scheduledToolInputDigest("schedule", input)) {
      throw scheduledToolOccurrenceConflict(occurrence, `does not match its persisted ${input.action} request`)
    }
    if (facts.definition) {
      const action = input.action
      if (facts.definition.kind !== "recurring" || !facts.definition.recurrence) {
        throw scheduledToolOccurrenceConflict(occurrence, "owns a non-recurring Automation definition")
      }
      if (action !== "create" && action !== "update" && action !== "pause" && action !== "resume") {
        throw scheduledToolOccurrenceConflict(occurrence, "has an action inconsistent with its Automation definition")
      }
      if (action !== "create" && input.automationId !== facts.definition.definition_id) {
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Automation definition identity")
      }
      if (
        action === "create" &&
        facts.definition.definition_id !==
          Identifier.deterministic("automation", `automation-definition-v1\0${occurrence.toolPartID}`)
      ) {
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Automation creation identity")
      }
      return {
        kind: "receipt" as const,
        result: formatScheduleDefinitionResult(
          action,
          AutomationService.definitionReceiptInTransaction(db, facts.definition),
        ),
      }
    }
    if (facts.tombstone) {
      if (input.action !== "delete" || input.automationId !== facts.tombstone.definition_id) {
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Automation deletion identity")
      }
      return {
        kind: "receipt" as const,
        result: formatScheduleDeletionResult(AutomationService.deletionReceiptInTransaction(db, facts.tombstone)),
      }
    }
    if (facts.eventDefinition) {
      if (input.action !== "create_event")
        throw scheduledToolOccurrenceConflict(occurrence, "has an action inconsistent with its Event definition")
      if (
        facts.eventDefinition.id !==
        Identifier.deterministic("event_job", `event-job-definition-v1\0${occurrence.toolPartID}`)
      ) {
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Event creation identity")
      }
      return {
        kind: "receipt" as const,
        result: formatScheduleEventCreationResult(EventService.definitionReceiptInTransaction(facts.eventDefinition)),
      }
    }
    if (facts.eventTombstone) {
      if (input.action !== "cancel_event" || input.jobId !== facts.eventTombstone.definition_id) {
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Event deletion identity")
      }
      const deleted = EventService.deletionReceiptInTransaction(db, facts.eventTombstone)
      if (deleted.projectID !== Instance.project.id)
        throw scheduledToolOccurrenceConflict(occurrence, "changed its Event project identity")
      return { kind: "receipt" as const, result: formatScheduleEventCancellationResult(deleted) }
    }
    if (input.action !== "run" || typeof input.automationId !== "string") {
      throw scheduledToolOccurrenceConflict(occurrence, "has an action inconsistent with its manual Fire")
    }
    return { kind: "run" as const, input: { action: "run" as const, automationId: input.automationId } }
  })
  if (!recovered) return undefined
  if (recovered.kind === "receipt") return recovered.result
  return executeScheduleToolInput(recovered.input, {
    sessionID: part.sessionID,
    projectID: Instance.project.id,
    signal,
    occurrence,
  })
}
