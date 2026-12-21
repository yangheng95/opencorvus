import type {
  SessionConversationResponse, TaskConversationResponse, TaskConversationEventsResponse,
  TaskConversationHistoryResponse, VisibleMessageWithParts,
} from "@opencorvus-ai/sdk"
import { projectDirectoryKey } from "../utils/project-directory"
import { eventTaskID, isRecord, type ConversationEvent } from "./tree/event-identity"
import type { TaskBoard } from "../store/board"
import { t } from "../utils/i18n"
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
  clearConversationAgentRenderedTargets,
  conversationAgentRecordsForSource,
  hydrateConversationAgentView,
  mergeConversationAgentHistory,
  resetConversationAgentView,
  type ConversationAgentView,
  validateConversationAgentView,
} from "../store/conversation-agents"
import {
  recordSelectedTaskSseEventActivity,
  recordSelectedTaskSseSnapshot,
} from "./task-runtime-activity"
import { formatErrorDetails } from "./diagnostics"
import { AppLog } from "../utils/log"
import { isSubagentActivityRecord } from "../utils/subagent-presentation"
import { applySessionInboxView, isSessionInboxView } from "../store/session-inbox"
import { conversationEventOwner } from "./event-policy"
import { conversationHistoryPath, parseHistoryState, type HistoryState, CONVERSATION_HISTORY_PAGE_LIMIT } from "./conversation-history-path"
import { captureMainReadingPosition } from "../store/conversation-ui"
import { ConversationHistoryPageReader } from "./conversation-history-page-reader"
import { preparePermissionInteractions } from "../utils/permission-interaction"
import { prepareQuestionSnapshot } from "../utils/question-interaction"
import { publishSubagentConversationUpdate } from "./subagent-conversation"

type EventReplay = Required<TaskConversationEventsResponse["eventReplay"]>

const INITIAL_CONVERSATION_TAIL_LIMIT = 80
const historyPageReader = new ConversationHistoryPageReader()

let replayEpoch = 0
let replayAbort: AbortController | null = null
let historyEpoch = 0
export const conversationHistoryEpoch = () => historyEpoch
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
let sourceDirectory: { key: string; directory: string; authority: ApiAuthority } | undefined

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
    diagnosticTitle: t("stream.update"),
    diagnosticMessage: context,
    diagnosticDetails: formatErrorDetails(error),
  })
}

export function cancelConversationReplay(): void {
  captureMainReadingPosition()
  replayEpoch += 1
  tailMergeEpoch += 1
  replayAbort?.abort(new DOMException("Conversation replay superseded", "AbortError"))
  tailMergeAbort?.abort(new DOMException("Conversation tail merge superseded", "AbortError"))
  replayAbort = null
  tailMergeAbort = null
}

export function cancelConversationHistoryPage(): void {
  historyEpoch += 1
  historyAbort?.abort(new DOMException("Conversation history superseded", "AbortError"))
  historyAbort = null
  historyLoading = false
}

let artifactGeneration = 0

export function retireConversationSource(): void {
  cancelConversationReplay()
  cancelConversationHistoryPage()
  artifactGeneration++
  sourceDirectory = undefined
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

export function resetConversationProjection(options: { scrollIntent?: "preserve" | "bottom"; cause?: string }): void {
  captureMainReadingPosition()
  batch(() => {
    resetConversationAgentView()
    resetWriter(options)
  })
}

function parseEventReplay(raw: unknown): EventReplay {
  if (!isRecord(raw)) {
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
  if (typeof raw.complete !== "boolean" || replay.cursor > replay.latestSequence ||
      (!replay.complete && replay.cursor === replay.latestSequence)) {
    throw new Error("conversation eventReplay inconsistent bounds")
  }
  return replay
}

function requireArray<T = unknown>(raw: unknown, name: string): T[] {
  if (!Array.isArray(raw)) throw new Error(`conversation payload ${name} must be an array`)
  return raw
}

function requireObject(raw: unknown, name: string): Record<string, unknown> {
  if (!isRecord(raw)) {
    throw new Error(`conversation payload ${name} must be an object`)
  }
  return raw
}

function parseConversationTurnArtifacts(
  raw: unknown,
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
    const scope = summary.scope
    const settlementEventID = String(summary.settlementEventID || "").trim()
    if (!settlementEventID || (scope !== "task" && scope !== "mission")) {
      throw new Error(`turn artifacts[${index}] has invalid settlement identity`)
    }
    return {
      messageID,
      userMessageID,
      task: {
        id: taskID,
        title: String(task.title || ""),
        status,
        ...(typeof task.reason === "string" && task.reason ? { reason: task.reason } : {}),
      },
      scope,
      settlementEventID,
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
  const directory = String(source?.directory || (source && optionalConversationSourceDirectory(source)) || boardStore.board?.task?.directory || "").trim()
  if (!source || !directory) return
  if (source.kind === "session" && source.sessionKind !== "mission") return
  const generation = ++artifactGeneration
  const summaries = await readConversationTurnArtifacts(source, directory, authority)
  if (generation !== artifactGeneration) return
  if (!isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch || !activeSourceMatches(source)) return
  batch(() => applyConversationTurnArtifacts(summaries))
}

function requireNonnegativeInteger(raw: unknown, name: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`conversation payload ${name} must be a nonnegative integer`)
  }
  return value
}

function parseRewindCursor(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`conversation board rewindCursor invalid: ${JSON.stringify(raw)}`)
  }
  return value
}

