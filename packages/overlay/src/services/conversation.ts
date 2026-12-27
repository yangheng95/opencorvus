import { commitSelectedLiveCursor } from "./selected-stream-cursor"
import type {
  SessionConversationResponse, TaskConversationResponse, TaskConversationEventsResponse,
  TaskConversationHistoryResponse, VisibleMessageWithParts,
} from "@opencorvus-ai/sdk"
import { projectDirectoryKey } from "../utils/project-directory"
import { type ConversationEvent } from "./tree/event-identity"
import { t } from "../utils/i18n"
import { batch, createSignal } from "solid-js"
import {
  apiJson, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority,
} from "./api"
import {
  applyConversationTurnArtifacts, commitPreparedConversationView, commitStandalonePermissionInteractions,
  commitStandaloneQuestionInteractions, deferConversationTreeProjection, prepareConversationView,
  replaceStandaloneInteractions, resetWriter, validateConversationBoardInteractions,
} from "./tree-writer"
import {
  boardStore, setBoardStore, setBoardData, setTaskSequence, activeTaskID, type BoardSource, type TaskBoard,
  validateBoardData,
} from "../store/board"
import { cardTreeStore, publishedCardTreeVersion, setHydratedRewindCursor } from "../store/card-tree"
import {
  clearConversationAgentRenderedTargets, conversationAgentRecordsForSource, hydrateConversationAgentView,
  mergeConversationAgentHistory, type ConversationAgentView, validateConversationAgentView,
} from "../store/conversation-agents"
import { isSubagentActivityRecord } from "../utils/subagent-presentation"
import { applySessionInboxView, isSessionInboxView } from "../store/session-inbox"
import {
  conversationHistoryPath, parseHistoryState, requireNonnegativeInteger, type HistoryState,
  CONVERSATION_HISTORY_PAGE_LIMIT,
} from "./conversation-history-path"
import { captureMainReadingPosition } from "../store/conversation-ui"
import { ConversationHistoryPageReader } from "./conversation-history-page-reader"
import { preparePermissionInteractions } from "../utils/permission-interaction"
import { prepareQuestionSnapshot } from "../utils/question-interaction"
import { publishSubagentConversationUpdate } from "./subagent-conversation"
import {
  type EventReplay, parseEventReplay, requireArray, requireObject, parseConversationTurnArtifacts,
  readConversationTurnArtifacts, parseRewindCursor,
} from "./conversation-decode"
import {
  logConversationAsyncError, recordHydratedSelectedTaskActivity, rollbackConversationProjection,
  commitConversationEvents, sourceKey, requireDirectory, activeSourceMatches, sourceMatches,
  conversationHydratePath, conversationRequestDirectory, linkedReplayController, waitForReplayTurn,
  readTaskWatermark, decodeSnapshotIdentity,
} from "./conversation-projection"
export { resetConversationProjection } from "./conversation-projection"

export { parseEventReplay } from "./conversation-decode"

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

let artifactRead: {
  controller: AbortController
  key: string
  pending: boolean
  completion: Promise<void>
} | undefined

