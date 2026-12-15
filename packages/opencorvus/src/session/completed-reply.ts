import { Message } from "./message"
import { ExecutionCancellationError, isOperatorSessionStop } from "./prompt/cancellation"
import { MessageStore } from "./message-store"
import { TOOL_RESULT_CONTROL_METADATA_KEY, toolResultControl } from "./tool-result-control"
import { MessageTable } from "./session.sql"
import { Database, and, desc, eq, sql, type SQL } from "@/storage/db"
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

export function throwIfOperatorStoppedReply(reply: Message.WithParts | undefined) {
  const origin = operatorStopForReply(reply)
  if (origin) {
    throw new ExecutionCancellationError({
      sessionID: origin.targetSessionID, source: "session_prompt", origin, message: origin.reason,
    })
  }
}

const replyInput = alias(MessageTable, "reply_input_message")

/** Bound the search to this input's later history, using the same order as MessageStore.stream. */
function latestReplyPosition(db: Database.TxOrDb, sessionID: string, userMessageID: string, predicate: SQL) {
  return db
    .select({ id: MessageTable.id, timeCreated: MessageTable.time_created })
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
    .get()
}

export function settledRecoveryReplyExistsInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string },
): boolean {
  return latestReplyPosition(db, input.sessionID, input.messageID, settledRecoveryReplyPredicateSql({
    data: sql`${MessageTable.data}`,
    messageID: sql`${MessageTable.id}`,
    userMessageID: sql`${replyInput.id}`,
  })) !== undefined
}

export async function completedReplyToUserMessage(
  sessionID: string,
  userMessageID: string,
  includeFailedReply: boolean,
): Promise<Message.WithParts | undefined> {
  return Database.transaction((db) => {
    const reply = latestReplyPosition(db, sessionID, userMessageID, completedReplyPredicateSql({
      data: sql`${MessageTable.data}`,
      messageID: sql`${MessageTable.id}`,
      userMessageID: sql`${replyInput.id}`,
      includeFailedReply,
    }))
    if (reply) return MessageStore.getInTransaction(db, { sessionID, messageID: reply.id })
  })
}

export function advancedFailedReplyID(sessionID: string, userMessageID: string): string | undefined {
  return Database.transaction((db) => {
    const data = sql`${MessageTable.data}`
    const failed = latestReplyPosition(db, sessionID, userMessageID, sql`
      ${completedAssistantForInput({ data, userMessageID: sql`${replyInput.id}` })}
      AND (json_extract(${data}, '$.finish') = 'error' OR json_type(${data}, '$.error') IS NOT NULL)
    `)
    if (!failed) return
    const position = timelineOrderKey({ domain: "message", time: failed.timeCreated, id: failed.id })
    if (MessageStore.hasUserMessageAfter(sessionID, position)) return failed.id
  })
}