function transcriptActivityTimestamp(transcript: VisibleMessageWithParts[]): number {
  let activityAt = 0
  for (const message of transcript) {
    const messageTime = message?.info?.time
    activityAt = Math.max(activityAt, Number((messageTime && "completed" in messageTime && messageTime.completed) || messageTime?.created || 0))
    for (const part of Array.isArray(message?.parts) ? message.parts : []) {
      const time: unknown = "time" in part ? part.time : undefined
      if (isRecord(time)) activityAt = Math.max(activityAt, Number(time.end || time.start || 0))
    }
  }
  return activityAt
}

function recordHydratedSelectedTaskActivity(input: {
  board: TaskBoard
  transcript: VisibleMessageWithParts[]
  taskID: string
}): void {
  const task = input.board.task
  recordSelectedTaskSseSnapshot({
    task,
    taskID: input.taskID,
    active: task.status === "running",
    activityAt: transcriptActivityTimestamp(input.transcript),
  })
}

function rollbackConversationProjection(cause: string, scrollIntent: "preserve" | "bottom" = "preserve"): void {
  setBoardStore("board", null)
  setTaskSequence(0)
  resetConversationProjection({ scrollIntent, cause })
}

function commitConversationEvents(input: {
  events: ConversationEvent[]
  cause: string
  taskID?: string
  assertActive?: () => void
}): void {
  const accepted: ConversationEvent[] = []
  batch(() => {
    try {
      deferConversationTreeProjection(() => {
        for (const event of input.events) {
          input.assertActive?.()
          const owner = eventTaskID(event)
          if (input.taskID && owner && owner !== input.taskID) throw new Error("conversation replay task identity mismatch")
          if (conversationEventOwner(event.type) === "tree-writer" && replayTaskEventToTree(event) === false) continue
          if (input.taskID) accepted.push(event)
        }
      })
      input.assertActive?.()
      const task = boardStore.board?.task
      if (task?.time?.started && input.taskID) {
        for (const event of accepted) recordSelectedTaskSseEventActivity({
          event, task, taskID: input.taskID,
        })
      }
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
  sourceDirectory = { key: sourceKey(source), directory: trimmed, authority: captureApiAuthority() }
  return trimmed
}

export function optionalConversationSourceDirectory(source: BoardSource): string | undefined {
  return sourceDirectory?.key === sourceKey(source) && isApiAuthorityCurrent(sourceDirectory.authority)
    ? sourceDirectory.directory : undefined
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
  const changes = requireArray<SessionConversationResponse["board"]["changes"][number]>(snapshot.changes, "session.connected conversationSnapshot.changes")
  const transcript = requireArray<VisibleMessageWithParts>(snapshot.transcript, "session.connected conversationSnapshot.transcript")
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
  cancelConversationHistoryPage()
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
  historyAuthority = captureApiAuthority()
  setHistoryState(history)
  publishSubagentConversationUpdate({ kind: "snapshot", transcript, source })
  if (source.sessionKind === "mission") {
    void refreshConversationTurnArtifacts().catch((error) => {
      logConversationAsyncError(t("stream.artifacts"), error, { sessionID: source.id })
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

function assertActiveTailMerge(taskID: string, epoch: number, signal: AbortSignal, authority: ApiAuthority): void {
  assertApiAuthorityCurrent(authority)
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation tail merge aborted", "AbortError")
  if (epoch !== tailMergeEpoch) throw new DOMException("Conversation tail merge superseded", "AbortError")
  if (activeTaskID() !== taskID) throw new DOMException("Conversation tail merge task changed", "AbortError")
}

function linkedReplayController(parent?: AbortSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort(parent.reason)
  if (parent?.aborted) abort()
  else parent?.addEventListener("abort", abort, { once: true })
  return { controller, release: () => parent?.removeEventListener("abort", abort) }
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
  assertActive: () => void,
  signal: AbortSignal,
  authority: ApiAuthority,
): Promise<EventReplay> {
  let replay = initialReplay
  while (!replay.complete) {
    assertActive()
    await waitForReplayTurn(signal)
    const sinceQuery =
      initialReplay.sinceTimestamp === null ? "" : `&since=${encodeURIComponent(String(initialReplay.sinceTimestamp))}`
    assertActive()
    const page = await apiJson<TaskConversationEventsResponse>(
      `task/${encodeURIComponent(taskID)}/conversation/events?directory=${encodeURIComponent(directory)}&after=${encodeURIComponent(String(replay.cursor))}&until=${encodeURIComponent(String(initialReplay.latestSequence))}&limit=${encodeURIComponent(String(initialReplay.limit))}${sinceQuery}`,
      { signal, authority },
    )
    assertActive()
    const events = requireArray<ConversationEvent>(page?.events, "events")
    const nextReplay = parseEventReplay(page?.eventReplay)
    if (projectDirectoryKey(conversationSourceDirectory({ kind: "task", id: taskID })) !== projectDirectoryKey(directory))
      throw new DOMException("Conversation replay directory changed", "AbortError")
    if (nextReplay.latestSequence !== initialReplay.latestSequence || nextReplay.cursor < replay.cursor ||
        (!nextReplay.complete && nextReplay.cursor === replay.cursor)) {
      throw new Error(`conversation replay cursor did not advance: cursor=${replay.cursor}, next=${nextReplay.cursor}`)
    }
    commitConversationEvents({
      events,
      taskID,
      cause: "conversation-protocol-replay",
      assertActive,
    })
    assertActive()
    setTaskSequence(nextReplay.cursor)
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
  retireConversationSource()
  const { controller, release } = linkedReplayController(options.signal)
  const selection = boardStore.selectEpoch
  replayAbort = controller
  const epoch = replayEpoch
  const signal = controller.signal
  const assertActive = () => {
    assertActiveReplay(source, epoch, signal, authority)
    if (selection !== boardStore.selectEpoch) throw new DOMException("Replay selection changed", "AbortError")
  }
  try {
    const tailLimit = Math.max(
      1,
      Math.floor(Number(options.tailLimit ?? INITIAL_CONVERSATION_TAIL_LIMIT) || INITIAL_CONVERSATION_TAIL_LIMIT),
    )
    const requestDirectory = conversationRequestDirectory(source, options.directory)
    if (requestDirectory) registerConversationSourceDirectory(source, requestDirectory)
    const data = await apiJson<TaskConversationResponse | SessionConversationResponse>(conversationHydratePath(source, tailLimit, requestDirectory), { signal, authority })
    assertActive()
    requireObject(data?.board, "board")
    const board = data.board
    const rootSessionID = hydratedConversationRootSessionID(source, board)
    const responseDirectory = source.kind === "task" ? hydratedTaskDirectory(board, source.id) : requestDirectory
    const transcript = requireArray<VisibleMessageWithParts>(data?.transcript, "transcript")
    const session = "pendingQuestions" in data ? data : undefined
    const pendingQuestions = source.kind === "session" ? requireArray(session?.pendingQuestions, "pendingQuestions") : []
    const pendingPermissions =
      source.kind === "session" ? requireArray(session?.pendingPermissions, "pendingPermissions") : []
    const events = requireArray<ConversationEvent>(data?.events, "events")
    const view = requireObject(data?.view, "view")
    const agentView = requireObject(data?.agentView, "agentView") as unknown as ConversationAgentView
    const turnArtifacts = parseConversationTurnArtifacts(data?.turnArtifacts)
    const replay =
      source.kind === "task"
        ? parseEventReplay("eventReplay" in data ? data.eventReplay : undefined)
        : { cursor: 0, latestSequence: 0, complete: true, limit: CONVERSATION_HISTORY_PAGE_LIMIT, sinceTimestamp: null }
    const history = parseHistoryState(data?.history)
    const rewindCursor = parseRewindCursor("rewindCursor" in board ? board.rewindCursor : undefined)
    if (source.kind === "task") requireNonnegativeInteger("lastSequence" in data ? data.lastSequence : undefined, "lastSequence")
    const preparedQuestions = prepareQuestionSnapshot(
      pendingQuestions,
      source.kind === "session" ? requireArray(session?.resolvedQuestions, "resolvedQuestions") : [],
      responseDirectory,
    )
    const preparedPermissions = preparePermissionInteractions(pendingPermissions, responseDirectory)
    const preparedConversation = prepareConversationView(view, transcript)
    validateConversationBoardInteractions(board, [...preparedQuestions, ...preparedPermissions])
    const taskBoard = "task" in board ? board : undefined
    if (source.kind === "task") validateBoardData(taskBoard)
    validateConversationAgentView(agentView, {
      rootSessionID,
    })
    const directory = registerConversationSourceDirectory(source, responseDirectory)

    const hydrateCause = options.resetCause ?? "conversation-hydrate"
    cancelConversationHistoryPage()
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
            setBoardData(taskBoard, { notifyProjection: false })
          } else {
            setBoardStore("board", board)
          }
          commitPreparedConversationView(preparedConversation)
          hydrateConversationAgentView(sourceKey(source), agentView, { validated: true, snapshotSequence: replay.cursor })
          setHydratedRewindCursor(rewindCursor)
          commitConversationEvents({
            events,
            ...(source.kind === "task" ? { taskID: source.id } : {}),
            cause: "conversation-hydrate-events",
            assertActive,
          })
        })
        artifactGeneration++
        applyConversationTurnArtifacts(turnArtifacts)
        assertActive()
        setTaskSequence(replay.cursor)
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
        board: taskBoard,
        transcript,
        taskID: source.id,
      })
    }

    const finalReplay =
      source.kind === "task"
        ? await continueConversationReplay(source.id, directory, replay, assertActive, signal, authority)
        : replay
    assertActive()
    return finalReplay.cursor
  } finally {
    release()
    if (replayAbort === controller) replayAbort = null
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
  cancelConversationReplay()
  cancelConversationHistoryPage()
  const { controller, release } = linkedReplayController(options.signal)
  const selection = boardStore.selectEpoch
  tailMergeAbort = controller
  const epoch = ++tailMergeEpoch
  const signal = controller.signal
  const assertActive = () => {
    assertActiveTailMerge(selectedTaskID, epoch, signal, authority)
    if (selection !== boardStore.selectEpoch) throw new DOMException("Tail selection changed", "AbortError")
  }
  try {
    const tailLimit = Math.max(
      1,
      Math.floor(Number(options.tailLimit ?? INITIAL_CONVERSATION_TAIL_LIMIT) || INITIAL_CONVERSATION_TAIL_LIMIT),
    )
    const data = await apiJson<TaskConversationResponse>(
      `task/${encodeURIComponent(selectedTaskID)}/conversation?directory=${encodeURIComponent(directory)}&tail_limit=${encodeURIComponent(String(tailLimit))}`,
      { signal, authority },
    )
    assertActive()
    requireObject(data?.board, "board")
    const board = data.board
    const transcript = requireArray<VisibleMessageWithParts>(data?.transcript, "transcript")
    const events = requireArray<ConversationEvent>(data?.events, "events")
    const view = requireObject(data?.view, "view")
    const agentView = requireObject(data?.agentView, "agentView") as unknown as ConversationAgentView
    const turnArtifacts = parseConversationTurnArtifacts(data?.turnArtifacts)
    const history = parseHistoryState(data?.history)
    const replay = parseEventReplay(data?.eventReplay)
    const rewindCursor = parseRewindCursor("rewindCursor" in board ? board.rewindCursor : undefined)
    requireNonnegativeInteger(data?.lastSequence, "lastSequence")
    if (projectDirectoryKey(hydratedTaskDirectory(board, selectedTaskID)) !== projectDirectoryKey(directory))
      throw new Error("Conversation tail directory mismatch")
    const preparedConversation = prepareConversationView(view, transcript)
    validateConversationBoardInteractions(board)
    validateBoardData(board)
    validateConversationAgentView(agentView, {
      rootSessionID: hydratedConversationRootSessionID({ kind: "task", id: selectedTaskID }, board),
    })

    cancelConversationHistoryPage()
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
          hydrateConversationAgentView(sourceKey({ kind: "task", id: selectedTaskID }), agentView, { validated: true, snapshotSequence: replay.cursor })
          setHydratedRewindCursor(rewindCursor)
          commitConversationEvents({
            events,
            taskID: selectedTaskID,
            cause: "conversation-tail-merge-events",
            assertActive,
          })
        })
        artifactGeneration++
        applyConversationTurnArtifacts(turnArtifacts)
        assertActive()
        setTaskSequence(replay.cursor)
      } catch (error) {
        if (isApiAuthorityCurrent(authority) && epoch === tailMergeEpoch)
          rollbackConversationProjection("conversation-tail-merge-rollback")
        throw error
      }
    })
    historySource = { kind: "task", id: selectedTaskID }
    registerConversationSourceDirectory(historySource, directory)
    historyAuthority = authority
    setHistoryState(history)
    recordHydratedSelectedTaskActivity({
      board,
      transcript,
      taskID: selectedTaskID,
    })
    publishSubagentConversationUpdate({ kind: "snapshot", transcript, source: { kind: "task", id: selectedTaskID } })
    await continueConversationReplay(selectedTaskID, directory, replay, assertActive, signal, authority)
    assertActive()
    // Advance the stream only once the entire bounded snapshot has committed.
  } finally {
    release()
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

// Wheel gestures prepend a small page. Explicit navigation can cover the
// entire execution window with the server's normal bounded history page.
type HistoryRead = { kind: "scroll"; beforeCommit: () => void } | { kind: "locate" }

export async function loadOlderConversationHistory(
  source: BoardSource | null = boardStore.selectedSource,
  authority = captureApiAuthority(),
  read: HistoryRead = { kind: "locate" },
): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  if (!source) return Promise.resolve(false)
  const ownedSource = { ...source } as BoardSource
  const generation = historyEpoch
  const scope = `${generation}:${sourceKey(ownedSource)}:${authority.revision}:${conversationSourceDirectory(ownedSource)}`
  return historyPageReader.read(scope, () => generation !== historyEpoch ? Promise.resolve(false) : loadOlderConversationHistoryPage(ownedSource, authority, read))
}

