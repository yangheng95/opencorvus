import { type AgentActivityRecord } from "../../utils/agent-activity"
import { normalizeAgentRole } from "../../utils/message"
import { cancelledTaskExecutionEndedAt, type BoardSource } from "../board"
import { renderedConversationCardTargetForMessage } from "../../services/tree-writer"
import {
  compareTimelineOrderKeys,
  requireTimelineOrderKey,
  requireTimelineOrderKeyDomain,
} from "../../utils/timeline-order"
import { type ConversationAgentActivityItem } from "@opencorvus-ai/transport-protocol"
import {
  type ConversationAgentSessionView,
  type ConversationAgentMessageView,
  type ConversationAgentView,
  type ConversationAgentTargetRecord,
  type AgentRenderedTarget,
  type AgentProjectedRecordTarget,
  mergeConversationAgentActivity,
  requireTodoList,
  newerTodoSnapshot,
  newerInputPreview,
} from "./model"

export function recordForSource(source: BoardSource | null, record: AgentActivityRecord): AgentActivityRecord {
  const projected = recordWithCurrentProjection(record)
  if (projected.status !== "running" && projected.status !== "pending" && projected.status !== "unobserved") {
    return projected
  }
  // Destructive control preserves historical lifecycle facts. Its own durable
  // cancellation boundary ends their display without inventing a worker result.
  const endedAt = cancelledTaskExecutionEndedAt(source, projected.startedAt)
  if (endedAt === undefined) return projected
  return {
    ...projected,
    status: "skipped",
    completedAt: endedAt,
    lastObservedAt: Math.max(projected.lastObservedAt, endedAt),
  }
}

export function agentRenderedTargetFromProjection(target: {
  cardID?: string
  renderedCardID: string
}): AgentRenderedTarget {
  return {
    ...(target.cardID ? { cardID: target.cardID } : {}),
    renderedCardID: target.renderedCardID,
  }
}

export function renderedTargetForMessage(message: ConversationAgentMessageView): AgentRenderedTarget | null {
  const messageID = String(message?.messageID || "")
  if (!messageID) return null
  const orderKey = requireTimelineOrderKeyDomain(
    message?.orderKey,
    `conversation agent message ${messageID}`,
    "message",
  )
  const target = renderedConversationCardTargetForMessage(messageID)
  if (!target) return null
  if (target.orderKey !== orderKey) {
    throw new Error(`conversation agent message ${messageID} orderKey drift between rail view and tree-writer target`)
  }
  return agentRenderedTargetFromProjection(target)
}

export function sessionDisplayMessageID(session: ConversationAgentSessionView): string {
  const explicit = String(session?.lastDisplayMessageID || "")
  if (explicit) return explicit
  const messageIDs = Array.isArray(session?.messageIDs) ? session.messageIDs : []
  const lastMessageID = messageIDs.at(-1)
  return typeof lastMessageID === "string" ? lastMessageID : ""
}

export function renderedTargetForSession(
  session: ConversationAgentSessionView,
  stage: string,
): AgentRenderedTarget | null {
  const messageID = sessionDisplayMessageID(session)
  if (!messageID) return null
  if (!stage) return null
  const target = renderedConversationCardTargetForMessage(messageID)
  return target ? agentRenderedTargetFromProjection(target) : null
}

