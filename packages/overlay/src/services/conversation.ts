import { batch, createSignal } from "solid-js"
import {
  apiJson,
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { directoryScopedPath } from "./task-path"
import {
  applyEvent as replayTaskEventToTree,
  applyConversationTurnArtifacts,
  commitPreparedConversationView,
  commitStandalonePermissionInteractions,
  commitStandaloneQuestionInteractions,
  deferConversationTreeProjection,
  prepareConversationView,
  replaceStandaloneInteractions,
  resetWriter,
  validateConversationBoardInteractions,
} from "./tree-writer"
import {
  boardStore,
  setBoardStore,
  setBoardData,
  setTaskSequence,
  activeTaskID,
  activeSessionID,
  type BoardSource,
  validateBoardData,
} from "../store/board"
import { cardTreeStore, publishedCardTreeVersion, setHydratedRewindCursor } from "../store/card-tree"
import {
  attachConversationAgentViewTargets,
  clearConversationAgentRenderedTargets,
  conversationAgentRecordsForSource,
  hydrateConversationAgentView,
  resetConversationAgentView,
  type ConversationAgentView,
  validateConversationAgentView,
} from "../store/conversation-agents"
import {
  recordSelectedTaskSseEventActivity,
  recordSelectedTaskSseSnapshot,
  selectedTaskSseActivityAt,
} from "./task-runtime-activity"
import { formatErrorDetails } from "./diagnostics"
import { AppLog } from "../utils/log"
import { isSubagentActivityRecord } from "../utils/subagent-presentation"
import { applySessionInboxView, isSessionInboxView } from "../store/session-inbox"
import { conversationEventOwner } from "./event-policy"
import { conversationHistoryPath } from "./conversation-history-path"
import { captureMainReadingPosition } from "../store/conversation-ui"
import { ConversationHistoryPageReader } from "./conversation-history-page-reader"
import { preparePermissionInteractions } from "../utils/permission-interaction"
import { prepareQuestionSnapshot } from "../utils/question-interaction"
import { publishSubagentConversationUpdate } from "./subagent-conversation"

type EventReplay = {
  cursor: number
  latestSequence: number
  complete: boolean
  limit: number
  sinceTimestamp: number | null
}

type HistoryState = {
  oldestTimestamp: number | null
  oldestOrderKey: string | null
  oldestMessageID: string | null
  hasMore: boolean
  limit: number
}

const INITIAL_CONVERSATION_TAIL_LIMIT = 80
const CONVERSATION_HISTORY_PAGE_LIMIT = 160
const historyPageReader = new ConversationHistoryPageReader()

let replayEpoch = 0
let replayAbort: AbortController | null = null
let historyEpoch = 0
let historyAbort: AbortController | null = null
let tailMergeEpoch = 0
let tailMergeAbort: AbortController | null = null
let historySource: BoardSource | null = null
let historyAuthority: ApiAuthority | null = null
const [historyState, setHistoryState] = createSignal<HistoryState>({
  oldestTimestamp: null,
  oldestOrderKey: null,
  oldestMessageID: null,
  hasMore: false,
  limit: CONVERSATION_HISTORY_PAGE_LIMIT,
})
let historyLoading = false
const sourceDirectoryByKey = new Map<string, string>()

export function selectedConversationHasVisibleItems(): boolean {
  publishedCardTreeVersion()
  return (
    cardTreeStore.order.length > 0 ||
    conversationAgentRecordsForSource(boardStore.selectedSource).some(isSubagentActivityRecord)
  )
}

function logConversationAsyncError(
  context: string,
  error: unknown,
  extra: { taskID?: string; sessionID?: string; source?: string } = {},
): void {
  AppLog.error("conversation", context, {
    ...extra,
    error: formatErrorDetails(error),
    diagnosticID: `conversation:${context}:${extra.taskID || extra.sessionID || "global"}`,
    diagnosticTitle: "Conversation update failed",
    diagnosticMessage: context,
    diagnosticDetails: formatErrorDetails(error),
  })
}

export function cancelConversationReplay(): void {
  captureMainReadingPosition()
  replayEpoch += 1
  historyEpoch += 1
  tailMergeEpoch += 1
  replayAbort?.abort(new DOMException("Conversation replay superseded", "AbortError"))
  historyAbort?.abort(new DOMException("Conversation history superseded", "AbortError"))
  tailMergeAbort?.abort(new DOMException("Conversation tail merge superseded", "AbortError"))
  replayAbort = null
  historyAbort = null
  tailMergeAbort = null
  historyLoading = false
  historySource = null
  historyAuthority = null
  setHistoryState({
    oldestTimestamp: null,
    oldestOrderKey: null,
    oldestMessageID: null,
    hasMore: false,
    limit: CONVERSATION_HISTORY_PAGE_LIMIT,
  })
}

/** Retire the existing source-directory cache only on an admitted namespace departure. */
export function retireConversationSource(clear = true): void {
  cancelConversationReplay()
  if (clear) sourceDirectoryByKey.clear()
}

export function resetConversationProjection(options: { scrollIntent?: "preserve" | "bottom"; cause?: string }): void {
  captureMainReadingPosition()
  batch(() => {
    resetConversationAgentView()
    resetWriter(options)
  })
}

function parseEventReplay(raw: any): EventReplay {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("conversation hydrate missing eventReplay")
  }
  const replay = {
    cursor: Number(raw.cursor),
    latestSequence: Number(raw.latestSequence),
    complete: raw.complete === true,
    limit: Number(raw.limit),
    sinceTimestamp: raw.sinceTimestamp === null || raw.sinceTimestamp === undefined ? null : Number(raw.sinceTimestamp),
  }
  if (!Number.isInteger(replay.cursor) || replay.cursor < 0) {
    throw new Error(`conversation eventReplay.cursor invalid: ${JSON.stringify(raw)}`)
  }
  if (!Number.isInteger(replay.latestSequence) || replay.latestSequence < 0) {
    throw new Error(`conversation eventReplay.latestSequence invalid: ${JSON.stringify(raw)}`)
  }
  if (!Number.isInteger(replay.limit) || replay.limit <= 0) {
    throw new Error(`conversation eventReplay.limit invalid: ${JSON.stringify(raw)}`)
  }
  if (replay.sinceTimestamp !== null && !Number.isFinite(replay.sinceTimestamp)) {
    throw new Error(`conversation eventReplay.sinceTimestamp invalid: ${JSON.stringify(raw)}`)
  }
  return replay
}

