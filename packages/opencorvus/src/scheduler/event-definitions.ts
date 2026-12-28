import { Instance } from "@/project/instance"
import { Database, NotFoundError, and, eq, sql } from "@/storage/db"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure-facts"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { Wildcard } from "@/util/wildcard"
import { Identifier } from "@/id/id"
import { EventJobDefinitionTombstoneTable, EventJobTable } from "./event.sql"
import {
  completedOneShotEventDefinitionIDsInTransaction,
  currentEventDefinitionPageInTransaction,
  projectEventJobInTransaction,
} from "./event-projection"
import { assertScheduledToolOccurrenceInTransaction, scheduledToolOccurrenceConflict } from "./tool-occurrence"
import { assertSchedulerProjectOwner } from "./project-owner"
import {
  type Match,
  type EventEnvelope,
  type EventJob,
  type ScheduleToolCausation,
  type EventJobView,
  type CreateEventJobInput,
  type UpdateEventJobInput,
} from "./event-contracts"

function latestEventDefinitionInTransaction(db: Database.TxOrDb, definitionID: string) {
  const row = db
    .select()
    .from(EventJobTable)
    .where(eq(EventJobTable.definition_id, definitionID))
    .orderBy(sql`${EventJobTable.revision} DESC`, sql`${EventJobTable.id} DESC`)
    .get()
  const tombstone = db
    .select()
    .from(EventJobDefinitionTombstoneTable)
    .where(eq(EventJobDefinitionTombstoneTable.definition_id, definitionID))
    .orderBy(sql`${EventJobDefinitionTombstoneTable.revision} DESC`, sql`${EventJobDefinitionTombstoneTable.id} DESC`)
    .get()
  return row && (!tombstone || row.revision > tombstone.revision) ? row : undefined
}

function appendEventDefinitionTombstoneInTransaction(
  db: Database.TxOrDb,
  row: typeof EventJobTable.$inferSelect,
  now: number,
  causation?: ScheduleToolCausation,
) {
  db.insert(EventJobDefinitionTombstoneTable)
    .values({
      id: causation
        ? Identifier.deterministic("event_job", `event-job-tombstone-v1\0${causation.occurrence.toolPartID}`)
        : Identifier.ascending("event_job"),
      definition_id: row.definition_id,
      revision: row.revision + 1,
      tool_part_id: causation?.occurrence.toolPartID,
      tool_input_digest: causation?.inputDigest,
      time_created: now,
    })
    .run()
}

export function retireProjectEventsInTransaction(db: Database.TxOrDb, projectID: string, now: number) {
  let afterDefinitionID: string | undefined
  while (true) {
    const page = currentEventDefinitionPageInTransaction(db, { projectID, afterDefinitionID })
    for (const row of page.rows) appendEventDefinitionTombstoneInTransaction(db, row, now)
    if (!page.hasMore) return
    afterDefinitionID = page.rows.at(-1)!.definition_id
  }
}

function eventJobViewInTransaction(
  db: Database.TxOrDb,
  row: typeof EventJobTable.$inferSelect,
  now: number,
): EventJobView {
  const j = projectEventJobInTransaction(db, row, now)
  return {
    id: j.id,
    name: j.name,
    eventType: j.event_type,
    match: j.match_json ?? {},
    prompt: j.prompt,
    sessionId: j.session_id ?? null,
    enabled: j.enabled,
    oneShot: j.one_shot,
    cooldownMs: j.cooldown_ms,
    lastRun: j.last_run,
    lastEvent: j.last_event ?? null,
    failureCount: j.failure_count,
    lastError: j.last_error ?? null,
  }
}

export function list(projectID: string): EventJobView[] {
  return Database.readSnapshot((db) => {
    const now = Date.now()
    const selected: EventJobView[] = []
    let afterDefinitionID: string | undefined
    while (true) {
      const page = currentEventDefinitionPageInTransaction(db, { projectID, afterDefinitionID })
      for (const row of page.rows) selected.push(eventJobViewInTransaction(db, row, now))
      if (!page.hasMore) break
      afterDefinitionID = page.rows.at(-1)?.definition_id
      if (!afterDefinitionID) throw new Error("Event definition page has no cursor")
    }
    return selected
  })
}

export const EventJobValidationError = NamedError.create(
  "EventJobValidationError",
  z.object({
    path: z.string(),
    message: z.string(),
  }),
)