export function agentRecordFromSession(session: ConversationAgentSessionView): AgentActivityRecord | null {
  const executionID = String(session?.executionID || session?.inputMessageID || session?.sessionID || "")
  const sessionID = String(session?.sessionID || "")
  const rawStage = String(session?.stage || "")
  const agentID = String(session?.agentID || "")
  const stage = normalizeAgentRole(rawStage)
  const startedAt = Number(session?.firstObservedAt ?? session?.firstMessageTime ?? 0)
  const orderKey = requireTimelineOrderKey(session?.orderKey, `conversation agent session ${sessionID}`)
  if (!sessionID) throw new Error("conversation agent session missing sessionID")
  if (!stage) throw new Error(`conversation agent session ${sessionID} missing stage`)
  if (rawStage === "filtered") {
    throw new Error(`conversation agent session ${sessionID} uses the retired hidden stage`)
  }
  if (stage === "user") return null
  if (!agentID) throw new Error(`conversation agent session ${sessionID} missing agentID`)
  if (!(startedAt > 0)) throw new Error(`conversation agent session ${sessionID} missing positive observed time`)
  const target = renderedTargetForSession(session, stage)
  const lastDisplayMessageID = sessionDisplayMessageID(session)
  const targetMessageID = lastDisplayMessageID
  const targetObservedAt = targetMessageID ? Math.max(0, Number(session?.lastMessageTime ?? 0)) : 0
  const lastObservedAt = Math.max(startedAt, Number(session?.lastObservedAt ?? session?.lastMessageTime ?? 0))
  const status = session.status || "unobserved"
  const inputPreviewText = String(session?.inputPreview?.text || "").trim()
  const terminal = status === "completed" || status === "error" || status === "skipped"
  const todos =
    session.todos === undefined ? [] : requireTodoList(session.todos, `conversation agent session ${sessionID}`)
  const todoUpdatedAt = session.todoUpdatedAt === undefined ? 0 : Number(session.todoUpdatedAt)
  if (!Number.isInteger(todoUpdatedAt) || todoUpdatedAt < 0) {
    throw new Error(`conversation agent session ${sessionID} has invalid todoUpdatedAt`)
  }
  return {
    id: executionID,
    inputMessageID: String(session?.inputMessageID || "") || undefined,
    messageIDs: Array.isArray(session?.messageIDs) ? [...session.messageIDs] : [],
    sessionID,
    parentSessionID: String(session?.parentSessionID || ""),
    agentID: agentID,
    ...(session?.memberName ? { memberName: session.memberName } : {}),
    ...(session?.memberResponsibility ? { memberResponsibility: session.memberResponsibility } : {}),
    ...(session?.memberBoundary ? { memberBoundary: session.memberBoundary } : {}),
    ...(Array.isArray(session?.memberOwnedPaths) && session.memberOwnedPaths.length > 0
      ? { memberOwnedPaths: [...session.memberOwnedPaths] }
      : {}),
    stage,
    rawStage,
    viewSource: "hydrate",
    lifecycleObservedAt: lastObservedAt,
    status,
    activity: Array.isArray(session.activity) ? session.activity : [],
    todos,
    todoUpdatedAt,
    errorReason: String(session.errorReason || "").trim() || undefined,
    orderKey,
    startedAt,
    lastObservedAt,
    ...(terminal ? { completedAt: lastObservedAt } : {}),
    attempts: 1,
    depth: 0,
    targetMessageID,
    ...(targetObservedAt > 0 ? { targetObservedAt } : {}),
    ...(inputPreviewText && session.inputPreview
      ? {
          inputPreview: {
            text: inputPreviewText,
            messageID: session.inputPreview.messageID,
            observedAt: session.inputPreview.observedAt,
            source: "user_message",
          },
        }
      : {}),
    ...(target ? { ...target } : {}),
  }
}

export function projectedTargetForRecord(record: {
  sessionID: string
  targetMessageID?: string
}): AgentProjectedRecordTarget | null {
  const targetMessageID = String(record.targetMessageID || "")
  if (targetMessageID) {
    const target = renderedConversationCardTargetForMessage(targetMessageID)
    if (target) {
      return {
        orderKey: target.orderKey,
        targetMessageID,
        target: agentRenderedTargetFromProjection(target),
      }
    }
  }
  return null
}

export function requireProjectedTargetForRecord(
  record: {
    sessionID: string
    targetMessageID?: string
  },
  label: string,
): AgentProjectedRecordTarget {
  const projected = projectedTargetForRecord(record)
  if (!projected) throw new Error(`${label} has no current tree-writer projection`)
  return projected
}