function parseHistoryState(raw: any): HistoryState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("conversation hydrate missing history")
  }
  const oldestRaw = raw.oldestTimestamp
  const oldestTimestamp = oldestRaw === null || oldestRaw === undefined ? null : Number(oldestRaw)
  if (oldestTimestamp !== null && !Number.isFinite(oldestTimestamp)) {
    throw new Error(`conversation history oldestTimestamp invalid: ${JSON.stringify(raw)}`)
  }
  const oldestOrderKey =
    typeof raw.oldestOrderKey === "string" && raw.oldestOrderKey.trim() ? raw.oldestOrderKey.trim() : null
  if (raw.hasMore === true && !oldestOrderKey) {
    throw new Error(`conversation history oldestOrderKey required when hasMore=true: ${JSON.stringify(raw)}`)
  }
  const limit = Number(raw.limit)
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(`conversation history limit invalid: ${JSON.stringify(raw)}`)
  }
  return {
    oldestTimestamp,
    oldestOrderKey,
    oldestMessageID: typeof raw.oldestMessageID === "string" && raw.oldestMessageID ? raw.oldestMessageID : null,
    hasMore: raw.hasMore === true,
    limit,
  }
}

function requireArray(raw: any, name: string): any[] {
  if (!Array.isArray(raw)) throw new Error(`conversation payload ${name} must be an array`)
  return raw
}

function requireObject(raw: any, name: string): Record<string, any> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`conversation payload ${name} must be an object`)
  }
  return raw
}

function parseConversationTurnArtifacts(
  raw: any,
): Array<NonNullable<import("../store/card-tree").CardNode["turnArtifacts"]>[number]> {
  return requireArray(raw, "turn artifacts").map((value, index) => {
    const summary = requireObject(value, `turn artifacts[${index}]`)
    const task = requireObject(summary.task, `turn artifacts[${index}].task`)
    const messageID = String(summary.messageID || "").trim()
    const userMessageID = String(summary.userMessageID || "").trim()
    const taskID = String(task.id || "").trim()
    const status = String(task.status || "")
    if (!messageID || !userMessageID || !taskID) {
      throw new Error(`turn artifacts[${index}] is missing message or Task identity`)
    }
    if (status !== "settled" && status !== "stopped") {
      throw new Error(`turn artifacts[${index}].task.status invalid: ${JSON.stringify(task.status)}`)
    }
    const declaredOutputs = requireArray(summary.declaredOutputs, `turn artifacts[${index}].declaredOutputs`).map(
      (rawOutput, outputIndex) => {
        const output = requireObject(rawOutput, `turn artifacts[${index}].declaredOutputs[${outputIndex}]`)
        const label = String(output.label || "").trim()
        if (!label || !output.declarationLocator || typeof output.declarationLocator !== "object") {
          throw new Error(`turn artifacts[${index}].declaredOutputs[${outputIndex}] is incomplete`)
        }
        const resources = requireArray(
          output.resources,
          `turn artifacts[${index}].declaredOutputs[${outputIndex}].resources`,
        ).map((rawResource, resourceIndex) => {
          const resource = requireObject(
            rawResource,
            `turn artifacts[${index}].declaredOutputs[${outputIndex}].resources[${resourceIndex}]`,
          )
          const tree = String(resource.tree || "").trim()
          const path = String(resource.path || "").trim()
          const mediaType = String(resource.media_type || "").trim()
          const sha256 = String(resource.sha256 || "").trim()
          if (!path || !tree || !mediaType || !sha256) {
            throw new Error(
              `turn artifacts[${index}].declaredOutputs[${outputIndex}].resources[${resourceIndex}] is incomplete`,
            )
          }
          return {
            snapshot: requireObject(
              resource.snapshot,
              `turn artifacts[${index}].declaredOutputs[${outputIndex}].resources[${resourceIndex}].snapshot`,
            ),
            tree,
            path,
            media_type: mediaType,
            bytes: requireNonnegativeInteger(
              resource.bytes,
              `turn artifacts[${index}].declaredOutputs[${outputIndex}].resources[${resourceIndex}].bytes`,
            ),
            sha256,
          }
        })
        return {
          declarationLocator: output.declarationLocator,
          producer:
            output.producer === null
              ? null
              : requireObject(output.producer, `turn artifacts[${index}].declaredOutputs[${outputIndex}].producer`),
          label,
          ...(typeof output.artifactType === "string" && output.artifactType
            ? { artifactType: output.artifactType }
            : {}),
          resources,
        }
      },
    )
    return {
      messageID,
      userMessageID,
      task: {
        id: taskID,
        title: String(task.title || ""),
        status,
        ...(typeof task.reason === "string" && task.reason ? { reason: task.reason } : {}),
      },
      declaredOutputs,
      entries: requireArray(summary.entries, `turn artifacts[${index}].entries`),
      catalogComplete: summary.catalogComplete === true,
      providerErrors: requireArray(summary.providerErrors, `turn artifacts[${index}].providerErrors`),
    }
  })
}