async function assertSessionInProject(input: { sessionId?: string; projectId: string }): Promise<string | undefined> {
  if (input.sessionId === undefined) return undefined
  const sessionId = input.sessionId.trim()
  if (!sessionId) {
    throw new EventJobValidationError({
      path: "sessionId",
      message: "Event job sessionId must be non-empty when provided",
    })
  }
  if (!Identifier.schema("session").safeParse(sessionId).success) {
    throw new EventJobValidationError({
      path: "sessionId",
      message: `Event job sessionId is not a valid session identifier: ${input.sessionId}`,
    })
  }
  await Session.assertLineageInProject({ sessionID: sessionId, projectID: input.projectId })
  Database.readSnapshot((db) => {
    const session = db
      .select({ kind: SessionTable.kind })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionId))
      .get()
    if (session?.kind === "mission" && !currentMissionExecutionClosureInTransaction(db, sessionId)) {
      throw new EventJobValidationError({
        path: "sessionId",
        message: "Mission draft must be started before subscribing events against its session",
      })
    }
  })
  return sessionId
}

export function definitionReceiptInTransaction(row: typeof EventJobTable.$inferSelect) {
  return {
    id: row.definition_id,
    sessionId: row.session_id,
    name: row.name,
    eventType: row.event_type,
    oneShot: row.one_shot,
    cooldownMs: row.cooldown_ms,
    match: row.match_json ?? {},
  }
}

export function deletionReceiptInTransaction(
  db: Database.TxOrDb,
  tombstone: typeof EventJobDefinitionTombstoneTable.$inferSelect,
) {
  const definition = db
    .select()
    .from(EventJobTable)
    .where(
      and(
        eq(EventJobTable.definition_id, tombstone.definition_id),
        eq(EventJobTable.revision, tombstone.revision - 1),
      ),
    )
    .get()
  if (!definition) throw new Error(`Event tombstone ${tombstone.id} has no terminated definition`)
  return { id: definition.definition_id, name: definition.name, projectID: definition.project_id }
}

export async function create(input: CreateEventJobInput): Promise<EventJobView> {
  const definition = await prepareEventJob(input, Identifier.ascending("event_job"))
  return Database.immediateTransaction((db) => {
    const row = createEventJobInTransaction(db, definition)
    return eventJobViewInTransaction(db, row, Date.now())
  })
}

export async function createFromTool(
  input: CreateEventJobInput,
  causation: ScheduleToolCausation,
): Promise<ReturnType<typeof definitionReceiptInTransaction>> {
  const id = Identifier.deterministic("event_job", `event-job-definition-v1\0${causation.occurrence.toolPartID}`)
  const readAccepted = (db: Database.TxOrDb) => {
    const existing = db
      .select()
      .from(EventJobTable)
      .where(eq(EventJobTable.tool_part_id, causation.occurrence.toolPartID))
      .get()
    assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, existing ? "read" : "register")
    if (existing && (existing.id !== id || existing.tool_input_digest !== causation.inputDigest)) {
      throw scheduledToolOccurrenceConflict(causation.occurrence, "changed its Event create input")
    }
    return existing
  }
  const replay = Database.immediateTransaction(readAccepted)
  if (replay) return definitionReceiptInTransaction(replay)
  const definition = await prepareEventJob(input, id, causation)
  return Database.immediateTransaction((db) => {
    const row = createEventJobInTransaction(db, definition, readAccepted)
    return definitionReceiptInTransaction(row)
  })
}

async function prepareEventJob(
  input: CreateEventJobInput,
  id: string,
  causation?: ScheduleToolCausation,
): Promise<typeof EventJobTable.$inferInsert> {
  const normalizedName = input.name.trim()
  if (!normalizedName) {
    throw new EventJobValidationError({ path: "name", message: "Event job name must be non-empty" })
  }
  const normalizedEventType = input.eventType.trim()
  if (!normalizedEventType) {
    throw new EventJobValidationError({ path: "eventType", message: "Event type must be non-empty" })
  }
  if (!input.prompt.trim()) {
    throw new EventJobValidationError({ path: "prompt", message: "Event job prompt must be non-empty" })
  }
  validateMatchPaths(input.match)
  const normalizedSessionId = await assertSessionInProject({ sessionId: input.sessionId, projectId: input.projectId })
  return {
    id,
    definition_id: id,
    revision: 1,
    project_id: input.projectId,
    session_id: normalizedSessionId ?? null,
    name: normalizedName,
    event_type: normalizedEventType,
    match_json: input.match,
    prompt: input.prompt,
    enabled: input.enabled ?? true,
    one_shot: input.oneShot ?? false,
    cooldown_ms: input.cooldownMs ?? 0,
    tool_part_id: causation?.occurrence.toolPartID,
    tool_input_digest: causation?.inputDigest,
  }
}

function createEventJobInTransaction(
  db: Database.TxOrDb,
  definition: typeof EventJobTable.$inferInsert,
  readAccepted?: (db: Database.TxOrDb) => typeof EventJobTable.$inferSelect | undefined,
) {
  assertSchedulerProjectOwner(db, {
    occurrenceID: definition.id,
    projectID: definition.project_id,
    generation: Instance.projectGeneration,
  })
  // A concurrent tool call may have committed while session validation was awaiting the project.
  const accepted = readAccepted?.(db)
  if (accepted) return accepted
  return db.insert(EventJobTable).values(definition).returning().get()
}