async function loadOlderConversationHistoryPage(
  source: BoardSource | null = boardStore.selectedSource,
  authority = captureApiAuthority(),
  read: HistoryRead = { kind: "locate" },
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
  const epoch = historyEpoch
  try {
    assertActiveHistory(source, epoch, controller.signal, authority)
    const page = await apiJson<TaskConversationHistoryResponse>(
      conversationHistoryPath(source, {
        directory,
        before,
        beforeOrderKey,
        beforeID,
        limit: read.kind === "scroll" ? CONVERSATION_HISTORY_PAGE_LIMIT : undefined,
      }),
      { signal: controller.signal, authority },
    )
    assertActiveHistory(source, epoch, controller.signal, authority)
    const transcript = requireArray<VisibleMessageWithParts>(page?.transcript, "transcript")
    const events = requireArray<ConversationEvent>(page?.events, "events")
    const view = requireObject(page?.view, "view")
    const nextHistory = parseHistoryState(page?.history)
    if (transcript.length === 0 && events.length === 0) {
      setHistoryState(nextHistory)
      return false
    }
    const preparedConversation = prepareConversationView(view, transcript)
    // Regrouping may replace a card at the page boundary. Read the existing
    // attachments immediately before the batch, then rebind by real owner.
    const incoming = parseConversationTurnArtifacts(page.turnArtifacts)
    const replaced = new Set(incoming.map(receipt => receipt.messageID))
    const retained = Object.values(cardTreeStore.cards).flatMap(card =>
      card.turnArtifacts?.filter(receipt => !replaced.has(receipt.messageID)) ?? [])
    const turnArtifacts = [...retained, ...incoming]
    assertActiveHistory(source, epoch, controller.signal, authority)
    if (read.kind === "scroll") read.beforeCommit()
    batch(() => {
      try {
        deferConversationTreeProjection(() => {
          commitPreparedConversationView(preparedConversation)
          commitConversationEvents({
            events,
            cause: "older-conversation-history-events",
            assertActive: () => assertActiveHistory(source, epoch, controller.signal, authority),
          })
        })
        // Reachability is defined by the committed hierarchy. A deferred
        // prepend still exposes the old root order inside the writer.
        mergeConversationAgentHistory(sourceKey(source), page.agentView)
        artifactGeneration++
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
        logConversationAsyncError(t("stream.history"), error, {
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