async function readConversationTurnArtifacts(
  source: BoardSource,
  directory: string,
  authority: ApiAuthority,
  signal?: AbortSignal,
) {
  if (source.kind === "session" && source.sessionKind !== "mission") return []
  const path =
    source.kind === "task"
      ? `task/${encodeURIComponent(source.id)}/turn-artifacts`
      : `session/${encodeURIComponent(source.id)}/turn-artifacts`
  return parseConversationTurnArtifacts(
    await apiJson(directoryScopedPath(path, directory, "refresh conversation turn artifacts"), { authority, signal }),
  )
}

export async function refreshConversationTurnArtifacts(): Promise<void> {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const source = boardStore.selectedSource
  const directory = String(source?.directory || (boardStore.board as any)?.directory || "").trim()
  if (!source || !directory) return
  if (source.kind === "session" && source.sessionKind !== "mission") return
  const summaries = await readConversationTurnArtifacts(source, directory, authority)
  if (!isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch || !activeSourceMatches(source)) return
  batch(() => applyConversationTurnArtifacts(summaries))
}

function requireNonnegativeInteger(raw: any, name: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`conversation payload ${name} must be a nonnegative integer`)
  }
  return value
}

function parseRewindCursor(raw: any): number | null {
  if (raw === null || raw === undefined) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`conversation board rewindCursor invalid: ${JSON.stringify(raw)}`)
  }
  return value
}

function eventTaskID(event: any): string {
  return String(
    event?.taskID ||
      event?.task_id ||
      event?.properties?.taskID ||
      event?.properties?.task_id ||
      event?.payload?.taskID ||
      event?.payload?.task_id ||
      "",
  )
}

function transcriptActivityTimestamp(transcript: any[]): number {
  let activityAt = 0
  for (const message of transcript) {
    const messageTime = message?.info?.time
    activityAt = Math.max(activityAt, Number(messageTime?.completed || messageTime?.created || 0))
    for (const part of Array.isArray(message?.parts) ? message.parts : []) {
      activityAt = Math.max(activityAt, Number(part?.time?.end || part?.time?.start || 0))
    }
  }
  return activityAt
}

function selectedTaskActivityTimestamp(input: { events: any[]; transcript: any[]; taskID: string }): number {
  let activityAt = transcriptActivityTimestamp(input.transcript)
  for (const event of input.events) {
    const taskID = eventTaskID(event)
    if (taskID && taskID !== input.taskID) continue
    activityAt = Math.max(activityAt, selectedTaskSseActivityAt(event))
  }
  return activityAt
}

function recordHydratedSelectedTaskActivity(input: {
  board: Record<string, unknown>
  events: any[]
  transcript: any[]
  taskID: string
}): void {
  const task = (input.board as any).task
  recordSelectedTaskSseSnapshot({
    task,
    taskID: input.taskID,
    active: task?.status === "running",
    activityAt: selectedTaskActivityTimestamp(input),
  })
}

function recordReplayedSelectedTaskEventActivity(taskID: string, event: any): void {
  const task = boardStore.board?.task
  recordSelectedTaskSseEventActivity({
    event,
    task,
    taskID,
    active: task?.status === "running",
  })
}

function rollbackConversationProjection(cause: string, scrollIntent: "preserve" | "bottom" = "preserve"): void {
  setBoardStore("board", null)
  setTaskSequence(0)
  resetConversationProjection({ scrollIntent, cause })
}

function commitConversationEvents(input: {
  events: any[]
  cause: string
  taskID?: string
  assertActive?: () => void
}): void {
  batch(() => {
    try {
      deferConversationTreeProjection(() => {
        for (const event of input.events) {
          input.assertActive?.()
          if (input.taskID) recordReplayedSelectedTaskEventActivity(input.taskID, event)
          if (conversationEventOwner(event?.type) === "tree-writer") {
            replayTaskEventToTree(event)
          }
        }
      })
    } catch (error) {
      if (
        !(error instanceof ApiAuthorityChangedError) &&
        !(error instanceof DOMException && error.name === "AbortError")
      ) {
        rollbackConversationProjection(`${input.cause}-rollback`)
      }
      throw error
    }
  })
}

function sourceKey(source: BoardSource): string {
  return `${source.kind}:${source.id}`
}

function requireDirectory(directory: string | undefined, label: string): string {
  const trimmed = String(directory || "").trim()
  if (!trimmed) throw new Error(`${label} requires a project directory`)
  return trimmed
}

export function registerConversationSourceDirectory(source: BoardSource, directory: string): string {
  const trimmed = requireDirectory(directory, "conversation source")
  sourceDirectoryByKey.set(sourceKey(source), trimmed)
  return trimmed
}

export function optionalConversationSourceDirectory(source: BoardSource): string | undefined {
  return sourceDirectoryByKey.get(sourceKey(source))
}

export function conversationSourceDirectory(source: BoardSource): string {
  const directory = optionalConversationSourceDirectory(source)
  if (!directory) throw new Error(`conversation source ${sourceKey(source)} has no project directory`)
  return directory
}

