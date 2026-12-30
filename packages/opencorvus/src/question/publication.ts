import { BusEvent } from "@/bus/bus-event"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { Database, and, eq, sql } from "@/storage/db"
import { inArray, notExists } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { MessageTable, SessionTable, ToolPartOutcomeTable, ToolPartRequestTable, localAssistantSql } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import z from "zod"
import { InteractionUserInput } from "@/memory/interaction-user-input"
import { Request, Answer } from "./types"
export const Event = {
  Asked: BusEvent.define("question.asked", Request),
  Replied: BusEvent.define(
    "question.replied",
    z.object({
      sessionID: z.string(),
      requestID: z.string(),
      answers: z.array(Answer),
      timeResolved: z.number().int().positive(),
      automatic: z.boolean().optional(),
      userInput: InteractionUserInput.optional(),
    }),
  ),
  Rejected: BusEvent.define(
    "question.rejected",
    z.object({
      sessionID: z.string(),
      requestID: z.string(),
      origin: z.literal("operator"),
      timeResolved: z.number().int().positive(),
      userInput: InteractionUserInput.optional(),
    }),
  ),
  Expired: BusEvent.define(
    "question.expired",
    z.object({
      sessionID: z.string(),
      requestID: z.string(),
      origin: z.literal("deadline"),
      timeExpires: z.number().int().positive(),
      timeResolved: z.number().int().positive(),
    }),
  ),
  Abandoned: BusEvent.define(
    "question.abandoned",
    z.object({
      sessionID: z.string(),
      requestID: z.string(),
      origin: z.literal("infrastructure"),
      timeResolved: z.number().int().positive(),
    }),
  ),
}

export type TerminalPublication =
  | { type: "question.replied"; occurrenceID: string; properties: z.output<typeof Event.Replied.properties> }
  | { type: "question.rejected"; occurrenceID: string; properties: z.output<typeof Event.Rejected.properties> }
  | { type: "question.expired"; occurrenceID: string; properties: z.output<typeof Event.Expired.properties> }
  | { type: "question.abandoned"; occurrenceID: string; properties: z.output<typeof Event.Abandoned.properties> }

export type PublicationFacts = { request: Request; askedOccurrenceID: string; terminal?: TerminalPublication }

/** Original publication identities for this exact admitted Session set. */
export function publicationHistory(input: { projectID: string; sessionIDs: readonly string[] }): PublicationFacts[] {
  return publishedQuestions(input).map(({ facts }) => facts)
}

const terminalTypes = [Event.Replied.type, Event.Rejected.type, Event.Expired.type, Event.Abandoned.type]
const resumableTerminalTypes = [Event.Replied.type, Event.Rejected.type, Event.Expired.type]

