import { currentMissionOutcome } from "@/mission/board"
import { settleOccurrence } from "@/rsi/occurrence"
import z from "zod"
import { Message } from "./message"
import { ExecutionCancellationError, ExecutionCancellationOrigin, isOperatorSessionStop } from "./prompt/cancellation"
import { SessionEventLog } from "./event-log"
import { MessageStore } from "./message-store"
import { TOOL_RESULT_CONTROL_METADATA_KEY, toolResultControl } from "./tool-result-control"
import { MessageTable, SessionEventTable } from "./session.sql"
import { Database, and, desc, eq, getColumns, sql, type SQL } from "@/storage/db"
import { alias } from "drizzle-orm/sqlite-core"
import { timelineOrderKey } from "@/timeline/order"

export function assistantAcceptsInputSql(input: { data: SQL; userMessageID: SQL }): SQL {
  return sql`(
    json_extract(${input.data},'$.role')='assistant'
    AND (
      (json_type(${input.data},'$.acceptedInputMessageIDs') IS NULL AND json_extract(${input.data},'$.parentID')=${input.userMessageID})
      OR (json_type(${input.data},'$.acceptedInputMessageIDs')='array' AND EXISTS (
        SELECT 1 FROM json_each(${input.data},'$.acceptedInputMessageIDs') AS reply_input
        WHERE reply_input.type='text' AND reply_input.value=${input.userMessageID}
      ))
    )
  )`
}

export function completedAssistantForInput(input: { data: SQL; userMessageID: SQL }): SQL {
  return sql`(
    ${assistantAcceptsInputSql(input)}
    AND json_extract(${input.data},'$.time.completed') IS NOT NULL
    AND coalesce(json_extract(${input.data},'$.summary'),0)<>1
  )`
}

/** Storage projection of this module's reply boundary. Scheduler readers use
 * the same final-step, accepted-input and typed-control semantics as the loop.
 * Tool completion alone is a step receipt, never a reply receipt. */
export function completedReplyPredicateSql(input: {
  data: SQL
  messageID: SQL
  userMessageID: SQL
  includeFailedReply?: boolean
}): SQL {
  const control = sql`json_extract(reply_control_outcome.data, ${`$.metadata.${TOOL_RESULT_CONTROL_METADATA_KEY}`})`
  const committedControl = sql`EXISTS (
    SELECT 1 FROM tool_part_request AS reply_control_request
    JOIN tool_part_outcome AS reply_control_outcome ON reply_control_outcome.request_part_id=reply_control_request.id
    WHERE reply_control_request.message_id=${input.messageID}
      AND json_extract(reply_control_outcome.data,'$.outcome')='completed'
      AND json_type(reply_control_outcome.data,${`$.metadata.${TOOL_RESULT_CONTROL_METADATA_KEY}`})='object'
      AND (
        (json_extract(${control},'$.kind')='immediate_park' AND (SELECT count(*) FROM json_each(${control}))=1)
        OR (json_extract(${control},'$.kind')='handoff_drain' AND (SELECT count(*) FROM json_each(${control}))=3
          AND json_type(${control},'$.request_id')='text' AND length(json_extract(${control},'$.request_id'))>0
          AND json_type(${control},'$.dispatch_lineage_id')='text' AND length(json_extract(${control},'$.dispatch_lineage_id'))>0)
      )
  )`
  return sql`(
    ${completedAssistantForInput(input)}
    AND json_type(${input.data},'$.finish')='text' AND length(json_extract(${input.data},'$.finish'))>0
    AND (json_extract(${input.data},'$.finish')<>'tool-calls' OR ${committedControl})
    ${input.includeFailedReply ? sql`` : sql`AND json_extract(${input.data},'$.finish')<>'error' AND json_type(${input.data},'$.error') IS NULL`}
  )`
}

/** A completed business error settles its wake. Only the runtime's exact
 * process-interruption receipt leaves physical recovery work. */