export function mergeSessionConnectionSnapshot(
  source: Extract<BoardSource, { kind: "session" }>,
  payload: unknown,
): void {
  const envelope = requireObject(payload, "session.connected payload")
  const sessionID = String(envelope.sessionID || "")
  if (sessionID !== source.id) {
    throw new Error(`session.connected payload belongs to ${sessionID || "<missing>"}, expected ${source.id}`)
  }
  const snapshot = requireObject(envelope.conversationSnapshot, "session.connected conversationSnapshot")
  const changes = requireArray(snapshot.changes, "session.connected conversationSnapshot.changes")
  const transcript = requireArray(snapshot.transcript, "session.connected conversationSnapshot.transcript")
  const view = requireObject(snapshot.view, "session.connected conversationSnapshot.view")
  const agentView = requireObject(
    snapshot.agentView,
    "session.connected conversationSnapshot.agentView",
  ) as unknown as ConversationAgentView
  validateConversationAgentView(agentView, { rootSessionID: source.id })
  const history = parseHistoryState(snapshot.history)
  const preparedConversation = prepareConversationView(view, transcript)
  const preparedQuestions = prepareQuestionSnapshot(
    requireArray(snapshot.pendingQuestions, "session.connected conversationSnapshot.pendingQuestions"),
    requireArray(snapshot.resolvedQuestions, "session.connected conversationSnapshot.resolvedQuestions"),
    conversationSourceDirectory(source),
  )
  const preparedPermissions = preparePermissionInteractions(
    requireArray(snapshot.pendingPermissions, "session.connected conversationSnapshot.pendingPermissions"),
    conversationSourceDirectory(source),
  )
  historyEpoch += 1
  historyAbort?.abort(new DOMException("Session connection snapshot superseded older history", "AbortError"))
  historyAbort = null
  historyLoading = false
  batch(() => {
    const board = boardStore.board
    if (
      boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === source.id &&
      board?.kind === "session" && board.sessionID === source.id
    ) {
      setBoardStore("board", "changes", changes)
    }
    deferConversationTreeProjection(() => {
      replaceStandaloneInteractions(preparedQuestions, preparedPermissions)
      commitPreparedConversationView(preparedConversation)
      hydrateConversationAgentView(sourceKey(source), agentView, { validated: true })
    })
    if (isSessionInboxView(snapshot.inbox)) {
      applySessionInboxView(snapshot.inbox)
    }
  })
  historySource = source
  setHistoryState(history)
  publishSubagentConversationUpdate({ kind: "snapshot", transcript, source })
  if (source.sessionKind === "mission") {
    void refreshConversationTurnArtifacts().catch((error) => {
      logConversationAsyncError("session snapshot turn artifacts refresh failed", error, { sessionID: source.id })
    })
  }
}

function activeSourceMatches(source: BoardSource): boolean {
  return source.kind === "task" ? activeTaskID() === source.id : activeSessionID() === source.id
}

function sourceMatches(left: BoardSource | null, right: BoardSource | null): boolean {
  return !!left && !!right && left.kind === right.kind && left.id === right.id
}

function conversationHydratePath(source: BoardSource, tailLimit: number, directory: string): string {
  const prefix = source.kind === "task" ? "task" : "session"
  const params = new URLSearchParams({ tail_limit: String(tailLimit) })
  const trimmed = String(directory || "").trim()
  if (trimmed) params.set("directory", trimmed)
  return `${prefix}/${encodeURIComponent(source.id)}/conversation?${params.toString()}`
}

function conversationRequestDirectory(source: BoardSource, directory: string | undefined): string {
  const trimmed = String(directory || "").trim()
  if (source.kind === "session") return requireDirectory(trimmed, "hydrateConversation")
  return trimmed
}

function hydratedTaskDirectory(board: Record<string, unknown>, taskID: string): string {
  const task = board.task
  if (!task || typeof task !== "object") throw new Error(`task ${taskID} conversation board missing task`)
  const directory = (task as Record<string, unknown>).directory
  return requireDirectory(typeof directory === "string" ? directory : "", `task ${taskID} conversation board`)
}

function hydratedConversationRootSessionID(source: BoardSource, board: Record<string, unknown>): string {
  if (source.kind === "session") {
    const kind = String(board.kind || "").trim()
    const sessionID = String(board.sessionID || "").trim()
    if (kind !== "session" || sessionID !== source.id) {
      throw new Error(
        `session ${source.id} conversation board identity mismatch: ${JSON.stringify({ kind, sessionID })}`,
      )
    }
    return sessionID
  }
  const task = board.task
  if (!task || typeof task !== "object") throw new Error(`task ${source.id} conversation board missing task`)
  const taskID = String((task as Record<string, unknown>).id || "").trim()
  if (taskID !== source.id) {
    throw new Error(`task ${source.id} conversation board identity mismatch: ${JSON.stringify({ taskID })}`)
  }
  const sessionID = String((task as Record<string, unknown>).sessionID || "").trim()
  if (!sessionID) throw new Error(`task ${source.id} conversation board missing root sessionID`)
  return sessionID
}

function assertActiveReplay(source: BoardSource, epoch: number, signal: AbortSignal, authority: ApiAuthority): void {
  assertApiAuthorityCurrent(authority)
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation replay aborted", "AbortError")
  if (epoch !== replayEpoch) throw new DOMException("Conversation replay superseded", "AbortError")
  if (!activeSourceMatches(source)) throw new DOMException("Conversation replay source changed", "AbortError")
}

function assertActiveHistory(source: BoardSource, epoch: number, signal: AbortSignal, authority: ApiAuthority): void {
  assertApiAuthorityCurrent(authority)
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation history aborted", "AbortError")
  if (epoch !== historyEpoch) throw new DOMException("Conversation history superseded", "AbortError")
  if (!activeSourceMatches(source) || !sourceMatches(historySource, source)) {
    throw new DOMException("Conversation history source changed", "AbortError")
  }
}