export function retireConversationSource(): void {
  cancelConversationReplay()
  cancelConversationHistoryPage()
  artifactRead?.controller.abort()
  artifactRead = undefined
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

export async function refreshConversationTurnArtifacts(): Promise<void> {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const source = boardStore.selectedSource
  const directory = String(source?.directory || (source && optionalConversationSourceDirectory(source)) || boardStore.board?.task?.directory || "").trim()
  if (!source || !directory) return
  if (source.kind === "session" && source.sessionKind !== "mission") return
  const key = JSON.stringify([authority.revision, epoch, sourceKey(source), projectDirectoryKey(directory)])
  if (artifactRead?.key === key) {
    artifactRead.pending = true
    return artifactRead.completion
  }
  artifactRead?.controller.abort()
  const owner = { controller: new AbortController(), key, pending: false, completion: Promise.resolve() }
  artifactRead = owner
  const current = () => artifactRead === owner && isApiAuthorityCurrent(authority) &&
    epoch === boardStore.selectEpoch && activeSourceMatches(source)
  owner.completion = (async () => {
    try {
      do {
        owner.pending = false
        try {
          const summaries = await readConversationTurnArtifacts(source, directory, authority, owner.controller.signal)
          if (current() && !owner.pending) batch(() => applyConversationTurnArtifacts(summaries))
        } catch (error) {
          if (current() && !owner.pending) throw error
        }
      } while (current() && owner.pending)
    } finally {
      if (artifactRead === owner) artifactRead = undefined
    }
  })()
  return owner.completion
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

async function continueConversationReplay(
  taskID: string,
  directory: string,
  initialReplay: EventReplay,
  assertActive: () => void,
  signal: AbortSignal,
  authority: ApiAuthority,
  activityContext?: { board: TaskBoard; transcript: VisibleMessageWithParts[]; events: ConversationEvent[] },
): Promise<EventReplay> {
  let replay = initialReplay
  const replayedEvents = activityContext ? [...activityContext.events] : undefined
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
    if (nextReplay.latestSequence !== initialReplay.latestSequence ||
        nextReplay.sinceTimestamp !== initialReplay.sinceTimestamp || nextReplay.limit !== initialReplay.limit ||
        nextReplay.cursor < replay.cursor ||
        (!nextReplay.complete && nextReplay.cursor === replay.cursor)) {
      throw new Error(`conversation replay cursor did not advance: cursor=${replay.cursor}, next=${nextReplay.cursor}`)
    }
    commitConversationEvents({
      events,
      taskID,
      replayActivity: !activityContext,
      cause: "conversation-protocol-replay",
      assertActive,
    })
    assertActive()
    if (activityContext && replayedEvents && events.length > 0) {
      replayedEvents.push(...events)
      recordHydratedSelectedTaskActivity({
        board: activityContext.board,
        transcript: activityContext.transcript,
        events: replayedEvents,
        taskID,
      })
    }
    setTaskSequence(nextReplay.cursor)
    replay = nextReplay
  }
  return replay
}

type HydrationOptions = {
  authority?: ApiAuthority
  signal?: AbortSignal
  scrollIntent?: "preserve" | "bottom"
  resetCause?: string
  tailLimit?: number
  directory?: string
}
export async function hydrateTaskConversation(
  taskID: string,
  options: HydrationOptions = {},
): Promise<number> {
  return hydrateConversation({ kind: "task", id: taskID }, options)
}

export async function loadConversation(
  source: BoardSource,
  options: HydrationOptions = {},
): Promise<number> {
  return hydrateConversation(source, options)
}

export async function hydrateConversation(
  source: BoardSource,
  options: HydrationOptions = {},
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
    const data = await apiJson<TaskConversationResponse | SessionConversationResponse>(conversationHydratePath(source, tailLimit, requestDirectory), { signal, authority })
    assertActive()
    requireObject(data?.board, "board")
    const board = data.board
    const { rootSessionID, responseDirectory } = decodeSnapshotIdentity(source, board, requestDirectory)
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
    const watermark = source.kind === "task" ? readTaskWatermark(data) : undefined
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
            ...(source.kind === "task" ? { taskID: source.id, replayActivity: false } : {}),
            cause: "conversation-hydrate-events",
            assertActive,
          })
        })
        if (artifactRead) artifactRead.pending = true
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
    publishSubagentConversationUpdate({ kind: "snapshot", transcript, source, watermark })
    if (source.kind === "task") {
      recordHydratedSelectedTaskActivity({
        board: taskBoard,
        transcript,
        events,
        taskID: source.id,
      })
    }

    const finalReplay =
      source.kind === "task"
        ? await continueConversationReplay(source.id, directory, replay, assertActive, signal, authority, {
            board: taskBoard,
            transcript,
            events,
          })
        : replay
    assertActive()
    if (watermark) commitSelectedLiveCursor(watermark)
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
    const watermark = readTaskWatermark(data)
    requireNonnegativeInteger(data?.lastSequence, "lastSequence")
    const { rootSessionID } = decodeSnapshotIdentity({ kind: "task", id: selectedTaskID }, board, directory)
    const preparedConversation = prepareConversationView(view, transcript)
    validateConversationBoardInteractions(board)
    validateBoardData(board)
    validateConversationAgentView(agentView, { rootSessionID })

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
            replayActivity: false,
            cause: "conversation-tail-merge-events",
            assertActive,
          })
        })
        if (artifactRead) artifactRead.pending = true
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
      events,
      taskID: selectedTaskID,
    })
    publishSubagentConversationUpdate({ kind: "snapshot", transcript, source: { kind: "task", id: selectedTaskID }, watermark })
    await continueConversationReplay(selectedTaskID, directory, replay, assertActive, signal, authority, {
      board,
      transcript,
      events,
    })
    assertActive()
    commitSelectedLiveCursor(watermark)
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
