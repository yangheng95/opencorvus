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

function standaloneNonTaskSessionSql() {
  return and(
    sql`${SessionTable.kind} != 'mission'`,
    sql`NOT EXISTS (
      WITH RECURSIVE task_sessions(id, project_id) AS (
        SELECT session_id, project_id FROM engine_task
        UNION
        SELECT s.id, ts.project_id
        FROM task_sessions ts
        JOIN session s ON s.parent_id = ts.id AND s.project_id = ts.project_id
      )
      SELECT 1 FROM task_sessions ts
      WHERE ts.project_id = ${SessionTable.project_id}
        AND ts.id = ${SessionTable.id}
    )`,
  )
}

/**
 * Standalone (non-Task, non-Mission) `question` tool calls that still have an
 * undecided `question.asked` publication attached to an unfinished assistant
 * message and an unsettled `ToolPart`. These survive process restart just like
 * standalone permission requests.
 */
export function recoverableStandaloneToolQuestions(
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
        sessionNotDeletedSql(SessionTable.id),
        standaloneNonTaskSessionSql(),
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
 * Standalone `question` tool calls whose operator reply/reject or deadline
 * expiry already committed to the outbox before the process crashed prior to
 * writing the `ToolPart` outcome and completing the assistant message.
 */
export function settledUnfinishedStandaloneToolQuestions(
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
        sessionNotDeletedSql(SessionTable.id),
        standaloneNonTaskSessionSql(),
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

export function isRecoverableStandaloneToolQuestion(projectID: string, request: Request): boolean {
  if (!request.tool || request.id.startsWith("que_agent_coordination_")) return false
  return Database.use(
    (db) =>
      recoverableStandaloneToolQuestions(db, {
        projectID,
        sessionID: request.sessionID,
        messageID: request.tool!.messageID,
        requestID: request.id,
      }).length > 0,
  )
}

export function hasSettledUnfinishedStandaloneToolQuestion(projectID: string, request: Request): boolean {
  if (!request.tool || request.id.startsWith("que_agent_coordination_")) return false
  return Database.use(
    (db) =>
      settledUnfinishedStandaloneToolQuestions(db, {
        projectID,
        sessionID: request.sessionID,
        messageID: request.tool!.messageID,
        requestID: request.id,
      }).length > 0,
  )
}

export function hasUndecidedStandaloneQuestionWait(input: {
  sessionID: string
  projectID?: string
  messageID?: string
}): boolean {
  return Database.use((db) => recoverableStandaloneToolQuestions(db, input).length > 0)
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