function assertActiveSessionHistory(taskID: string, epoch: number, signal: AbortSignal, authority: ApiAuthority): void {
  assertApiAuthorityCurrent(authority)
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation history aborted", "AbortError")
  if (epoch !== historyEpoch) throw new DOMException("Conversation history superseded", "AbortError")
  if (activeTaskID() !== taskID) throw new DOMException("Conversation history source changed", "AbortError")
  if (historySource && !sourceMatches(historySource, { kind: "task", id: taskID })) {
    throw new DOMException("Conversation history source changed", "AbortError")
  }
}

function assertActiveTailMerge(taskID: string, epoch: number, signal: AbortSignal, authority: ApiAuthority): void {
  assertApiAuthorityCurrent(authority)
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation tail merge aborted", "AbortError")
  if (epoch !== tailMergeEpoch) throw new DOMException("Conversation tail merge superseded", "AbortError")
  if (activeTaskID() !== taskID) throw new DOMException("Conversation tail merge task changed", "AbortError")
}

function linkedReplayController(signal?: AbortSignal): AbortController {
  const controller = new AbortController()
  if (!signal) return controller
  if (signal.aborted) {
    controller.abort(signal.reason ?? new DOMException("Conversation replay aborted", "AbortError"))
    return controller
  }
  signal.addEventListener(
    "abort",
    () => {
      controller.abort(signal.reason ?? new DOMException("Conversation replay aborted", "AbortError"))
    },
    { once: true },
  )
  return controller
}

function waitForReplayTurn(signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation replay aborted", "AbortError")
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, 0)
    function done() {
      signal.removeEventListener("abort", abort)
      resolve()
    }
    function abort() {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      reject(signal.reason ?? new DOMException("Conversation replay aborted", "AbortError"))
    }
    signal.addEventListener("abort", abort, { once: true })
  })
}

async function continueConversationReplay(
  taskID: string,
  directory: string,
  initialReplay: EventReplay,
  epoch: number,
  signal: AbortSignal,
  authority: ApiAuthority,
): Promise<EventReplay> {
  let replay = initialReplay
  while (!replay.complete) {
    assertActiveReplay({ kind: "task", id: taskID }, epoch, signal, authority)
    await waitForReplayTurn(signal)
    const sinceQuery =
      replay.sinceTimestamp === null ? "" : `&since=${encodeURIComponent(String(replay.sinceTimestamp))}`
    const page = await apiJson(
      `task/${encodeURIComponent(taskID)}/conversation/events?directory=${encodeURIComponent(directory)}&after=${encodeURIComponent(String(replay.cursor))}&until=${encodeURIComponent(String(replay.latestSequence))}&limit=${encodeURIComponent(String(replay.limit))}${sinceQuery}`,
      { signal, authority },
    )
    assertActiveReplay({ kind: "task", id: taskID }, epoch, signal, authority)
    const events = requireArray(page?.events, "events")
    const nextReplay = parseEventReplay(page?.eventReplay)
    if (!nextReplay.complete && nextReplay.cursor <= replay.cursor) {
      throw new Error(`conversation replay cursor did not advance: cursor=${replay.cursor}, next=${nextReplay.cursor}`)
    }
    commitConversationEvents({
      events,
      taskID,
      cause: "conversation-protocol-replay",
      assertActive: () => assertActiveReplay({ kind: "task", id: taskID }, epoch, signal, authority),
    })
    replay = nextReplay
  }
  return replay
}

export async function hydrateTaskConversation(
  taskID: string,
  options: {
    authority?: ApiAuthority
    signal?: AbortSignal
    scrollIntent?: "preserve" | "bottom"
    resetCause?: string
    tailLimit?: number
    directory?: string
  } = {},
): Promise<number> {
  return hydrateConversation({ kind: "task", id: taskID }, options)
}

export async function loadConversation(
  source: BoardSource,
  options: {
    authority?: ApiAuthority
    signal?: AbortSignal
    scrollIntent?: "preserve" | "bottom"
    resetCause?: string
    tailLimit?: number
    directory?: string
  } = {},
): Promise<number> {
  return hydrateConversation(source, options)
}

