import { sql, type SQL } from "drizzle-orm"
import { Database } from "@/storage/db"
import { Message } from "./message"
import { isOrdinaryAssistantInfo } from "./message-schema"
export { isOrdinaryAssistantInfo } from "./message-schema"
import { ProcessExecutionInterruptedError, ProcessExecutionInterruptedPhase } from "./process-execution-interrupted-error"
import { TOOL_RESULT_CONTROL_METADATA_KEY, toolResultControl } from "./tool-result-control"

const DELIVERY_NON_TEXT_PART_TYPES = [
  "tool",
  "file",
  "interactive-artifact",
  "patch",
  "source-url",
  "source-document",
  "source-file",
] as const

export function hasAssistantDeliveryEvidence(
  message: Pick<Message.Assistant, "structured">,
  parts: readonly Message.Part[],
): boolean {
  if (message.structured !== undefined) return true
  return parts.some(
    (part) =>
      (part.type === "text" && part.text.trim().length > 0) ||
      (DELIVERY_NON_TEXT_PART_TYPES as readonly string[]).includes(part.type),
  )
}

export function isEmptyProviderStop(
  message: Pick<Message.Assistant, "id" | "finish" | "error" | "summary" | "author" | "structured">,
  parts: readonly Message.Part[],
): boolean {
  if (
    message.error !== undefined ||
    message.summary === true ||
    message.author === "compaction" ||
    !message.finish ||
    message.finish === "error" ||
    message.finish === "interrupted" ||
    message.finish === "tool-calls"
  ) {
    return false
  }
  const hasStepFinish = parts.some((part) => part.type === "step-finish")
  return hasStepFinish && !hasAssistantDeliveryEvidence(message, parts) && !hasPrecedingPublication(message)
}

// Resolve adjacency before inspecting the result. A retry must never reach
// across an intervening failure, other input or unrelated tool step.
function previousAssistantID(step: SQL): SQL {
  return sql`(
    SELECT prior.id FROM message AS prior
    WHERE prior.session_id = ${step}.session_id
      AND (prior.time_created, prior.id) < (${step}.time_created, ${step}.id)
      AND json_extract(prior.data, '$.role') = 'assistant'
    ORDER BY prior.time_created DESC, prior.id DESC LIMIT 1
  )`
}

function completedToolStepForReply(step: SQL): SQL {
  return sql`(
    json_extract(${step}.data, '$.parentID') = json_extract(final_step.data, '$.parentID')
    AND json_extract(${step}.data, '$.acceptedInputMessageIDs') IS json_extract(final_step.data, '$.acceptedInputMessageIDs')
    AND json_extract(${step}.data, '$.activationID') IS json_extract(final_step.data, '$.activationID')
    AND json_extract(${step}.data, '$.author') = json_extract(final_step.data, '$.author')
    AND json_extract(${step}.data, '$.agent') = json_extract(final_step.data, '$.agent')
    AND json_extract(${step}.data, '$.finish') = 'tool-calls'
    AND json_extract(${step}.data, '$.time.completed') IS NOT NULL
    AND json_type(${step}.data, '$.error') IS NULL
    AND coalesce(json_extract(${step}.data, '$.summary'), 0) <> 1
  )`
}

// A Mission may record completion in its own tool step between publication
// and the silent stop. That receipt alone is never delivery evidence.
function precedingPublicationSql(messageID: SQL): SQL {
  const previous = sql`previous_step`
  return sql`EXISTS (
    SELECT 1 FROM message AS final_step
    JOIN message AS previous_step ON previous_step.id = ${previousAssistantID(sql`final_step`)}
    JOIN message AS publisher ON publisher.id = CASE
      WHEN json_extract(previous_step.data, '$.author') = 'mission' AND EXISTS (
        SELECT 1 FROM session AS owner
        JOIN tool_part_request AS completion ON completion.message_id = previous_step.id
        JOIN tool_part_outcome AS receipt ON receipt.request_part_id = completion.id
        WHERE owner.id = previous_step.session_id AND owner.kind = 'mission'
          AND json_extract(completion.data, '$.tool') = 'panel_complete_mission'
          AND json_extract(receipt.data, '$.outcome') = 'completed'
          AND NOT EXISTS (
            SELECT 1 FROM tool_part_request AS sibling
            WHERE sibling.message_id = previous_step.id AND sibling.id <> completion.id
          )
      ) THEN ${previousAssistantID(previous)}
      ELSE previous_step.id
    END
    JOIN part AS publication ON publication.message_id = publisher.id
    JOIN interactive_artifact AS artifact ON artifact.message_id = publisher.id
      AND artifact.id = json_extract(publication.data, '$.artifactID')
    JOIN tool_part_request AS request ON request.message_id = publisher.id
      AND request.id = json_extract(publication.data, '$.toolPartID')
    JOIN tool_part_outcome AS outcome ON outcome.request_part_id = request.id
    WHERE final_step.id = ${messageID}
      AND ${completedToolStepForReply(previous)}
      AND ${completedToolStepForReply(sql`publisher`)}
      AND json_extract(publication.data, '$.type') = 'interactive-artifact'
      AND json_extract(outcome.data, '$.outcome') = 'completed'
  )`
}