export function clearRecordTarget(record: AgentActivityRecord): AgentActivityRecord {
  const { cardID: _cardID, renderedCardID: _renderedCardID, targetObservedAt: _targetObservedAt, ...rest } = record
  return {
    ...rest,
    targetMessageID: "",
  }
}

export function clearRecordRenderedProjection(record: AgentActivityRecord): AgentActivityRecord {
  const { cardID: _cardID, renderedCardID: _renderedCardID, ...rest } = record
  return { ...rest }
}

export function canonicalTargetObservedAt(
  record: Pick<AgentActivityRecord, "targetMessageID" | "targetObservedAt" | "lastObservedAt">,
): number {
  if (!String(record.targetMessageID || "")) return 0
  const explicit = Number(record.targetObservedAt || 0)
  if (Number.isFinite(explicit) && explicit > 0) return explicit
  const fallback = Number(record.lastObservedAt || 0)
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0
}

export function recordWithCurrentProjection(record: AgentActivityRecord): AgentActivityRecord {
  const projected = projectedTargetForRecord(record)
  if (!projected) {
    return record.targetMessageID || record.cardID || record.renderedCardID ? clearRecordTarget(record) : record
  }
  const targetMessageID = String(projected.targetMessageID || record.targetMessageID || "")
  const targetObservedAt = targetMessageID ? canonicalTargetObservedAt(record) : 0
  if (
    record.targetMessageID === targetMessageID &&
    Number(record.targetObservedAt || 0) === targetObservedAt &&
    record.cardID === projected.target.cardID &&
    record.renderedCardID === projected.target.renderedCardID
  ) {
    return record
  }
  return {
    ...record,
    targetMessageID,
    ...(targetObservedAt > 0 ? { targetObservedAt } : {}),
    cardID: projected.target.cardID,
    renderedCardID: projected.target.renderedCardID,
  }
}

export function recordWithCurrentProjectionPreservingCanonicalTarget(record: AgentActivityRecord): AgentActivityRecord {
  const projected = projectedTargetForRecord(record)
  if (!projected) {
    return record.targetMessageID || record.cardID || record.renderedCardID
      ? clearRecordRenderedProjection(record)
      : record
  }
  const targetMessageID = String(projected.targetMessageID || record.targetMessageID || "")
  const targetObservedAt = targetMessageID ? canonicalTargetObservedAt(record) : 0
  return {
    ...record,
    targetMessageID,
    ...(targetObservedAt > 0 ? { targetObservedAt } : {}),
    cardID: projected.target.cardID,
    renderedCardID: projected.target.renderedCardID,
  }
}