export async function hydrateConversation(
  source: BoardSource,
  options: {
    authority?: ApiAuthority
    signal?: AbortSignal
    scrollIntent?: "preserve" | "bottom"
    resetCause?: string
    tailLimit?: number
    directory?: string
  } = {},
): Promise<number> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  cancelConversationReplay()
  const controller = linkedReplayController(options.signal)
  replayAbort = controller
  const epoch = replayEpoch
  const signal = controller.signal
  let backgroundReplay = false
  try {
    const tailLimit = Math.max(
      1,
      Math.floor(Number(options.tailLimit ?? INITIAL_CONVERSATION_TAIL_LIMIT) || INITIAL_CONVERSATION_TAIL_LIMIT),
    )
    const requestDirectory = conversationRequestDirectory(source, options.directory)
    if (requestDirectory) registerConversationSourceDirectory(source, requestDirectory)
    const data = await apiJson(conversationHydratePath(source, tailLimit, requestDirectory), { signal, authority })
    assertActiveReplay(source, epoch, signal, authority)
    const board = requireObject(data?.board, "board")
    const rootSessionID = hydratedConversationRootSessionID(source, board)
    const responseDirectory = source.kind === "task" ? hydratedTaskDirectory(board, source.id) : requestDirectory
    const transcript = requireArray(data?.transcript, "transcript")
    const pendingQuestions = source.kind === "session" ? requireArray(data?.pendingQuestions, "pendingQuestions") : []
    const pendingPermissions =
      source.kind === "session" ? requireArray(data?.pendingPermissions, "pendingPermissions") : []
    const events = requireArray(data?.events, "events")
    const view = requireObject(data?.view, "view")
    const agentView = requireObject(data?.agentView, "agentView") as unknown as ConversationAgentView
    const turnArtifacts = parseConversationTurnArtifacts(data?.turnArtifacts)
    const replay =
      source.kind === "task"
        ? parseEventReplay(data?.eventReplay)
        : { cursor: 0, latestSequence: 0, complete: true, limit: CONVERSATION_HISTORY_PAGE_LIMIT, sinceTimestamp: null }
    const history = parseHistoryState(data?.history)
    const rewindCursor = parseRewindCursor((board as any).rewindCursor)
    const lastSequence = source.kind === "task" ? requireNonnegativeInteger(data?.lastSequence, "lastSequence") : 0
    const preparedQuestions = prepareQuestionSnapshot(
      pendingQuestions,
      source.kind === "session" ? requireArray(data?.resolvedQuestions, "resolvedQuestions") : [],
      responseDirectory,
    )
    const preparedPermissions = preparePermissionInteractions(pendingPermissions, responseDirectory)
    const preparedConversation = prepareConversationView(view, transcript)
    validateConversationBoardInteractions(board, [...preparedQuestions, ...preparedPermissions])
    if (source.kind === "task") validateBoardData(board)
    validateConversationAgentView(agentView, {
      rootSessionID,
    })
    const directory = registerConversationSourceDirectory(source, responseDirectory)

    const hydrateCause = options.resetCause ?? "conversation-hydrate"
    batch(() => {
      try {
        deferConversationTreeProjection(() => {
          clearConversationAgentRenderedTargets(sourceKey(source))
          resetWriter({
            scrollIntent: options.scrollIntent ?? "preserve",
            cause: hydrateCause,
          })
          commitStandaloneQuestionInteractions(preparedQuestions)
          commitStandalonePermissionInteractions(preparedPermissions)
          if (source.kind === "task") {
            setBoardData(board, { notifyProjection: false })
            setTaskSequence(Number.isFinite(lastSequence) && lastSequence > 0 ? lastSequence : 0)
          } else {
            setBoardStore("board", board)
            setTaskSequence(0)
          }
          commitPreparedConversationView(preparedConversation)
          hydrateConversationAgentView(sourceKey(source), agentView, { validated: true })
          setHydratedRewindCursor(rewindCursor)
          commitConversationEvents({
            events,
            ...(source.kind === "task" ? { taskID: source.id } : {}),
            cause: "conversation-hydrate-events",
            assertActive: () => assertActiveReplay(source, epoch, signal, authority),
          })
        })
        applyConversationTurnArtifacts(turnArtifacts)
      } catch (error) {
        if (isApiAuthorityCurrent(authority) && epoch === replayEpoch)
          rollbackConversationProjection(`${hydrateCause}-rollback`, options.scrollIntent ?? "preserve")
        throw error
      }
    })
    historySource = source
    historyAuthority = authority
    setHistoryState(history)
    publishSubagentConversationUpdate({ kind: "snapshot", transcript, source })
    if (source.kind === "task") {
      recordHydratedSelectedTaskActivity({
        board,
        events,
        transcript,
        taskID: source.id,
      })
    }

    if (source.kind === "task" && history.hasMore && !replay.complete) {
      backgroundReplay = true
      void continueConversationReplay(source.id, directory, replay, epoch, signal, authority)
        .catch((error) => {
          if (!isApiAuthorityCurrent(authority)) return
          if (error instanceof DOMException && error.name === "AbortError") return
          logConversationAsyncError("background protocol replay failed", error, {
            taskID: source.id,
            source: "background-replay",
          })
        })
        .finally(() => {
          if (replayAbort === controller) replayAbort = null
        })
      return Math.max(lastSequence, replay.latestSequence)
    }
    const finalReplay =
      source.kind === "task"
        ? await continueConversationReplay(source.id, directory, replay, epoch, signal, authority)
        : replay
    return Math.max(lastSequence, finalReplay.latestSequence)
  } finally {
    if (replayAbort === controller && !backgroundReplay) replayAbort = null
  }
}

