import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { hasAutomaticReplyPublication, readPermissionRequestFacts } from "@/permission/ledger-facts"
import { permissionInteractionRequest } from "@/permission/interaction-projection"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, eq, gt, inArray, sql } from "@/storage/db"
import {
  EngineInteractionRequestTable,
  EngineInteractionOutcomeTable,
  EngineTaskTable,
  type EngineMetadata,
} from "./engine.sql"

type PersistedInteractionRow = typeof EngineInteractionRequestTable.$inferSelect
export type InteractionRow = Omit<
  PersistedInteractionRow,
  "task_id" | "session_id" | "external_id" | "request_type" | "title" | "body" | "payload" | "time_created"
> & {
  task_id: string
  session_id: string
  external_id: string
  request_type: import("./engine.sql").EngineInteractionType
  title: string
  body: string
  payload: EngineMetadata
  time_created: number
  status: import("./engine.sql").EngineInteractionStatus
  response: EngineMetadata | null
  time_resolved: number | null
  time_updated: number
}

export function findInteraction(interactionID: string) {
  return Database.use((db) => {
    const row = db
      .select()
      .from(EngineInteractionRequestTable)
      .where(eq(EngineInteractionRequestTable.id, interactionID))
      .get()
    return row ? projectInteractionRowInTransaction(db, row) : undefined
  })
}

export function findInteractionByExternal(externalID: string) {
  return Database.use((db) => {
    const row = db
      .select({ interaction: EngineInteractionRequestTable })
      .from(EngineInteractionRequestTable)
      .leftJoin(
        BusPublicationOutboxTable,
        and(
          eq(EngineInteractionRequestTable.source_kind, "bus_question"),
          eq(BusPublicationOutboxTable.occurrence_id, EngineInteractionRequestTable.source_id),
        ),
      )
      .leftJoin(
        PermissionLedgerTable,
        and(
          eq(EngineInteractionRequestTable.source_kind, "permission_request"),
          eq(PermissionLedgerTable.id, EngineInteractionRequestTable.source_id),
        ),
      )
      .where(
        sql`COALESCE(${EngineInteractionRequestTable.external_id}, json_extract(${BusPublicationOutboxTable.properties}, '$.id'), ${PermissionLedgerTable.request_id}) = ${externalID}`,
      )
      .get()
    return row ? projectInteractionRowInTransaction(db, row.interaction) : undefined
  })
}

/** The request event owns both direct and source-backed interactions.
 * Only a live Project scan needs mutable Task membership. */
export function interactionRowsInTransaction(
  db: Database.TxOrDb,
  scope: { taskIDs: readonly string[] } | { projectID: string; after?: string; limit?: number },
): PersistedInteractionRow[] {
  if ("taskIDs" in scope && scope.taskIDs.length === 0) return []
  const owners =
    "taskIDs" in scope
      ? inArray(ProtocolEventTable.aggregate_id, [...new Set(scope.taskIDs)])
      : inArray(
          ProtocolEventTable.aggregate_id,
          db
            .select({ id: EngineTaskTable.id })
            .from(EngineTaskTable)
            .where(eq(EngineTaskTable.project_id, scope.projectID)),
        )
  const query = db
    .select({ interaction: EngineInteractionRequestTable })
    .from(EngineInteractionRequestTable)
    .innerJoin(
      ProtocolEventTable,
      and(
        eq(ProtocolEventTable.type, "interaction.requested"),
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.interaction_id, EngineInteractionRequestTable.id),
        owners,
      ),
    )
    .where("after" in scope && scope.after ? gt(EngineInteractionRequestTable.id, scope.after) : undefined)
    .orderBy(asc(EngineInteractionRequestTable.id))
  const rows = "limit" in scope && scope.limit !== undefined ? query.limit(scope.limit).all() : query.all()
  return rows.map(({ interaction }) => interaction)
}