function recoverableToolQuestionOwnerSql() {
  return and(
    sessionNotDeletedSql(SessionTable.id),
    sql`${SessionTable.time_archived} IS NULL`,
    sql`(
      ${SessionTable.kind} != 'mission'
      OR (
        COALESCE((
          SELECT closure_event.type
          FROM protocol_event AS closure_event
          WHERE closure_event.aggregate_type = 'session'
            AND closure_event.aggregate_id = ${SessionTable.id}
            AND closure_event.type IN (
              'mission.execution.opened',
              'mission.execution.closing',
              'mission.execution.closed'
            )
          ORDER BY closure_event.seq DESC, closure_event.id DESC
          LIMIT 1
        ), '') = 'mission.execution.opened'
        AND NOT EXISTS (
          SELECT 1
          FROM protocol_event AS delete_request
          WHERE delete_request.aggregate_type = 'session'
            AND delete_request.aggregate_id = ${SessionTable.id}
            AND delete_request.type = 'mission.retention.delete_requested'
            AND NOT EXISTS (
              SELECT 1 FROM protocol_event AS delete_receipt
              WHERE delete_receipt.aggregate_type = 'stream'
                AND delete_receipt.aggregate_id = delete_request.correlation_id
                AND delete_receipt.type = 'mission.retention.cleanup_completed'
                AND delete_receipt.causation_id = delete_request.id
            )
        )
      )
    )`,
    sql`NOT EXISTS (
      WITH RECURSIVE task_sessions(id, project_id, task_id) AS (
        SELECT session_id, project_id, id FROM engine_task WHERE session_id IS NOT NULL
        UNION
        SELECT s.id, ts.project_id, ts.task_id
        FROM task_sessions ts
        JOIN session s ON s.parent_id = ts.id AND s.project_id = ts.project_id
      )
      SELECT 1
      FROM task_sessions ts
      JOIN engine_task t ON t.id = ts.task_id AND t.project_id = ts.project_id
      WHERE ts.project_id = ${SessionTable.project_id}
        AND ts.id = ${SessionTable.id}
        AND (
          t.time_archived IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM protocol_event AS deleted_task
            WHERE deleted_task.aggregate_type = 'task'
              AND deleted_task.aggregate_id = t.id
              AND deleted_task.type = 'task.deleted'
          )
          OR EXISTS (
            SELECT 1 FROM protocol_event AS stop_req
            WHERE stop_req.aggregate_type = 'task'
              AND stop_req.aggregate_id = t.id
              AND stop_req.project_id = t.project_id
              AND stop_req.type = 'task.stop.requested'
              AND NOT EXISTS (
                SELECT 1 FROM protocol_event AS stop_settled
                WHERE stop_settled.aggregate_type = 'task'
                  AND stop_settled.aggregate_id = t.id
                  AND stop_settled.type = 'task.stop.settled'
                  AND stop_settled.causation_id = stop_req.id
              )
          )
          OR (
            t.source = 'mission'
            AND COALESCE(json_extract(t.metadata, '$.actor'), '') = 'mission'
            AND json_extract(t.metadata, '$.mission.session_id') IS NOT NULL
            AND (
              NOT EXISTS (
                SELECT 1 FROM session AS parent_mission
                WHERE parent_mission.id = json_extract(t.metadata, '$.mission.session_id')
                  AND parent_mission.project_id = t.project_id
                  AND parent_mission.kind = 'mission'
                  AND json_extract(parent_mission.metadata, '$.mission.id') = json_extract(t.metadata, '$.mission.id')
                  AND parent_mission.time_archived IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM protocol_event AS deleted_mission
                    WHERE deleted_mission.aggregate_type = 'session'
                      AND deleted_mission.aggregate_id = parent_mission.id
                      AND deleted_mission.type = 'session.deleted'
                  )
              )
              OR COALESCE((
                SELECT closure_event.type
                FROM protocol_event AS closure_event
                WHERE closure_event.aggregate_type = 'session'
                  AND closure_event.aggregate_id = json_extract(t.metadata, '$.mission.session_id')
                  AND closure_event.type IN (
                    'mission.execution.opened',
                    'mission.execution.closing',
                    'mission.execution.closed'
                  )
                ORDER BY closure_event.seq DESC, closure_event.id DESC
                LIMIT 1
              ), '') = 'mission.execution.closed'
            )
          )
        )
    )`,
  )
}

/**
 * Active `question` tool calls across Standalone, Mission, and Task sessions
 * that still have an undecided `question.asked` publication attached to an
 * unfinished assistant message and an unsettled `ToolPart`. These survive
 * cold process restart with their original deadline and owner invariants intact.
 */
export function recoverableToolQuestions(
  db: Database.TxOrDb,
  input: { projectID?: string; sessionID?: string; messageID?: string; requestID?: string } = {},
) {
  const asked = BusPublicationOutboxTable
  const terminal = alias(asked, "question_terminal")
  const tool = ToolPartRequestTable
  const outcome = ToolPartOutcomeTable
  return db
    .select({
      projectID: SessionTable.project_id,
      sessionID: SessionTable.id,
      directory: SessionTable.directory,
      messageID: MessageTable.id,
      callID: sql<string>`json_extract(${tool.data}, '$.callID')`,
      properties: asked.properties,
    })
    .from(asked)
    .innerJoin(MessageTable, eq(MessageTable.id, sql`json_extract(${asked.properties}, '$.tool.messageID')`))
    .innerJoin(
      SessionTable,
      and(
        eq(SessionTable.id, MessageTable.session_id),
        eq(SessionTable.project_id, asked.project_id),
        eq(SessionTable.id, sql`json_extract(${asked.properties}, '$.sessionID')`),
      ),
    )
    .innerJoin(
      tool,
      and(
        eq(tool.message_id, MessageTable.id),
        sql`json_extract(${tool.data}, '$.callID') = json_extract(${asked.properties}, '$.tool.callID')`,
        sql`json_extract(${tool.data}, '$.tool') = 'question'`,
      ),
    )
    .where(
      and(
        eq(asked.event_type, Event.Asked.type),
        input.projectID === undefined ? undefined : eq(asked.project_id, input.projectID),
        input.sessionID === undefined ? undefined : eq(SessionTable.id, input.sessionID),
        input.messageID === undefined ? undefined : eq(MessageTable.id, input.messageID),
        input.requestID === undefined ? undefined : sql`json_extract(${asked.properties}, '$.id') = ${input.requestID}`,
        sql`json_extract(${asked.properties}, '$.id') NOT LIKE 'que_agent_coordination_%'`,
        localAssistantSql(),
        sql`json_extract(${MessageTable.data}, '$.time.completed') IS NULL`,
        recoverableToolQuestionOwnerSql(),
        notExists(db.select({ id: outcome.request_part_id }).from(outcome).where(eq(outcome.request_part_id, tool.id))),
        notExists(
          db
            .select({ id: terminal.occurrence_id })
            .from(terminal)
            .where(
              and(
                eq(terminal.project_id, asked.project_id),
                inArray(terminal.event_type, terminalTypes),
                sql`json_extract(${terminal.properties}, '$.sessionID') = ${SessionTable.id}`,
                sql`json_extract(${terminal.properties}, '$.requestID') = json_extract(${asked.properties}, '$.id')`,
              ),
            ),
        ),
      ),
    )
    .all()
    .map(({ properties, ...owner }) => ({ ...owner, request: Request.parse(properties) }))
}