export function settledRecoveryReplyPredicateSql(input: {
  data: SQL
  messageID: SQL
  userMessageID: SQL
}): SQL {
  return sql`(
    ${completedReplyPredicateSql({ ...input, includeFailedReply: true })}
    AND NOT coalesce((
      json_extract(${input.data}, '$.finish') = 'error'
      AND json_extract(${input.data}, '$.error.name') = 'ProcessExecutionInterruptedError'
      AND json_type(${input.data}, '$.error') = 'object'
      AND (SELECT count(*) FROM json_each(json_extract(${input.data}, '$.error'))) = 2
      AND json_type(${input.data}, '$.error.data') = 'object'
      AND (SELECT count(*) FROM json_each(json_extract(${input.data}, '$.error.data'))) = 1
      AND json_type(${input.data}, '$.error.data.message') = 'text'
      AND length(json_extract(${input.data}, '$.error.data.message')) > 0
    ), 0)
  )`
}

export function isSettledReplyToUserMessage(
  message: Message.WithParts,
  userMessageID: string,
): message is Message.WithParts & { info: Message.Assistant } {
  const committedTurnControl = message.parts.some(
    (part) =>
      part.type === "tool" && part.state.status === "completed" && toolResultControl(part.state.metadata) !== undefined,
  )
  return (
    message.info.role === "assistant" &&
    Message.acceptsInputMessage(message.info, userMessageID) &&
    message.info.time.completed !== undefined &&
    Boolean(message.info.finish) &&
    (message.info.finish !== "tool-calls" || committedTurnControl) &&
    message.info.summary !== true
  )
}

export function unfinishedToolStep(message: Message.WithParts | undefined) {
  if (message?.info.role !== "assistant") return
  const { info } = message
  if (info.finish !== "tool-calls" || info.copySources || info.summary || info.error) return
  if (!isSettledReplyToUserMessage(message, info.parentID)) return info
}

export function isCompletedReplyToUserMessage(
  message: Message.WithParts,
  userMessageID: string,
): message is Message.WithParts & { info: Message.Assistant } {
  return (
    isSettledReplyToUserMessage(message, userMessageID) &&
    message.info.finish !== "error" &&
    message.info.error === undefined
  )
}

/** An operator stop settles this input even if it arrives while a peer is executing it. */
export function operatorStopForReply(reply: Message.WithParts | undefined) {
  if (reply?.info.role !== "assistant" || !Message.AbortedError.isInstance(reply.info.error)) return
  const origin = reply.info.error.data.cancellation
  if (origin && isOperatorSessionStop(origin, reply.info.sessionID)) return origin
}

export const STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY = "structured_output_enforcement"

const enforcement = z.object({
  attempt: z.number().int().positive(),
  max_retries: z.number().int().nonnegative(),
  origin_user_message_id: z.string().min(1),
  previous_assistant_id: z.string().min(1),
})

export function readStructuredOutputEnforcement(user: Message.User) {
  if (user.author !== "orchestrator" || user.copySources) return
  return enforcement.safeParse(user.extra?.[STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY]).data
}

export function continuationSource(user: Message.User) {
  if (user.copySources) return
  const control = readStructuredOutputEnforcement(user)
  if (control) return { assistantID: control.previous_assistant_id, inputID: control.origin_user_message_id }
  if (user.author !== "hook") return
  const hook = user.extra?.stop_hook
  if (typeof hook?.blocked_message_id === "string" && typeof hook.origin_user_message_id === "string") {
    return { assistantID: hook.blocked_message_id, inputID: hook.origin_user_message_id }
  }
}

/** Follow the immutable acceptance receipt even if the step has been compacted. */
export function continuationInputs(user: Message.User): string[] | undefined {
  const source = continuationSource(user)
  if (!source) return
  const previous = MessageStore.info({ sessionID: user.sessionID, messageID: source.assistantID })
  if (
    previous.role !== "assistant" || previous.time.completed === undefined ||
    previous.copySources || !Message.acceptsInputMessage(previous, source.inputID)
  ) {
    throw new Error(`Invalid continuation of assistant ${source.assistantID} in Session ${user.sessionID}`)
  }
  return [...Message.acceptedInputMessageIDs(previous), user.id]
}