export function mergeTargetIntoRecord(
  existing: AgentActivityRecord,
  target: ConversationAgentTargetRecord,
): AgentActivityRecord {
  if (existing.agentID !== target.agentID) {
    throw new Error(
      `conversation agent session ${existing.sessionID} agentID drift: ${existing.agentID} -> ${target.agentID}`,
    )
  }
  const incomingProjection = requireProjectedTargetForRecord(target, `conversation agent target ${target.sessionID}`)
  const existingProjection = projectedTargetForRecord(existing)
  const replaceTarget =
    !existingProjection ||
    compareTimelineOrderKeys(
      incomingProjection.orderKey,
      existingProjection.orderKey,
      `conversation agent target ${existing.sessionID}`,
    ) >= 0
  const existingOrderKey = requireTimelineOrderKey(existing.orderKey, `conversation agent record ${existing.sessionID}`)
  const incomingOrderKey = requireTimelineOrderKey(
    incomingProjection.orderKey,
    `conversation agent target ${target.sessionID} projection`,
  )
  return {
    ...existing,
    orderKey:
      compareTimelineOrderKeys(incomingOrderKey, existingOrderKey, "conversation agent merge") < 0
        ? incomingOrderKey
        : existingOrderKey,
    startedAt: Math.min(existing.startedAt, target.startedAt),
    lastObservedAt: Math.max(existing.lastObservedAt, target.lastObservedAt),
    parentSessionID: target.parentSessionID || existing.parentSessionID,
    agentID: existing.agentID,
    stage: target.stage || existing.stage,
    rawStage: target.rawStage || existing.rawStage,
    viewSource: target.viewSource || existing.viewSource,
    ...(replaceTarget
      ? {
          targetMessageID: incomingProjection.targetMessageID || target.targetMessageID || "",
          ...(incomingProjection.targetMessageID && (target.targetObservedAt || 0) > 0
            ? { targetObservedAt: target.targetObservedAt }
            : {}),
          cardID: incomingProjection.target.cardID,
          renderedCardID: incomingProjection.target.renderedCardID,
        }
      : existingProjection
        ? {
            targetMessageID: existingProjection.targetMessageID || existing.targetMessageID || "",
            ...(existingProjection.targetMessageID && canonicalTargetObservedAt(existing) > 0
              ? { targetObservedAt: canonicalTargetObservedAt(existing) }
              : {}),
            cardID: existingProjection.target.cardID,
            renderedCardID: existingProjection.target.renderedCardID,
          }
        : {}),
  }
}

export function agentTargetRecordsFromMessages(
  messages: ConversationAgentMessageView[],
): ConversationAgentTargetRecord[] {
  const byOccurrence = new Map<string, ConversationAgentTargetRecord>()
  for (const message of messages) {
    const sessionID = String(message?.sessionID || "")
    const inputMessageID = String(message?.inputMessageID || "")
    const sessionAgentID = String(message?.sessionAgentID || "")
    const participantAgentID = String(message?.agentID || "")
    if (!inputMessageID) {
      throw new Error(`conversation agent message ${String(message?.messageID || "<unknown>")} missing inputMessageID`)
    }
    if (!sessionAgentID) {
      throw new Error(`conversation agent message ${String(message?.messageID || "<unknown>")} missing sessionAgentID`)
    }
    if (!participantAgentID) {
      throw new Error(`conversation agent message ${String(message?.messageID || "<unknown>")} missing agentID`)
    }
    const rawStage = String(message?.stage || "")
    const stage = normalizeAgentRole(rawStage)
    const observedAt = Number(message?.time || 0)
    const orderKey = requireTimelineOrderKeyDomain(
      message?.orderKey,
      `conversation agent message ${message?.messageID || ""}`,
      "message",
    )
    if (rawStage === "filtered") {
      throw new Error(
        `conversation agent message ${String(message?.messageID || "<unknown>")} uses the retired hidden stage`,
      )
    }
    if (!sessionID || !stage || stage === "user" || !(observedAt > 0)) {
      continue
    }
    const target = renderedTargetForMessage(message)
    if (!target) continue
    const existing = byOccurrence.get(inputMessageID)
    if (!existing) {
      byOccurrence.set(inputMessageID, {
        inputMessageID,
        sessionID,
        parentSessionID: String(message?.parentSessionID || ""),
        agentID: sessionAgentID,
        stage,
        rawStage,
        orderKey,
        startedAt: observedAt,
        lastObservedAt: observedAt,
        targetMessageID: String(message.messageID || ""),
        targetObservedAt: observedAt,
        ...target,
      })
      continue
    }
    if (existing.agentID !== sessionAgentID) {
      throw new Error(`conversation agent session ${sessionID} agentID drift: ${existing.agentID} -> ${sessionAgentID}`)
    }
    const isLatestTarget =
      compareTimelineOrderKeys(orderKey, existing.orderKey, "conversation agent message target") >= 0
    existing.startedAt = Math.min(existing.startedAt, observedAt)
    existing.lastObservedAt = Math.max(existing.lastObservedAt, observedAt)
    if (isLatestTarget) {
      existing.orderKey = orderKey
      existing.stage = stage
      existing.rawStage = rawStage
      existing.parentSessionID = String(message?.parentSessionID || existing.parentSessionID || "")
      existing.targetMessageID = String(message.messageID || "")
      existing.targetObservedAt = observedAt
      existing.cardID = target.cardID
      existing.renderedCardID = target.renderedCardID
    }
  }
  return [...byOccurrence.values()]
}