/**
 * Active `question` tool calls across Standalone, Mission, and Task sessions
 * whose operator reply/reject or deadline expiry already committed to the
 * outbox before the process crashed prior to writing the `ToolPart` outcome
 * and completing the assistant message.
 */
export function settledUnfinishedToolQuestions(
  db: Database.TxOrDb,
  input: { projectID?: string; sessionID?: string; messageID?: string; requestID?: string } = {},
) {
  const asked = BusPublicationOutboxTable
  const terminal = alias(asked, "question_terminal")
  const tool = ToolPartRequestTable
  const outcome = ToolPartOutcomeTable
  return db
    .select({
      projectID: SessionTable.project_id,
      sessionID: SessionTable.id,
      directory: SessionTable.directory,
      messageID: MessageTable.id,
      callID: sql<string>`json_extract(${tool.data}, '$.callID')`,
      properties: asked.properties,
      terminalRow: terminal,
    })
    .from(asked)
    .innerJoin(MessageTable, eq(MessageTable.id, sql`json_extract(${asked.properties}, '$.tool.messageID')`))
    .innerJoin(
      SessionTable,
      and(
        eq(SessionTable.id, MessageTable.session_id),
        eq(SessionTable.project_id, asked.project_id),
        eq(SessionTable.id, sql`json_extract(${asked.properties}, '$.sessionID')`),
      ),
    )
    .innerJoin(
      tool,
      and(
        eq(tool.message_id, MessageTable.id),
        sql`json_extract(${tool.data}, '$.callID') = json_extract(${asked.properties}, '$.tool.callID')`,
        sql`json_extract(${tool.data}, '$.tool') = 'question'`,
      ),
    )
    .innerJoin(
      terminal,
      and(
        eq(terminal.project_id, asked.project_id),
        inArray(terminal.event_type, resumableTerminalTypes),
        sql`json_extract(${terminal.properties}, '$.sessionID') = ${SessionTable.id}`,
        sql`json_extract(${terminal.properties}, '$.requestID') = json_extract(${asked.properties}, '$.id')`,
      ),
    )
    .where(
      and(
        eq(asked.event_type, Event.Asked.type),
        input.projectID === undefined ? undefined : eq(asked.project_id, input.projectID),
        input.sessionID === undefined ? undefined : eq(SessionTable.id, input.sessionID),
        input.messageID === undefined ? undefined : eq(MessageTable.id, input.messageID),
        input.requestID === undefined ? undefined : sql`json_extract(${asked.properties}, '$.id') = ${input.requestID}`,
        sql`json_extract(${asked.properties}, '$.id') NOT LIKE 'que_agent_coordination_%'`,
        localAssistantSql(),
        sql`json_extract(${MessageTable.data}, '$.time.completed') IS NULL`,
        recoverableToolQuestionOwnerSql(),
        notExists(db.select({ id: outcome.request_part_id }).from(outcome).where(eq(outcome.request_part_id, tool.id))),
      ),
    )
    .all()
    .map(({ properties, terminalRow, ...owner }) => ({
      ...owner,
      request: Request.parse(properties),
      terminal: parseTerminal(terminalRow),
    }))
}

export function isRecoverableToolQuestion(projectID: string, request: Request): boolean {
  if (!request.tool || request.id.startsWith("que_agent_coordination_")) return false
  return Database.use(
    (db) =>
      recoverableToolQuestions(db, {
        projectID,
        sessionID: request.sessionID,
        messageID: request.tool!.messageID,
        requestID: request.id,
      }).length > 0,
  )
}