/** Stop may arrive on either side of the handoff to the last admitted correction. */
function stoppedInputs(
  db: Database.TxOrDb,
  active: Message.Info,
  previous: typeof MessageTable.$inferSelect | undefined,
) {
  const inputs = active.role === "assistant"
    ? [...Message.acceptedInputMessageIDs(active)]
    : continuationInputs(active) ?? [active.id]
  if (active.copySources) return inputs
  const { sessionID } = active
  if (active.role === "user") {
    if (active.deliveryLane !== "next_step") return inputs
    previous = db.select()
      .from(MessageTable)
      .where(and(
        eq(MessageTable.session_id, sessionID),
        sql`(${MessageTable.time_created}, ${MessageTable.id}) < (${active.time.created}, ${active.id})`,
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`coalesce(json_extract(${MessageTable.data}, '$.summary'), 0) <> 1`,
      ))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1).get()
  } else if (active.time.completed === undefined || (active.finish && active.finish !== "tool-calls")) return inputs
  if (!previous) return inputs
  const rows = db.select({ id: MessageTable.id, data: MessageTable.data }).from(MessageTable)
    .where(and(
      eq(MessageTable.session_id, sessionID),
      MessageStore.afterPosition({ id: previous.id, timeCreated: previous.time_created }),
      sql`coalesce(json_extract(${MessageTable.data}, '$.summary'), 0) <> 1`,
      sql`coalesce(json_extract(${MessageTable.data}, '$.pendingDelivery'), 0) <> 1`,
    )).orderBy(MessageTable.time_created, MessageTable.id).all()
  const corrections: string[] = []
  for (const { id, data } of rows) {
    if (data.role !== "user" || data.copySources) break
    const user = Message.User.parse({ ...data, sessionID, id })
    if (active.role === "assistant" && !active.finish) {
      const source = continuationSource(user)
      if (source?.assistantID === active.id && Message.acceptsInputMessage(active, source.inputID)) inputs.push(id)
      continue
    }
    if (user.deliveryLane !== "next_step") break
    corrections.push(id)
  }
  if (active.role === "assistant") return inputs.concat(corrections)
  if (!corrections.includes(active.id)) return inputs
  const step = unfinishedToolStep(MessageStore.fromRowInTransaction(db, previous))
  return step ? [...Message.acceptedInputMessageIDs(step), ...corrections] : corrections
}

const OPERATOR_INPUT_STOP = "operator_input_stop"

/** A stop is an instruction on the executing input, even when there is no
 * open assistant to carry its eventual outcome. Keep the tool step intact. */
export function recordOperatorInputStop(
  db: Database.TxOrDb,
  sessionID: string,
  messageID: string,
  generation: string,
  origin: ExecutionCancellationOrigin,
) {
  Database.requireActiveTransaction("recordOperatorInputStop")
  if (!isOperatorSessionStop(origin, sessionID)) return
  const row = latestReplyQuery(db, sessionID, messageID, sql`
    json_extract(${MessageTable.data}, '$.role') = 'assistant'
    AND json_extract(${MessageTable.data}, '$.parentID') = ${messageID}
    AND coalesce(json_extract(${MessageTable.data}, '$.summary'), 0) <> 1
  `).get()
  const step = row && MessageStore.infoFromRow(row)
  if (step?.role === "assistant" && step.time.completed !== undefined &&
    replyExists(db, sessionID, messageID, completedReplyPredicateSql({
      data: sql`${MessageTable.data}`, messageID: sql`${MessageTable.id}`, userMessageID: sql`${replyInput.id}`,
    }))) return
  const active = step ?? MessageStore.info({ sessionID, messageID })
  const ids = stoppedInputs(db, active, row)
  const inputs = MessageStore.inputRowsByIDInTransaction(db, ids)
  const events = ids.flatMap(refID => {
    const row = inputs.get(refID)
    if (row?.sessionID !== sessionID || row.data.role !== "user") return []
    if ("pendingDelivery" in row.data && row.data.pendingDelivery === true) {
      const input = Message.User.parse({ ...row.data, id: refID, sessionID })
      MessageStore.clearPendingDeliveryInTransaction(db, input, row)
    }
    return [{ kind: "session_control" as const, refID, payload: { control_kind: OPERATOR_INPUT_STOP, generation, origin } }]
  })
  SessionEventLog.appendBatchInTransaction(db, sessionID, events)
}

