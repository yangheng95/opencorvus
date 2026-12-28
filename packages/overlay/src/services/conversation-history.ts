import type { TaskConversationHistoryResponse, VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { type ConversationEvent } from "./tree/event-identity"
import { t } from "../utils/i18n"
import { batch, createSignal } from "solid-js"
import {
  apiJson, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority,
} from "./api"
import {
  applyConversationTurnArtifacts, commitPreparedConversationView, deferConversationTreeProjection, prepareConversationView,
} from "./tree-writer"
import { boardStore, type BoardSource } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import { mergeConversationAgentHistory } from "../store/conversation-agents"
import {
  conversationHistoryPath, parseHistoryState, type HistoryState,
  CONVERSATION_HISTORY_PAGE_LIMIT,
} from "./conversation-history-path"
import { ConversationHistoryPageReader, readTaskHistoryWindow } from "./conversation-history-page-reader"
import { requireArray, requireObject, parseConversationTurnArtifacts } from "./conversation-decode"
import {
  logConversationAsyncError, rollbackConversationProjection, commitConversationEvents, sourceKey,
  requireDirectory, activeSourceMatches, sourceMatches,
} from "./conversation-projection"

const historyPageReader = new ConversationHistoryPageReader()
let historyEpoch = 0
export const conversationHistoryEpoch = () => historyEpoch
let historyAbort: AbortController | null = null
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

export function cancelConversationHistoryPage(): void {
  historyEpoch += 1
  historyAbort?.abort(new DOMException("Conversation history superseded", "AbortError"))
  historyAbort = null
  historyLoading = false
}

export function acceptHistory(source: BoardSource, authority: ApiAuthority, history: HistoryState) {
  historySource = source
  historyAuthority = authority
  setHistoryState(history)
}

export function resetHistory() {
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

function assertActiveHistory(source: BoardSource, epoch: number, signal: AbortSignal, authority: ApiAuthority): void {
  assertApiAuthorityCurrent(authority)
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation history aborted", "AbortError")
  if (epoch !== historyEpoch) throw new DOMException("Conversation history superseded", "AbortError")
  if (!activeSourceMatches(source) || !sourceMatches(historySource, source)) {
    throw new DOMException("Conversation history source changed", "AbortError")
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
    const selectionEpoch = boardStore.selectEpoch
    const assertActive = () => {
      assertActiveHistory(source, epoch, controller.signal, authority)
      if (selectionEpoch !== boardStore.selectEpoch) throw new DOMException("History selection superseded", "AbortError")
    }
    assertActive()
    const readPage = (afterEventSequence?: number) => apiJson<TaskConversationHistoryResponse>(
      conversationHistoryPath(source, {
        directory,
        before,
        beforeOrderKey,
        beforeID,
        afterEventSequence,
        limit: read.kind === "scroll" ? CONVERSATION_HISTORY_PAGE_LIMIT : undefined,
      }),
      { signal: controller.signal, authority },
    )
    const page = source.kind === "task"
      ? await readTaskHistoryWindow(source.id, readPage, assertActive)
      : await readPage()
    assertActive()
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
    assertActive()
    if (read.kind === "scroll") read.beforeCommit()
    batch(() => {
      try {
        deferConversationTreeProjection(() => {
          commitPreparedConversationView(preparedConversation)
          commitConversationEvents({
            events,
            cause: "older-conversation-history-events",
            assertActive,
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
    assertActive()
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