function hasPrecedingPublication(message: Pick<Message.Assistant, "id" | "finish">): boolean {
  if (message.finish !== "stop") return false
  return Database.use(db =>
    db.get<{ found: number }>(sql`SELECT ${precedingPublicationSql(sql`${message.id}`)} AS found`)?.found === 1,
  )
}

function deliveryEvidencePartExistsSql(messageID: SQL): SQL {
  const nonTextTypes = sql.join(
    DELIVERY_NON_TEXT_PART_TYPES.map((type) => sql`${type}`),
    sql`, `,
  )
  return sql`(
    EXISTS (
      SELECT 1 FROM tool_part_request AS reply_tool_request
      WHERE reply_tool_request.message_id = ${messageID}
    )
    OR EXISTS (
      SELECT 1 FROM part AS reply_delivery_part
      WHERE reply_delivery_part.message_id = ${messageID}
        AND (
          (json_extract(reply_delivery_part.data, '$.type') = 'text'
            AND length(trim(coalesce(json_extract(reply_delivery_part.data, '$.text'), ''), char(9, 10, 11, 12, 13, 32))) > 0)
          OR json_extract(reply_delivery_part.data, '$.type') IN (${nonTextTypes})
        )
    )
  )`
}

export function hasPersistedAssistantDeliveryEvidence(
  message: Pick<Message.Assistant, "id" | "structured" | "finish">,
): boolean {
  if (message.structured !== undefined) return true
  const row = Database.use((db) =>
    db.get<{ found: number }>(sql`SELECT ${deliveryEvidencePartExistsSql(sql`${message.id}`)} AS found`),
  )
  return row?.found === 1 || hasPrecedingPublication(message)
}

function emptyProviderStopSql(input: { data: SQL; messageID: SQL }): SQL {
  return sql`(
    json_type(${input.data}, '$.structured') IS NULL
    AND EXISTS (
      SELECT 1 FROM part AS reply_step_part
      WHERE reply_step_part.message_id = ${input.messageID}
        AND json_extract(reply_step_part.data, '$.type') = 'step-finish'
    )
    AND NOT ${deliveryEvidencePartExistsSql(input.messageID)}
    AND NOT (json_extract(${input.data}, '$.finish') = 'stop' AND ${precedingPublicationSql(input.messageID)})
  )`
}

export function isProcessExecutionInterruptedReply(
  message: Pick<Message.Assistant, "finish" | "error">,
): boolean {
  return message.finish === "error" && ProcessExecutionInterruptedError.isInstance(message.error)
}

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
    AND coalesce(json_extract(${input.data},'$.author'),'')<>'compaction'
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
    ${
      input.includeFailedReply
        ? sql``
        : sql`AND json_extract(${input.data},'$.finish') NOT IN ('error','interrupted')
          AND json_type(${input.data},'$.error') IS NULL
          AND NOT ${emptyProviderStopSql({ data: input.data, messageID: input.messageID })}`
    }
  )`
}

/** A completed business error settles its wake. Only the runtime's exact
 * process-interruption receipt leaves physical recovery work. */
export function settledRecoveryReplyPredicateSql(input: {
  data: SQL
  messageID: SQL
  userMessageID: SQL
}): SQL {
  const allowedPhases = sql.join(
    ProcessExecutionInterruptedPhase.options.map((phase) => sql`${phase}`),
    sql`, `,
  )
  return sql`(
    ${completedReplyPredicateSql({ ...input, includeFailedReply: true })}
    AND NOT coalesce((
      json_extract(${input.data}, '$.finish') = 'error'
      AND json_extract(${input.data}, '$.error.name') = ${ProcessExecutionInterruptedError.name}
      AND json_type(${input.data}, '$.error') = 'object'
      AND (SELECT count(*) FROM json_each(json_extract(${input.data}, '$.error'))) = 2
      AND json_type(${input.data}, '$.error.data') = 'object'
      AND json_type(${input.data}, '$.error.data.message') = 'text'
      AND length(json_extract(${input.data}, '$.error.data.message')) > 0
      AND (
        (SELECT count(*) FROM json_each(json_extract(${input.data}, '$.error.data'))) = 1
        OR (
          (SELECT count(*) FROM json_each(json_extract(${input.data}, '$.error.data'))) = 2
          AND json_type(${input.data}, '$.error.data.phase') = 'text'
          AND json_extract(${input.data}, '$.error.data.phase') IN (${allowedPhases})
        )
      )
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
    isOrdinaryAssistantInfo(message.info) &&
    Message.acceptsInputMessage(message.info, userMessageID) &&
    message.info.time.completed !== undefined &&
    Boolean(message.info.finish) &&
    (message.info.finish !== "tool-calls" || committedTurnControl)
  )
}

export function unfinishedToolStep(message: Message.WithParts | undefined) {
  if (message?.info.role !== "assistant") return
  const { info } = message
  if (info.finish !== "tool-calls" || info.author === "compaction" || info.copySources || info.summary || info.error) return
  if (!isSettledReplyToUserMessage(message, info.parentID)) return info
}

export function isCompletedReplyToUserMessage(
  message: Message.WithParts,
  userMessageID: string,
): message is Message.WithParts & { info: Message.Assistant } {
  return (
    isSettledReplyToUserMessage(message, userMessageID) &&
    message.info.finish !== "error" &&
    message.info.finish !== "interrupted" &&
    message.info.error === undefined &&
    !isEmptyProviderStop(message.info, message.parts)
  )
}