export function hasSettledUnfinishedToolQuestion(projectID: string, request: Request): boolean {
  if (!request.tool || request.id.startsWith("que_agent_coordination_")) return false
  return Database.use(
    (db) =>
      settledUnfinishedToolQuestions(db, {
        projectID,
        sessionID: request.sessionID,
        messageID: request.tool!.messageID,
        requestID: request.id,
      }).length > 0,
  )
}

export function hasUndecidedToolQuestionWait(input: {
  sessionID: string
  projectID?: string
  messageID?: string
}): boolean {
  return Database.use((db) => recoverableToolQuestions(db, input).length > 0)
}

/** A crash can leave an Asked slot open after both the tool and assistant
 * have settled. Only the failed invocation's own unanswered requests qualify. */
export function failedToolQuestions(db: Database.TxOrDb, messageID?: string) {
  const asked = BusPublicationOutboxTable
  const terminal = alias(asked, "question_terminal")
  const tool = ToolPartRequestTable
  const outcome = ToolPartOutcomeTable
  return db.select({
    projectID: SessionTable.project_id,
    sessionID: SessionTable.id,
    directory: SessionTable.directory,
    kind: SessionTable.kind,
    properties: asked.properties,
  }).from(asked)
    .innerJoin(MessageTable, eq(MessageTable.id, sql`json_extract(${asked.properties}, '$.tool.messageID')`))
    .innerJoin(SessionTable, and(
      eq(SessionTable.id, MessageTable.session_id),
      eq(SessionTable.project_id, asked.project_id),
      eq(SessionTable.id, sql`json_extract(${asked.properties}, '$.sessionID')`),
    ))
    .innerJoin(tool, and(
      eq(tool.message_id, MessageTable.id),
      sql`json_extract(${tool.data}, '$.callID') = json_extract(${asked.properties}, '$.tool.callID')`,
      sql`json_extract(${tool.data}, '$.tool') = 'question'`,
    ))
    .innerJoin(outcome, eq(outcome.request_part_id, tool.id))
    .where(and(
      eq(asked.event_type, Event.Asked.type),
      messageID === undefined ? undefined : eq(MessageTable.id, messageID),
      localAssistantSql(),
      sessionNotDeletedSql(SessionTable.id),
      sql`json_extract(${outcome.data}, '$.outcome') = 'failed'`,
      notExists(db.select({ id: terminal.occurrence_id }).from(terminal).where(and(
        eq(terminal.project_id, asked.project_id),
        inArray(terminal.event_type, terminalTypes),
        sql`json_extract(${terminal.properties}, '$.sessionID') = ${SessionTable.id}`,
        sql`json_extract(${terminal.properties}, '$.requestID') = json_extract(${asked.properties}, '$.id')`,
      ))),
    )).all().map(({ properties, ...owner }) => ({ ...owner, request: Request.parse(properties) }))
}

function parseTerminal(row: typeof BusPublicationOutboxTable.$inferSelect): TerminalPublication {
  const occurrenceID = row.occurrence_id
  switch (row.event_type) {
    case Event.Replied.type:
      return { type: Event.Replied.type, occurrenceID, properties: Event.Replied.properties.parse(row.properties) }
    case Event.Rejected.type:
      return { type: Event.Rejected.type, occurrenceID, properties: Event.Rejected.properties.parse(row.properties) }
    case Event.Expired.type:
      return { type: Event.Expired.type, occurrenceID, properties: Event.Expired.properties.parse(row.properties) }
    case Event.Abandoned.type:
      return { type: Event.Abandoned.type, occurrenceID, properties: Event.Abandoned.properties.parse(row.properties) }
    default:
      throw new Error(`Unsupported Question terminal event ${row.event_type}`)
  }
}

export function publishedQuestions(input: { projectID: string; sessionIDs: readonly string[] }) {
  if (input.sessionIDs.length === 0) return []
  // One statement gives every request and terminal the same read boundary,
  // independent of event delivery order or the size of the Session tree.
  const rows = Database.use((db) =>
    db.select().from(BusPublicationOutboxTable).where(and(
      eq(BusPublicationOutboxTable.project_id, input.projectID),
      inArray(BusPublicationOutboxTable.event_type, [Event.Asked.type, ...terminalTypes]),
      sql`json_extract(${BusPublicationOutboxTable.properties}, '$.sessionID') IN (SELECT value FROM json_each(${JSON.stringify(input.sessionIDs)}))`,
    )).all(),
  )
  const asked: { facts: PublicationFacts; directory: string }[] = []
  const terminals = new Map<string, TerminalPublication>()
  const key = (sessionID: string, requestID: string) => `${sessionID}\0${requestID}`
  for (const row of rows) {
    if (row.event_type === Event.Asked.type) {
      const request = Request.parse(row.properties)
      asked.push({ facts: { request, askedOccurrenceID: row.occurrence_id }, directory: row.directory })
      continue
    }
    const terminal = parseTerminal(row)
    const { sessionID, requestID } = terminal.properties
    const id = key(sessionID, requestID)
    if (terminals.has(id)) throw new Error(`Question ${requestID} has conflicting terminal publication identities`)
    terminals.set(id, terminal)
  }
  for (const { facts } of asked) {
    const terminal = terminals.get(key(facts.request.sessionID, facts.request.id))
    if (terminal) facts.terminal = terminal
  }
  return asked
}