export function targetRecordFromCurrentRecord(record: AgentActivityRecord): ConversationAgentTargetRecord | null {
  const projected = projectedTargetForRecord(record)
  if (!projected) return null
  return {
    inputMessageID: record.inputMessageID || record.id,
    sessionID: record.sessionID,
    parentSessionID: record.parentSessionID,
    agentID: record.agentID,
    stage: record.stage,
    rawStage: record.rawStage,
    orderKey: projected.orderKey,
    startedAt: record.startedAt,
    lastObservedAt: record.lastObservedAt,
    targetMessageID: projected.targetMessageID,
    targetObservedAt: projected.targetMessageID ? canonicalTargetObservedAt(record) : undefined,
    ...(projected.target.cardID ? { cardID: projected.target.cardID } : {}),
    renderedCardID: projected.target.renderedCardID,
  }
}

export function mergeHydratedRecordWithCurrentRecord(
  hydrated: AgentActivityRecord,
  current: AgentActivityRecord,
  snapshotSequence: number | undefined,
  changedAfterSnapshot: (part: ConversationAgentActivityItem) => boolean,
): AgentActivityRecord {
  const keepCurrentLifecycle = snapshotSequence !== undefined && (current.lifecycleSequence ?? 0) > snapshotSequence
  const status = keepCurrentLifecycle ? current.status : hydrated.status
  const todoSnapshot = newerTodoSnapshot(
    { todos: hydrated.todos, todoUpdatedAt: hydrated.todoUpdatedAt },
    { todos: current.todos, todoUpdatedAt: current.todoUpdatedAt },
  )
  let merged: AgentActivityRecord = {
    ...hydrated,
    viewSource: current.viewSource,
    lifecycleOrderKey: keepCurrentLifecycle ? current.lifecycleOrderKey : undefined,
    lifecycleObservedAt: keepCurrentLifecycle ? current.lifecycleObservedAt : hydrated.lifecycleObservedAt,
    lifecycleSequence: keepCurrentLifecycle ? current.lifecycleSequence : snapshotSequence,
    transcriptSequence: current.transcriptSequence,
    parentSessionID: hydrated.parentSessionID || current.parentSessionID,
    memberName: hydrated.memberName || current.memberName,
    memberResponsibility: hydrated.memberResponsibility || current.memberResponsibility,
    memberBoundary: hydrated.memberBoundary || current.memberBoundary,
    memberOwnedPaths: hydrated.memberOwnedPaths?.length ? hydrated.memberOwnedPaths : current.memberOwnedPaths,
    startedAt: Math.min(hydrated.startedAt, current.startedAt),
    lastObservedAt: Math.max(hydrated.lastObservedAt, current.lastObservedAt),
    attempts: Math.max(hydrated.attempts, current.attempts),
    orderKey:
      compareTimelineOrderKeys(current.orderKey, hydrated.orderKey, "conversation agent hydrate merge") < 0
        ? current.orderKey
        : hydrated.orderKey,
    model: hydrated.model || current.model,
    activity: mergeConversationAgentActivity(
      hydrated.activity.filter((part) => !changedAfterSnapshot(part)),
      current.activity.filter(changedAfterSnapshot),
    ),
    ...todoSnapshot,
    errorReason:
      status === "error"
        ? keepCurrentLifecycle
          ? current.errorReason || hydrated.errorReason
          : hydrated.errorReason || current.errorReason
        : undefined,
    inputPreview: newerInputPreview(hydrated.inputPreview, current.inputPreview),
    status,
    completedAt: keepCurrentLifecycle ? current.completedAt : hydrated.completedAt,
  }
  const currentTarget = targetRecordFromCurrentRecord(current)
  if (currentTarget) merged = mergeTargetIntoRecord(merged, currentTarget)
  const hydratedTargetMessageID = String(hydrated.targetMessageID || "")
  const currentTargetMessageID = String(current.targetMessageID || "")
  const hydratedTargetObservedAt = canonicalTargetObservedAt(hydrated)
  const currentTargetObservedAt = canonicalTargetObservedAt(current)
  if (currentTargetMessageID && (!hydratedTargetMessageID || currentTargetObservedAt > hydratedTargetObservedAt)) {
    merged = {
      ...merged,
      targetMessageID: currentTargetMessageID,
      ...(currentTargetObservedAt > 0 ? { targetObservedAt: currentTargetObservedAt } : {}),
    }
  } else if (hydratedTargetMessageID) {
    merged = {
      ...merged,
      targetMessageID: hydratedTargetMessageID,
      ...(hydratedTargetObservedAt > 0 ? { targetObservedAt: hydratedTargetObservedAt } : {}),
    }
  }
  return recordWithCurrentProjectionPreservingCanonicalTarget(merged)
}