export function projectInteractionRowInTransaction(db: Database.TxOrDb, row: PersistedInteractionRow): InteractionRow {
  const ownerEvents = db
    .select({ aggregateType: ProtocolEventTable.aggregate_type, aggregateID: ProtocolEventTable.aggregate_id })
    .from(ProtocolEventTable)
    .where(and(eq(ProtocolEventTable.type, "interaction.requested"), eq(ProtocolEventTable.interaction_id, row.id)))
    .limit(2)
    .all()
  if (ownerEvents.length !== 1 || ownerEvents[0]?.aggregateType !== "task") {
    throw new Error(`Interaction ${row.id} has no exact immutable Task owner event`)
  }
  const taskID = ownerEvents[0].aggregateID
  if (row.task_id !== null && row.task_id !== taskID) {
    throw new Error(`Interaction ${row.id} Task correlation changed from its immutable owner event`)
  }
  const source =
    row.source_kind === "bus_question" && row.source_id
      ? db
          .select()
          .from(BusPublicationOutboxTable)
          .where(eq(BusPublicationOutboxTable.occurrence_id, row.source_id))
          .get()
      : undefined
  const properties =
    source?.properties && typeof source.properties === "object" && !Array.isArray(source.properties)
      ? (source.properties as Record<string, unknown>)
      : undefined
  let request = row.source_id
    ? undefined
    : {
        sessionID: row.session_id,
        externalID: row.external_id,
        requestType: row.request_type,
        title: row.title,
        body: row.body,
        payload: row.payload,
        timeCreated: row.time_created,
      }
  if (source?.event_type === "question.asked" && properties) {
    const questions = Array.isArray(properties.questions)
      ? (properties.questions as Array<Record<string, unknown>>)
      : []
    const title =
      questions
        .map((item) => (typeof item.header === "string" ? item.header : ""))
        .filter(Boolean)
        .join(" / ") || "Question"
    request = {
      sessionID: typeof properties.sessionID === "string" ? properties.sessionID : null,
      externalID: typeof properties.id === "string" ? properties.id : null,
      requestType: "question",
      title,
      body: questions.map((item) => (typeof item.question === "string" ? item.question : "")).join("\n\n"),
      payload: {
        questions: properties.questions,
        tool: properties.tool,
        ...(properties.automatic ? { automatic: properties.automatic } : {}),
        ...(properties.expiry ? { expiry: properties.expiry } : {}),
      },
      timeCreated: typeof properties.timeCreated === "number" ? properties.timeCreated : null,
    }
  }
  const permission =
    row.source_kind === "permission_request" && row.source_id
      ? db
          .select()
          .from(PermissionLedgerTable)
          .where(and(eq(PermissionLedgerTable.id, row.source_id), eq(PermissionLedgerTable.event_type, "requested")))
          .get()
      : undefined
  const permissionFacts = permission ? readPermissionRequestFacts(db, permission.request_id) : undefined
  if (permission && !permissionFacts) throw new Error(`Interaction ${row.id} has no canonical Permission request`)
  if (permissionFacts) {
    request = permissionInteractionRequest(permissionFacts.request)
  }
  if (
    !request?.sessionID ||
    !request.externalID ||
    !request.requestType ||
    !request.title ||
    request.body === null ||
    !request.payload ||
    !request.timeCreated
  ) {
    throw new Error(`Interaction ${row.id} has incomplete immutable request authority`)
  }
  const exactTaskID = taskID
  const outcome = db
    .select()
    .from(EngineInteractionOutcomeTable)
    .where(eq(EngineInteractionOutcomeTable.interaction_id, row.id))
    .get()
  const outcomeSource = outcome?.source_occurrence_id
    ? db
        .select()
        .from(BusPublicationOutboxTable)
        .where(eq(BusPublicationOutboxTable.occurrence_id, outcome.source_occurrence_id))
        .get()
    : undefined
  if (outcome?.source_occurrence_id && !outcomeSource) {
    throw new Error(
      `Interaction ${row.id} references missing terminal Question occurrence ${outcome.source_occurrence_id}`,
    )
  }
  const outcomeProperties =
    outcomeSource?.properties &&
    typeof outcomeSource.properties === "object" &&
    !Array.isArray(outcomeSource.properties)
      ? (outcomeSource.properties as Record<string, unknown>)
      : undefined
  if (
    outcomeSource &&
    (!outcomeProperties ||
      outcomeProperties.requestID !== request.externalID ||
      outcomeProperties.sessionID !== request.sessionID)
  ) {
    throw new Error(`Interaction ${row.id} terminal Question occurrence changed causal identity`)
  }
  const sourcedOutcome = outcomeSource
    ? (() => {
        const timeResolved = outcomeProperties!.timeResolved
        if (!Number.isSafeInteger(timeResolved) || Number(timeResolved) <= 0) {
          throw new Error(`Interaction ${row.id} terminal Question occurrence has no exact resolution time`)
        }
        if (outcomeSource.event_type === "question.replied") {
          return {
            status: "answered" as const,
            response: {
              answers: outcomeProperties!.answers,
              ...(outcomeProperties!.automatic === true ? { auto_reply: true } : {}),
            },
            timeResolved: Number(timeResolved),
          }
        }
        if (outcomeSource.event_type === "question.rejected") {
          return {
            status: "rejected" as const,
            response: { origin: outcomeProperties!.origin },
            timeResolved: Number(timeResolved),
          }
        }
        if (outcomeSource.event_type === "question.expired") {
          return {
            status: "expired" as const,
            response: { origin: outcomeProperties!.origin, time_expires: outcomeProperties!.timeExpires },
            timeResolved: Number(timeResolved),
          }
        }
        if (outcomeSource.event_type === "question.abandoned") {
          return {
            status: "expired" as const,
            response: { origin: "infrastructure" },
            timeResolved: Number(timeResolved),
          }
        }
        throw new Error(`Interaction ${row.id} references non-terminal Question occurrence ${outcomeSource.event_type}`)
      })()
    : undefined
  const permissionDecision = permissionFacts?.authority
  if (permissionDecision && outcome)
    throw new Error(`Permission Interaction ${row.id} has duplicate terminal authorities`)
  const automatic =
    permissionFacts?.authority &&
    (permissionFacts.autoReply ||
      hasAutomaticReplyPublication(db, permissionFacts.request, permissionFacts.authority, permissionFacts.decision))
  const permissionRejected =
    permissionDecision && ["denied", "cancelled", "stale"].includes(permissionDecision.event_type)
  return {
    ...row,
    task_id: exactTaskID,
    session_id: request.sessionID,
    external_id: request.externalID,
    request_type: request.requestType,
    title: request.title,
    body: request.body,
    payload: request.payload,
    time_created: request.timeCreated,
    status: permissionDecision
      ? permissionRejected
        ? "rejected"
        : "answered"
      : (sourcedOutcome?.status ?? outcome?.outcome ?? "pending"),
    response: permissionDecision
      ? {
          decision: permissionFacts!.decision,
          ...(automatic ? { auto_reply: true } : {}),
          ...(permissionDecision.event_type === "cancelled" || permissionDecision.event_type === "stale"
            ? {
                termination: {
                  status: permissionDecision.event_type,
                  ledgerEventID: permissionDecision.id,
                  reason: permissionDecision.reason,
                },
              }
            : {}),
        }
      : (sourcedOutcome?.response ?? outcome?.response ?? null),
    time_resolved: permissionDecision?.time_created ?? sourcedOutcome?.timeResolved ?? outcome?.time_created ?? null,
    time_updated:
      permissionDecision?.time_created ?? sourcedOutcome?.timeResolved ?? outcome?.time_created ?? request.timeCreated,
  }
}