export async function mergeLatestConversationTail(
  taskID: string,
  options: {
    authority?: ApiAuthority
    signal?: AbortSignal
    tailLimit?: number
    directory?: string
  } = {},
): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const selectedTaskID = String(taskID || "")
  if (!selectedTaskID) throw new Error("conversation tail merge requires a taskID")
  const directory = options.directory?.trim() || conversationSourceDirectory({ kind: "task", id: selectedTaskID })
  tailMergeAbort?.abort(new DOMException("Conversation tail merge superseded", "AbortError"))
  const controller = linkedReplayController(options.signal)
  tailMergeAbort = controller
  const epoch = ++tailMergeEpoch
  const signal = controller.signal
  try {
    const tailLimit = Math.max(
      1,
      Math.floor(Number(options.tailLimit ?? INITIAL_CONVERSATION_TAIL_LIMIT) || INITIAL_CONVERSATION_TAIL_LIMIT),
    )
    const data = await apiJson(
      `task/${encodeURIComponent(selectedTaskID)}/conversation?directory=${encodeURIComponent(directory)}&tail_limit=${encodeURIComponent(String(tailLimit))}`,
      { signal, authority },
    )
    assertActiveTailMerge(selectedTaskID, epoch, signal, authority)
    const board = requireObject(data?.board, "board")
    const transcript = requireArray(data?.transcript, "transcript")
    const events = requireArray(data?.events, "events")
    const view = requireObject(data?.view, "view")
    const agentView = requireObject(data?.agentView, "agentView") as unknown as ConversationAgentView
    const turnArtifacts = parseConversationTurnArtifacts(data?.turnArtifacts)
    const history = parseHistoryState(data?.history)
    const rewindCursor = parseRewindCursor((board as any).rewindCursor)
    requireNonnegativeInteger(data?.lastSequence, "lastSequence")
    const preparedConversation = prepareConversationView(view, transcript)
    validateConversationBoardInteractions(board)
    validateBoardData(board)
    validateConversationAgentView(agentView, {
      rootSessionID: hydratedConversationRootSessionID({ kind: "task", id: selectedTaskID }, board),
    })

    batch(() => {
      try {
        deferConversationTreeProjection(() => {
          clearConversationAgentRenderedTargets(sourceKey({ kind: "task", id: selectedTaskID }))
          resetWriter({
            scrollIntent: "preserve",
            cause: "conversation-tail-merge",
          })
          setBoardData(board, { notifyProjection: false })
          commitPreparedConversationView(preparedConversation)
          hydrateConversationAgentView(sourceKey({ kind: "task", id: selectedTaskID }), agentView, { validated: true })
          setHydratedRewindCursor(rewindCursor)
          commitConversationEvents({
            events,
            taskID: selectedTaskID,
            cause: "conversation-tail-merge-events",
            assertActive: () => assertActiveTailMerge(selectedTaskID, epoch, signal, authority),
          })
        })
        applyConversationTurnArtifacts(turnArtifacts)
      } catch (error) {
        if (isApiAuthorityCurrent(authority) && epoch === tailMergeEpoch)
          rollbackConversationProjection("conversation-tail-merge-rollback")
        throw error
      }
    })
    historySource = { kind: "task", id: selectedTaskID }
    historyAuthority = authority
    setHistoryState(history)
    recordHydratedSelectedTaskActivity({
      board,
      events,
      transcript,
      taskID: selectedTaskID,
    })
    publishSubagentConversationUpdate({ kind: "snapshot", transcript, source: { kind: "task", id: selectedTaskID } })
  } finally {
    if (tailMergeAbort === controller) tailMergeAbort = null
  }
}

/** A page in flight is still a partial history until the next cursor commits. */
export function hasOlderConversationHistory(source: BoardSource | null = boardStore.selectedSource): boolean {
  const history = historyState()
  return (
    !!source &&
    !!historyAuthority &&
    isApiAuthorityCurrent(historyAuthority) &&
    sourceMatches(source, historySource) &&
    history.hasMore
  )
}

export function canLoadOlderConversationHistory(source: BoardSource | null = boardStore.selectedSource): boolean {
  const history = historyState()
  return hasOlderConversationHistory(source) && history.oldestTimestamp !== null &&
    history.oldestOrderKey !== null && !historyLoading
}

/** Current loaded history ownership, separate from the next selected source. */
export function ownsConversationHistory(source: BoardSource, authority: ApiAuthority): boolean {
  return (
    !!historyAuthority &&
    historyAuthority.revision === authority.revision &&
    isApiAuthorityCurrent(authority) &&
    sourceMatches(source, historySource)
  )
}

export function conversationCardContainsMessage(cardID: string, messageID: string): boolean {
  const targetCardID = String(cardID || "")
  const targetMessageID = String(messageID || "")
  if (!targetCardID || !targetMessageID) return false
  const seen = new Set<string>()
  const visit = (id: string): boolean => {
    if (!id || seen.has(id)) return false
    seen.add(id)
    const card = cardTreeStore.cards[id]
    if (!card) return false
    if (String((card as any).messageID || "") === targetMessageID) return true
    for (const part of card.parts || []) {
      if (String(part?.messageID || "") === targetMessageID) return true
    }
    for (const childID of card.childIDs || []) {
      if (visit(childID)) return true
    }
    return false
  }
  return visit(targetCardID)
}

export async function loadOlderConversationHistory(
  source: BoardSource | null = boardStore.selectedSource,
  authority = captureApiAuthority(),
): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  if (!source) return Promise.resolve(false)
  const ownedSource = { ...source } as BoardSource
  const scope = `${sourceKey(ownedSource)}:${authority.revision}:${conversationSourceDirectory(ownedSource)}`
  return historyPageReader.read(scope, () => loadOlderConversationHistoryPage(ownedSource, authority))
}