export function validateConversationAgentView(
  view: ConversationAgentView,
  options: { rootSessionID?: string } = {},
): void {
  const executionIDs = new Set<string>()
  const records = (Array.isArray(view?.sessions) ? view.sessions : [])
    .map(agentRecordFromSession)
    .filter((candidate): candidate is AgentActivityRecord => !!candidate)
  const recordsBySession = new Map<string, AgentActivityRecord>()
  for (const record of records) {
    if (executionIDs.has(record.id)) {
      throw new Error(`conversation agent hydrate contains duplicate execution ${record.id}`)
    }
    executionIDs.add(record.id)
    recordsBySession.set(record.sessionID, recordsBySession.get(record.sessionID) ?? record)
  }
  const topLevelExecutionIDs = Array.isArray(view?.topLevelExecutionIDs) ? view.topLevelExecutionIDs : undefined
  if (!topLevelExecutionIDs) throw new Error("conversation agent hydrate is missing topLevelExecutionIDs")
  const expectedTopLevelExecutionIDs = (Array.isArray(view?.sessions) ? view.sessions : [])
    .filter((session) => session?.placement === "top_level" && Boolean(session?.executionID))
    .map((session) => String(session.executionID))
  if (
    topLevelExecutionIDs.length !== expectedTopLevelExecutionIDs.length ||
    topLevelExecutionIDs.some((executionID, index) => executionID !== expectedTopLevelExecutionIDs[index])
  ) {
    throw new Error("conversation agent hydrate topLevelExecutionIDs do not match projected executions")
  }
  const rootSessionID = String(options.rootSessionID || "").trim()
  if (rootSessionID) {
    const rootRecord = recordsBySession.get(rootSessionID)
    if (rootRecord && String(rootRecord.parentSessionID || "").trim()) {
      throw new Error(`conversation agent hydrate root session ${rootSessionID} must not have a parent`)
    }
    for (const record of records) {
      const visited = new Set<string>()
      let cursor = record.sessionID
      while (cursor !== rootSessionID) {
        if (visited.has(cursor)) {
          throw new Error(`conversation agent hydrate contains parent cycle at session ${cursor}`)
        }
        visited.add(cursor)
        const current = recordsBySession.get(cursor)
        const parentSessionID = String(current?.parentSessionID || "").trim()
        if (!parentSessionID) {
          throw new Error(
            `conversation agent hydrate session ${record.sessionID} is not anchored to root ${rootSessionID}`,
          )
        }
        cursor = parentSessionID
      }
    }
  }
  agentTargetRecordsFromMessages(Array.isArray(view?.messages) ? view.messages : [])
}