/** The target check also isolates copied or imported event history. */
function inputStopCondition(sessionID: SQL, messageIDs: SQL) {
  const event = SessionEventTable
  return and(
    eq(event.session_id, sessionID),
    sql`${event.ref_id} IN (${messageIDs})`,
    eq(event.kind, "session_control"),
    sql`json_extract(${event.payload}, '$.control_kind') = ${OPERATOR_INPUT_STOP}`,
    sql`json_extract(${event.payload}, '$.origin.targetSessionID') = ${sessionID}`,
  )
}

export function operatorInputStoppedSql(sessionID: SQL, messageID: SQL) {
  return sql`EXISTS (SELECT 1 FROM ${SessionEventTable} WHERE ${inputStopCondition(sessionID, messageID)})`
}

function inputStops(db: Database.TxOrDb, sessionID: string, refs: SQL) {
  const event = SessionEventTable
  return db.select({ id: event.ref_id, payload: event.payload }).from(event)
    .where(inputStopCondition(sql`${sessionID}`, refs))
}

function operatorStopOrigin(sessionID: string, value: unknown) {
  const origin = ExecutionCancellationOrigin.safeParse(value)
  if (origin.success && isOperatorSessionStop(origin.data, sessionID)) return origin.data
}

export function operatorInputStop(sessionID: string, messageID: string) {
  const row = Database.use(db => inputStops(db, sessionID, sql`${messageID}`).limit(1).get())
  return row && operatorStopOrigin(sessionID, row.payload.origin)
}

export function operatorStoppedInputIDs(sessionID: string, messageIDs: readonly string[]) {
  const stops = new Set<string>()
  if (!messageIDs.length) return stops
  const refs = sql`SELECT value FROM json_each(${JSON.stringify(messageIDs)})`
  const rows = Database.use(db => inputStops(db, sessionID, refs).all())
  for (const { id, payload } of rows) {
    if (operatorStopOrigin(sessionID, payload.origin)) stops.add(id)
  }
  return stops
}

export function inputStopError(origin: ExecutionCancellationOrigin) {
  return new ExecutionCancellationError({
    sessionID: origin.targetSessionID, source: "session_prompt", origin, message: origin.reason,
  })
}

export function throwIfOperatorStoppedInput(sessionID: string, messageID: string, reply: Message.WithParts | undefined) {
  if (reply && isCompletedReplyToUserMessage(reply, messageID)) return
  const origin = operatorStopForReply(reply) ?? operatorInputStop(sessionID, messageID)
  if (origin) throw inputStopError(origin)
}

const replyInput = alias(MessageTable, "reply_input_message")

/** Bound the search to this input's later history, using the same order as MessageStore.stream. */
function latestReplyQuery(db: Database.TxOrDb, sessionID: string, userMessageID: string, predicate: SQL) {
  return db
    .select(getColumns(MessageTable))
    .from(MessageTable)
    .innerJoin(replyInput, eq(replyInput.session_id, MessageTable.session_id))
    .where(and(
      eq(replyInput.id, userMessageID),
      eq(replyInput.session_id, sessionID),
      sql`json_extract(${replyInput.data}, '$.role') = 'user'`,
      sql`(${MessageTable.time_created}, ${MessageTable.id}) > (${replyInput.time_created}, ${replyInput.id})`,
      predicate,
    ))
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(1)
}