async function loadOlderConversationHistoryPage(
  source: BoardSource | null = boardStore.selectedSource,
  authority = captureApiAuthority(),
): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  if (!source) return false
  if (!canLoadOlderConversationHistory(source)) return false
  const directory = conversationSourceDirectory(source)
  const { oldestTimestamp: before, oldestOrderKey: beforeOrderKey, oldestMessageID: beforeID } = historyState()
  if (before === null || beforeOrderKey === null) return false
  historyLoading = true
  historyAbort?.abort(new DOMException("Conversation history superseded", "AbortError"))
  const controller = new AbortController()
  historyAbort = controller
  const epoch = ++historyEpoch
  try {
    assertActiveHistory(source, epoch, controller.signal, authority)
    const page = await apiJson(
      conversationHistoryPath(source, {
        directory,
        before,
        beforeOrderKey,
        beforeID,
        limit: CONVERSATION_HISTORY_PAGE_LIMIT,
      }),
      { signal: controller.signal, authority },
    )
    assertActiveHistory(source, epoch, controller.signal, authority)
    const transcript = requireArray(page?.transcript, "transcript")
    const events = requireArray(page?.events, "events")
    const view = requireObject(page?.view, "view")
    const nextHistory = parseHistoryState(page?.history)
    if (transcript.length === 0 && events.length === 0) {
      setHistoryState(nextHistory)
      return false
    }
    const preparedConversation = prepareConversationView(view, transcript)
    const turnArtifacts = await readConversationTurnArtifacts(source, directory, authority, controller.signal)
    assertActiveHistory(source, epoch, controller.signal, authority)
    batch(() => {
      try {
        deferConversationTreeProjection(() => {
          commitPreparedConversationView(preparedConversation)
          attachConversationAgentViewTargets(sourceKey(source), view)
          commitConversationEvents({
            events,
            cause: "older-conversation-history-events",
            assertActive: () => assertActiveHistory(source, epoch, controller.signal, authority),
          })
        })
        applyConversationTurnArtifacts(turnArtifacts)
      } catch (error) {
        if (isApiAuthorityCurrent(authority) && epoch === historyEpoch)
          rollbackConversationProjection("older-conversation-history-rollback")
        throw error
      }
    })
    assertActiveHistory(source, epoch, controller.signal, authority)
    setHistoryState(nextHistory)
    return true
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) {
      if (isApiAuthorityCurrent(authority))
        logConversationAsyncError("older history load failed", error, {
          ...(source.kind === "task" ? { taskID: source.id } : { sessionID: source.id }),
          source: "older-history",
        })
    }
    throw error
  } finally {
    if (historyAbort === controller) {
      historyAbort = null
      historyLoading = false
    }
  }
}

export async function loadConversationSessionHistory(
  sessionID: string,
  taskID = activeTaskID(),
  options: { directory?: string; authority?: ApiAuthority } = {},
): Promise<boolean> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const selectedTaskID = String(taskID || "")
  const targetSessionID = String(sessionID || "")
  if (!selectedTaskID || !targetSessionID) return false
  const directory = options.directory?.trim() || conversationSourceDirectory({ kind: "task", id: selectedTaskID })
  historyLoading = true
  historyAbort?.abort(new DOMException("Conversation history superseded", "AbortError"))
  const controller = new AbortController()
  historyAbort = controller
  const epoch = ++historyEpoch
  const signal = controller.signal
  try {
    assertActiveSessionHistory(selectedTaskID, epoch, signal, authority)
    const page = await apiJson(
      `task/${encodeURIComponent(selectedTaskID)}/conversation/session/${encodeURIComponent(targetSessionID)}?directory=${encodeURIComponent(directory)}`,
      { signal, authority },
    )
    assertActiveSessionHistory(selectedTaskID, epoch, signal, authority)
    const transcript = requireArray(page?.transcript, "transcript")
    const events = requireArray(page?.events, "events")
    const view = requireObject(page?.view, "view")
    if (transcript.length === 0 && events.length === 0) return false
    const preparedConversation = prepareConversationView(view, transcript)
    const turnArtifacts = await readConversationTurnArtifacts(
      { kind: "task", id: selectedTaskID },
      directory,
      authority,
      signal,
    )
    assertActiveSessionHistory(selectedTaskID, epoch, signal, authority)
    batch(() => {
      try {
        deferConversationTreeProjection(() => {
          commitPreparedConversationView(preparedConversation)
          attachConversationAgentViewTargets(sourceKey({ kind: "task", id: selectedTaskID }), view)
          commitConversationEvents({
            events,
            cause: "conversation-session-history-events",
            assertActive: () => assertActiveSessionHistory(selectedTaskID, epoch, signal, authority),
          })
        })
        applyConversationTurnArtifacts(turnArtifacts)
      } catch (error) {
        if (isApiAuthorityCurrent(authority) && epoch === historyEpoch)
          rollbackConversationProjection("conversation-session-history-rollback")
        throw error
      }
    })
    assertActiveSessionHistory(selectedTaskID, epoch, signal, authority)
    return true
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) {
      if (isApiAuthorityCurrent(authority))
        logConversationAsyncError("session history hydrate failed", error, {
          taskID: selectedTaskID,
          sessionID: targetSessionID,
          source: "session-history",
        })
    }
    throw error
  } finally {
    if (historyAbort === controller) {
      historyAbort = null
      historyLoading = false
    }
  }
}

export async function loadConversationHistoryUntilCard(
  cardID: string,
  taskID = activeTaskID(),
  options: {
    authority?: ApiAuthority
    messageID?: string
    sessionID?: string
    directory?: string
  } = {},
): Promise<boolean> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const targetCardID = String(cardID || "")
  if (!targetCardID) return false
  const targetMessageID = String(options.messageID || "")
  const loaded = () =>
    !!cardTreeStore.cards[targetCardID] &&
    (!targetMessageID || conversationCardContainsMessage(targetCardID, targetMessageID))
  const targetSessionID = String(options.sessionID || "")
  const selectedSource = boardStore.selectedSource
  if (!loaded() && targetSessionID && selectedSource?.kind !== "session") {
    await loadConversationSessionHistory(targetSessionID, taskID, { directory: options.directory, authority })
  }
  if (!loaded() && targetSessionID && selectedSource?.kind === "session") {
    await loadOlderConversationHistory(selectedSource, authority)
  }
  const taskSource: BoardSource = { kind: "task", id: taskID }
  while (!loaded() && canLoadOlderConversationHistory(taskSource)) {
    const loaded = await loadOlderConversationHistory(taskSource, authority)
    if (!loaded) break
  }
  assertApiAuthorityCurrent(authority)
  return loaded()
}