export function setEnabled({ projectId, id, enabled }: UpdateEventJobInput): EventJobView {
  return Database.immediateTransaction((db) => {
    assertSchedulerProjectOwner(db, { occurrenceID: id, projectID: projectId, generation: Instance.projectGeneration })
    const row = latestEventDefinitionInTransaction(db, id)
    if (!row || row.project_id !== projectId) throw new NotFoundError({ message: `Event task not found: ${id}` })

    const completed = completedOneShotEventDefinitionIDsInTransaction(db, [row]).has(id)
    if (completed && enabled) {
      throw new EventJobValidationError({ path: "enabled", message: "A completed one-shot event task cannot be resumed" })
    }
    const now = Date.now()
    if (completed || row.enabled === enabled) return eventJobViewInTransaction(db, row, now)

    // Accepted fires and the tool receipt stay bound to their original revision.
    const revision = db
      .insert(EventJobTable)
      .values({
        ...row,
        id: Identifier.ascending("event_job"),
        revision: row.revision + 1,
        enabled,
        time_created: now,
        tool_part_id: null,
        tool_input_digest: null,
      })
      .returning()
      .get()
    return eventJobViewInTransaction(db, revision, now)
  })
}

export function remove(id: string, projectID: string): boolean {
  return removeEventJob(id, projectID)
}

export function removeFromTool(
  id: string,
  projectID: string,
  causation: ScheduleToolCausation,
): { id: string; name: string } | undefined {
  return Database.immediateTransaction((db) => {
    const replay = db
      .select()
      .from(EventJobDefinitionTombstoneTable)
      .where(eq(EventJobDefinitionTombstoneTable.tool_part_id, causation.occurrence.toolPartID))
      .get()
    assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, replay ? "read" : "register")
    if (replay) {
      if (replay.definition_id !== id || replay.tool_input_digest !== causation.inputDigest) {
        throw scheduledToolOccurrenceConflict(causation.occurrence, "changed its Event cancel input")
      }
      const receipt = deletionReceiptInTransaction(db, replay)
      if (receipt.projectID !== projectID) throw new Error(`Cancelled Event task ${id} lost its project identity`)
      return { id: receipt.id, name: receipt.name }
    }
    const row = latestEventDefinitionInTransaction(db, id)
    if (!row || row.project_id !== projectID) return undefined
    appendEventDefinitionTombstoneInTransaction(db, row, Date.now(), causation)
    return { id, name: row.name }
  })
}

function removeEventJob(id: string, projectID: string): boolean {
  return Database.immediateTransaction((db) => {
    assertSchedulerProjectOwner(db, { occurrenceID: id, projectID, generation: Instance.projectGeneration })
    const row = latestEventDefinitionInTransaction(db, id)
    if (!row || row.project_id !== projectID) return false
    appendEventDefinitionTombstoneInTransaction(db, row, Date.now())
    return true
  })
}

export function* matchingDefinitions(db: Database.TxOrDb, event: EventEnvelope) {
  let afterDefinitionID: string | undefined
  while (true) {
    const page = currentEventDefinitionPageInTransaction(db, { projectID: Instance.project.id, afterDefinitionID })
    const completed = completedOneShotEventDefinitionIDsInTransaction(db, page.rows)
    const matches = page.rows.filter(job => job.enabled && !completed.has(job.definition_id)
      && Wildcard.match(event.type, job.event_type) && ok(event, job.match_json ?? {}))
    if (matches.length) yield matches
    if (!page.hasMore) return
    afterDefinitionID = page.rows.at(-1)?.definition_id
    if (!afterDefinitionID) throw new Error("Event definition page has no cursor")
  }
}

export function ready(job: EventJob, now: number) {
  if (job.last_run === null) return true
  return now - job.last_run >= job.cooldown_ms
}

export function validateMatchPaths(match: Match | undefined): void {
  if (!match) return
  for (const key of Object.keys(match)) {
    const segments = key.split(".")
    if (
      !key ||
      key !== key.trim() ||
      segments.some((segment) => segment.length === 0 || segment !== segment.trim())
    ) {
      throw new EventJobValidationError({
        path: key ? `match.${key}` : "match",
        message: `Event match path "${key}" must be dot-separated non-empty segments`,
      })
    }
  }
}

function ok(event: EventEnvelope, match: Match) {
  for (const [key, value] of Object.entries(match)) {
    const got = pick({ type: event.type, properties: event.properties }, key)
    if (got !== value) return false
  }
  return true
}

function pick(input: unknown, key: string): unknown {
  if (!key) return undefined
  const parts = key.split(".")
  if (parts.some((part) => part.length === 0)) return undefined
  let current: unknown = input
  for (const part of parts) {
    if (!current || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

export function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}