function replyExists(db: Database.TxOrDb, sessionID: string, userMessageID: string, predicate: SQL) {
  const query = latestReplyQuery(db, sessionID, userMessageID, predicate)
  return db.get<{ found: number }>(sql`SELECT EXISTS (${query.getSQL()}) AS found`).found === 1
}

export function settledRecoveryReplyExistsInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string },
): boolean {
  if (operatorInputStop(input.sessionID, input.messageID)) return true
  return replyExists(db, input.sessionID, input.messageID, settledRecoveryReplyPredicateSql({
    data: sql`${MessageTable.data}`,
    messageID: sql`${MessageTable.id}`,
    userMessageID: sql`${replyInput.id}`,
  }))
}

/** A peer may publish both a successful retry and the next input between reads. */
export function readReplyForAdmission(sessionID: string, userMessageID: string, mode: "success" | "settled" | "retry") {
  return Database.readSnapshot((db) => {
    const row = latestReplyQuery(db, sessionID, userMessageID, completedReplyPredicateSql({
      data: sql`${MessageTable.data}`,
      messageID: sql`${MessageTable.id}`,
      userMessageID: sql`${replyInput.id}`,
      includeFailedReply: mode !== "success",
    })).get()
    if (!row) return {}
    const reply = MessageStore.fromRowInTransaction(db, row)
    if (mode === "retry" && !isCompletedReplyToUserMessage(reply, userMessageID)) {
      const key = timelineOrderKey({ domain: "message", time: row.time_created, id: row.id })
      if (MessageStore.hasUserMessageAfter(sessionID, key)) return { reply, advancedFailureID: row.id }
    }
    return { reply }
  })
}

export async function completedReplyToUserMessage(
  sessionID: string,
  userMessageID: string,
  includeFailedReply: boolean,
): Promise<Message.WithParts | undefined> {
  return readReplyForAdmission(sessionID, userMessageID, includeFailedReply ? "settled" : "success").reply
}

export function settleCompletedReply(db: Database.TxOrDb, info: Message.Assistant) {
  const predicate = settledRecoveryReplyPredicateSql({
    data: sql`m.data`, messageID: sql`m.id`, userMessageID: sql`${info.parentID}`,
  })
  const mission = db.get<{id:string;projectID:string;missionID:string}>(sql`
    SELECT s.id,s.project_id projectID,json_extract(s.metadata,'$.mission.id') missionID
    FROM session s WHERE s.id=${info.sessionID} AND s.kind='mission'
    AND EXISTS(SELECT 1 FROM tool_part_request r WHERE r.message_id=${info.id}
      AND json_extract(r.data,'$.tool') IN ('panel_complete_mission','panel_block_mission'))`)
  if(mission){
    const outcome=currentMissionOutcome(mission)
    if(outcome?.messageID===info.id) settleOccurrence(db,{
      kind:"mission",missionID:mission.missionID,projectID:mission.projectID,sessionID:mission.id,
      closureOperationID:outcome.toolPartID,terminal:outcome.kind,terminalAssistantMessageID:info.id,
    })
    return
  }
  const row = db.get<{ projectID: string }>(sql`
    SELECT s.project_id projectID FROM session s JOIN message m ON m.session_id=s.id
    WHERE s.id=${info.sessionID} AND m.id=${info.id} AND ${predicate}
      AND NOT EXISTS (SELECT 1 FROM message control WHERE control.id=${info.parentID}
        AND json_extract(control.data,'$.extra.orchestrator_control_ingress.ingress_id') IS NOT NULL)
  `)
  if (row) settleOccurrence(db, {
    kind: "session", projectID: row.projectID, sessionID: info.sessionID,
    userMessageID: info.parentID, terminalAssistantMessageID: info.id,
  })
}