/** Resolve the owning session directory for a published Question request within a single Project. */
export function askedOwnerDirectory(projectID: string, requestID: string): string | undefined {
  const rows = Database.use((db) =>
    db
      .select({ directory: BusPublicationOutboxTable.directory })
      .from(BusPublicationOutboxTable)
      .where(
        and(
          eq(BusPublicationOutboxTable.project_id, projectID),
          eq(BusPublicationOutboxTable.event_type, Event.Asked.type),
          sql`json_extract(${BusPublicationOutboxTable.properties}, '$.id') = ${requestID}`,
        ),
      )
      .limit(2)
      .all(),
  )
  if (rows.length !== 1) return undefined
  return rows[0]!.directory
}

/** Read the committed terminal publication for a question slot, if any.
 * The physical waiter map is not an independent terminal authority. */
export function terminalAt(projectID: string, slot: string): TerminalPublication | undefined {
  const row = Database.use((db) =>
    db
      .select()
      .from(BusPublicationOutboxTable)
      .where(
        and(
          eq(BusPublicationOutboxTable.project_id, projectID),
          eq(BusPublicationOutboxTable.occurrence_id, slot),
          inArray(BusPublicationOutboxTable.event_type, terminalTypes),
        ),
      )
      .get(),
  )
  return row ? parseTerminal(row) : undefined
}

export function publicationFacts(input: {
  projectID: string
  sessionID: string
  requestID: string
  askedOccurrenceID?: string
  terminalOccurrenceID?: string
}): PublicationFacts {
  return Database.use((db) => {
    const asked = db
      .select()
      .from(BusPublicationOutboxTable)
      .where(
        input.askedOccurrenceID
          ? eq(BusPublicationOutboxTable.occurrence_id, input.askedOccurrenceID)
          : and(
              eq(BusPublicationOutboxTable.project_id, input.projectID),
              eq(BusPublicationOutboxTable.event_type, Event.Asked.type),
              sql`json_extract(${BusPublicationOutboxTable.properties}, '$.id') = ${input.requestID}`,
              sql`json_extract(${BusPublicationOutboxTable.properties}, '$.sessionID') = ${input.sessionID}`,
            ),
      )
      .limit(2)
      .all()
    if (asked.length !== 1)
      throw new Error(`Question ${input.requestID} requires one original Asked publication; found ${asked.length}`)
    const source = asked[0]!
    if (source.project_id !== input.projectID || source.event_type !== Event.Asked.type) {
      throw new Error(`Question ${input.requestID} Asked publication has a different Project or event owner`)
    }
    const request = Request.parse(source.properties)
    if (request.id !== input.requestID || request.sessionID !== input.sessionID) {
      throw new Error(`Question ${input.requestID} Asked publication has a different Request or Session owner`)
    }
    const terminals = db
      .select()
      .from(BusPublicationOutboxTable)
      .where(
        and(
          eq(BusPublicationOutboxTable.project_id, input.projectID),
          inArray(BusPublicationOutboxTable.event_type, terminalTypes),
          sql`json_extract(${BusPublicationOutboxTable.properties}, '$.requestID') = ${input.requestID}`,
          sql`json_extract(${BusPublicationOutboxTable.properties}, '$.sessionID') = ${input.sessionID}`,
        ),
      )
      .limit(2)
      .all()
    if (terminals.length > 1)
      throw new Error(`Question ${input.requestID} has conflicting terminal publication identities`)
    const row = terminals[0]
    if (!row) {
      if (input.terminalOccurrenceID)
        throw new Error(`Question ${input.requestID} terminal publication ${input.terminalOccurrenceID} is missing`)
      return { request, askedOccurrenceID: source.occurrence_id }
    }
    if (input.terminalOccurrenceID && row.occurrence_id !== input.terminalOccurrenceID) {
      throw new Error(`Question ${input.requestID} terminal publication differs from its actual occurrence`)
    }
    return { request, askedOccurrenceID: source.occurrence_id, terminal: parseTerminal(row) }
  })
}
