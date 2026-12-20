import {
  type ContextResponse,
  DEFAULT_READ_BEFORE,
  MAX_READ_NEIGHBORS,
  DEFAULT_READ_AFTER,
  DEFAULT_READ_MAX_CHARS,
  MIN_READ_MAX_CHARS,
  MAX_READ_MAX_CHARS,
  MAX_METADATA_PREVIEW_CHARS,
  type ContextMessage,
  HISTORICAL_EVIDENCE_AUTHORITY,
} from "./contracts"
import {
  clampInt,
  truncateUtf16Safe,
  safeSessionTitle,
  targetPage,
  fitResponseMetadata,
  requireResponseBudget,
} from "./budget"
import { Database, eq, and } from "@/storage/db"
import { visibleMessageFields, projectVisibleMessage } from "./projection"
import { SessionTable, MessageTable } from "@/session/session.sql"
import { visibleProjectMessage, loadSurroundingMessages } from "./context"

export function readContext(input: {
  projectId: string
  sessionID?: string
  messageID: string
  targetOffset?: number
  attachmentOffset?: number
  before?: number
  after?: number
  maxCharsPerMessage?: number
}): ContextResponse | null {
  const offset = clampInt(input.targetOffset, 0, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
  const attachmentOffset = clampInt(input.attachmentOffset, 0, 0, Number.MAX_SAFE_INTEGER)
  const before = clampInt(input.before, offset || attachmentOffset ? 0 : DEFAULT_READ_BEFORE, 0, MAX_READ_NEIGHBORS)
  const after = clampInt(input.after, offset || attachmentOffset ? 0 : DEFAULT_READ_AFTER, 0, MAX_READ_NEIGHBORS)
  const maxCharsPerMessage = clampInt(
    input.maxCharsPerMessage,
    DEFAULT_READ_MAX_CHARS,
    MIN_READ_MAX_CHARS,
    MAX_READ_MAX_CHARS,
  )

  return Database.transaction((db) => {
    const sourceRow = db
      .select({
        target: visibleMessageFields,
        session: {
          id: SessionTable.id,
          directory: SessionTable.directory,
          title: SessionTable.title,
          kind: SessionTable.kind,
          time_archived: SessionTable.time_archived,
          time_created: SessionTable.time_created,
          time_updated: SessionTable.time_updated,
        },
      })
      .from(MessageTable)
      .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
      .where(
        and(
          eq(MessageTable.id, input.messageID),
          input.sessionID === undefined ? undefined : eq(SessionTable.id, input.sessionID),
          visibleProjectMessage(input.projectId),
        ),
      )
      .get()
    if (!sourceRow) return null
    const { session, target } = sourceRow
    const scope = { projectID: input.projectId, directory: session.directory }

    const surrounding = loadSurroundingMessages(db, {
      sessionID: session.id,
      anchor: { id: target.id, time_created: target.time_created },
      before,
      after,
      maxChars: maxCharsPerMessage,
      scope,
    })

    const title = truncateUtf16Safe(safeSessionTitle(session.title), MAX_METADATA_PREVIEW_CHARS)
    const sessionSummary = {
      id: session.id,
      title: title.text,
      ...(title.truncated ? { titleTruncated: true, titleTotalChars: title.totalChars } : {}),
      kind: session.kind,
      archived: session.time_archived !== null,
      timeCreated: session.time_created,
      timeUpdated: session.time_updated,
    }

    const buildPayload = (
      messages: ContextMessage[],
      hasOlder: boolean,
      hasNewer: boolean,
      truncated: boolean,
    ): ContextResponse => ({
      authority: HISTORICAL_EVIDENCE_AUTHORITY,
      session: sessionSummary,
      targetMessageID: target.id,
      hasOlder,
      hasNewer,
      ...(truncated ? { truncated: true } : {}),
      oldestMessageID: messages[0]?.messageID ?? null,
      newestMessageID: messages.at(-1)?.messageID ?? null,
      messages,
    })

    const source = projectVisibleMessage(db, target, undefined, scope, attachmentOffset)
    let targetMessage = targetPage(source, offset, maxCharsPerMessage)
    let byteBudgetTruncated = title.truncated
    // `false` is one serialized byte longer than `true`; reserve the largest final flags.
    let targetPayload = fitResponseMetadata(buildPayload([targetMessage], false, false, byteBudgetTruncated))
    if (!targetPayload) {
      targetMessage = targetPage(source, offset, MIN_READ_MAX_CHARS)
      targetPayload = requireResponseBudget(buildPayload([targetMessage], false, false, true))
      byteBudgetTruncated = true
    }
    targetMessage = targetPayload.messages[0]!
    byteBudgetTruncated ||= Boolean(targetPayload.truncated)

    const keptBeforeReversed: ContextMessage[] = []
    const keptAfter: ContextMessage[] = []
    let olderIdx = surrounding.before.length - 1
    let newerIdx = 0
    let olderBlocked = false
    let newerBlocked = false

    // Budget only the incoming neighbor. A large attachment list must not hide
    // its source message or displace an already selected page of the target.
    function fitNeighbor(incoming: ContextMessage, side: "before" | "after") {
      const messages = [...keptBeforeReversed.slice().reverse(), targetMessage, ...keptAfter]
      if (side === "before") messages.unshift(incoming)
      else messages.push(incoming)
      const page = fitResponseMetadata(buildPayload(messages, false, false, true), incoming)
      const fitted = page?.messages.at(side === "before" ? 0 : -1)
      if (fitted?.metadataTruncated) byteBudgetTruncated = true
      return fitted
    }

    // Expand outward from the target message while preserving a strictly contiguous timeline under MAX_RESPONSE_BYTES.
    while ((!olderBlocked && olderIdx >= 0) || (!newerBlocked && newerIdx < surrounding.after.length)) {
      if (!newerBlocked && newerIdx < surrounding.after.length) {
        const nextAfter = fitNeighbor(surrounding.after[newerIdx]!, "after")
        if (nextAfter) {
          keptAfter.push(nextAfter)
          newerIdx += 1
        } else {
          newerBlocked = true
          byteBudgetTruncated = true
        }
      }
      if (!olderBlocked && olderIdx >= 0) {
        const nextBefore = fitNeighbor(surrounding.before[olderIdx]!, "before")
        if (nextBefore) {
          keptBeforeReversed.push(nextBefore)
          olderIdx -= 1
        } else {
          olderBlocked = true
          byteBudgetTruncated = true
        }
      }
    }

    const messages = [...keptBeforeReversed.reverse(), targetMessage, ...keptAfter]
    const hasOlder = surrounding.hasOlder || olderIdx >= 0
    const hasNewer = surrounding.hasNewer || newerIdx < surrounding.after.length
    return requireResponseBudget(buildPayload(messages, hasOlder, hasNewer, byteBudgetTruncated))
  })
}
