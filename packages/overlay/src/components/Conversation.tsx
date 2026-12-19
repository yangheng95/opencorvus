import { ErrorBoundary, For, Show, createMemo, onMount, onCleanup, createSignal, createEffect, on, untrack } from "solid-js"
import { Portal } from "solid-js/web"
import { Virtualizer, type CustomContainerComponentProps, type VirtualizerHandle } from "virtua/solid"
import { cardTreeStore, publishedCardTreeVersion } from "../store/card-tree"
import { boardStore, activeTaskID, type BoardSource } from "../store/board"
import { settingsStore } from "../store/settings"
import { appStore } from "../store/app"
import { conversationSessionStore } from "../store/conversation-session"
import { localeTag, t } from "../utils/i18n"
import { renderedConversationCardTargetForMessage } from "../services/tree-writer"
import { topLevelCardIDForCard } from "../utils/card-tree"
import { setupAutoScroll, transcriptReadingOffset, type AutoScrollController } from "../utils/dom-utils"
import { suppressMessageNativeTooltips } from "../utils/message-native-tooltip"
import { captureConversationReadingAnchor, conversationReadingAnchorOwner, resolveConversationReadingTop } from "../utils/conversation-reading-anchor"
import { taskActivityStatusOrIdleLabel } from "../utils/status-labels"
import { StoreCardNode } from "./StoreCardNode"
import {
  canLoadOlderConversationHistory,
  loadOlderConversationHistory,
  selectedConversationHasVisibleItems,
  ownsConversationHistory,
} from "../services/conversation"
import { conversationAgentRecordsForSource, conversationAgentSourceKey, conversationAgentStore } from "../store/conversation-agents"
import { listenConversationCardScroll, requestConversationCardScroll, type ConversationCardScrollRequest } from "../services/conversation-scroll"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { mainReadingPosition, setMainReadingPosition, registerMainReadingCapture, type MainConversationReadingPosition } from "../store/conversation-ui"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { AppLog } from "../utils/log"
import { Icon } from "./ui/Icon"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { showAppDialog } from "../services/app-dialog"
import { formatErrorDetails, formatErrorSummary } from "../utils/error-details"
import { StatusIndicator } from "./ui/StatusIndicator"
import { projectDirectoryHints, projectDirectoryKey, projectDisplayName, projectLedgerDisplayName } from "../utils/project-directory"
import { retrySelectedTaskSelection } from "../services/task"
import {
  workLedgerProject,
  workLedgerProjects,
  workLedgerSessionExecution,
  workLedgerTaskExecution,
  type WorkLedgerItemRow,
} from "../services/work-ledger"
import {
  buildSubagentConversationItems,
  subagentGridItemForSession,
  subagentProgressCardID,
  subagentSessionIDFromProgressCardID,
  subagentSessionRows,
  type SubagentConversationItem,
  type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { SubagentProgressGrid } from "./SubagentProgressGrid"
import { ConversationCard } from "./ConversationCard"
import { ConversationArtifactSummary } from "./ConversationArtifactSummary"
import { conversationNavigationTarget } from "../utils/conversation-source-navigation"
import {
  fetchWelcomeSuggestions,
  refreshWelcomeSuggestions,
  type WelcomeSuggestionItem,
  type WelcomeSuggestionLaunchMode,
  type WelcomeSuggestionsPayload,
} from "../services/welcome-suggestions"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"

const ESTIMATED_CARD_HEIGHT = 320
const VIRTUAL_BUFFER_PIXELS = ESTIMATED_CARD_HEIGHT
const CARD_SCROLL_TARGET_MAX_FRAMES = 12

function clipText(value: string, limit = 96): string {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return ""
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 3)).trim()}...`
}

function compactPath(value: string): string {
  const normalized = String(value || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
  if (!normalized) return ""
  const parts = normalized.split("/").filter(Boolean)
  if (parts.length <= 4) return normalized
  return `.../${parts.slice(-3).join("/")}`
}

function firstVisibleConversationAnchor(container: HTMLElement): { id: string; top: number } | null {
  const containerTop = container.getBoundingClientRect().top
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(".conversation-virtual-item > [data-card-id]"))
  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom <= containerTop) continue
    const id = node.dataset.cardId || ""
    if (!id) continue
    return { id, top: rect.top - containerTop }
  }
  return null
}

async function restoreConversationAnchor(
  container: HTMLElement,
  anchor: { id: string; top: number },
  current: () => boolean,
) {
  // Virtua shifts estimates on prepend. The measured row boxes arrive
  // afterwards, sometimes over several frames. Only correct residual drift.
  let stable = 0
  const selector = `.conversation-virtual-item > [data-card-id="${CSS.escape(anchor.id)}"]`
  for (let frame = 0; frame < CARD_SCROLL_TARGET_MAX_FRAMES; frame++) {
    await waitForAnimationFrame()
    if (!current()) return
    const node = container.querySelector<HTMLElement>(selector)
    if (!node) return
    const delta = node.getBoundingClientRect().top - container.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) <= 1) {
      if (++stable >= 3) return
    } else {
      stable = 0
      container.scrollTop += delta
    }
  }
}

function waitForAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function renderErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  return String(error || t("chat.render_error_unknown"))
}

function ConversationCardRenderFailure(props: { id: string; error: unknown }) {
  const title = () => t("chat.render_error_title")
  const message = () => clipText(renderErrorMessage(props.error), 180)
  return (
    <article
      class="card conversation-card-render-failure"
      data-card-id={props.id}
      data-kind="render-error"
      role="group"
      aria-label={title()}
    >
      <div class="card__head">
        <div class="card__title">{title()}</div>
        <div class="card__meta">{clipText(props.id, 64)}</div>
      </div>
      <div class="card__body">
        <div class="msg-tool-error">{message()}</div>
      </div>
    </article>
  )
}

function equalConversationItems(
  previous: readonly SubagentConversationItem[],
  next: readonly SubagentConversationItem[],
): boolean {
  if (previous.length !== next.length) return false
  return previous.every((previousItem, index) => {
    const nextItem = next[index]
    if (!nextItem || previousItem.id !== nextItem.id || previousItem.kind !== nextItem.kind) return false
    if (previousItem.kind === "card") {
      return nextItem.kind === "card" && previousItem.cardID === nextItem.cardID
    }
    return (
      nextItem.kind === "subagent-grid" &&
      previousItem.sessionIDs.length === nextItem.sessionIDs.length &&
      previousItem.sessionIDs.every((sessionID, sessionIndex) => sessionID === nextItem.sessionIDs[sessionIndex])
    )
  })
}

function VirtualizedConversationItem(props: {
  item: () => SubagentConversationItem
  isLast: () => boolean
  subagentRows: () => ReadonlyMap<string, SubagentSessionRow>
  activeSubagentSessionID?: () => string
  onOpenSubagentConversation: (sessionID: string) => void
}) {
  const item = createMemo(props.item)
  const gridItem = createMemo(() => {
    const current = item()
    return current.kind === "subagent-grid" ? current : null
  })
  return (
    <div
      class="conversation-virtual-item"
      data-virtual-card-id={item().id}
      data-is-last={props.isLast() ? "true" : "false"}
    >
      <ErrorBoundary fallback={(error) => <ConversationCardRenderFailure id={item().id} error={error} />}>
        <Show
          when={gridItem()}
          fallback={
            <StoreCardNode id={(item() as Extract<SubagentConversationItem, { kind: "card" }>).cardID}>
              {(node) => <ConversationCard node={node()} depth={0} collapsible={false} />}
            </StoreCardNode>
          }
        >
          {(grid) => (
            <div class="subagent-progress-grid-anchor" data-card-id={grid().id}>
              <SubagentProgressGrid
                sessionIDs={grid().sessionIDs}
                rows={props.subagentRows}
                activeSessionID={props.activeSubagentSessionID}
                onOpen={props.onOpenSubagentConversation}
              />
            </div>
          )}
        </Show>
      </ErrorBoundary>
    </div>
  )
}

function VirtualizedConversationCards(props: {
  container: HTMLElement
  pinnedCardID: () => string | null
  activeSubagentSessionID?: () => string
  onMeasuredContentChanged: () => void
  onCardScrollRequest: (request: ConversationCardScrollRequest) => {
    settle: (target: () => HTMLElement | null) => Promise<boolean>
    finish: () => void
  }
  onOpenSubagentConversation: (sessionID: string) => void
}) {
  let virtualizer: VirtualizerHandle | undefined
  const [focusedItemID, setFocusedItemID] = createSignal<string | null>(null)

  const records = createMemo(() => conversationAgentRecordsForSource(boardStore.selectedSource))
  const subagentRows = createMemo(() => new Map(subagentSessionRows(records()).map((row) => [row.sessionID, row])))
  const items = createMemo<SubagentConversationItem[]>(
    () =>
      buildSubagentConversationItems({
        order: cardTreeStore.order,
        cards: cardTreeStore.cards,
        records: conversationAgentStore.taskID === conversationAgentSourceKey(boardStore.selectedSource)
          ? conversationAgentStore.records
          : [],
      }),
    [],
    { equals: equalConversationItems },
  )
  const windowOrder = createMemo((previous: { ids: string[]; prepend: boolean }) => {
    const ids = items().map(item => item.id)
    const added = ids.length - previous.ids.length
    // Shift measured sizes with the same items. Otherwise a tall last message
    // lends its height to an unrelated row after prepending a page.
    const prepend = added > 0 && previous.ids.length > 0 &&
      previous.ids.every((id, index) => ids[index + added] === id)
    return { ids, prepend }
  }, { ids: [], prepend: false })
  const order = () => windowOrder().ids
  const indexByID = createMemo(() => new Map(order().map((id, index) => [id, index])))
  const itemByID = createMemo(() => new Map(items().map((item) => [item.id, item])))
  function subagentSessionForCard(cardID: string): string | undefined {
    const direct = subagentSessionIDFromProgressCardID(cardID)
    if (direct) return direct
    const sessionID = String(cardTreeStore.cards[cardID]?.sessionID || "")
    if (!sessionID) return undefined
    return subagentRows().has(sessionID) ? sessionID : undefined
  }

  function scrollTarget(cardID: string): {
    itemID: string
    cardID: string
    sessionID?: string
    transcriptTarget: boolean
  } | null {
    const directItem = itemByID().get(cardID)
    if (directItem?.kind === "card") {
      return { itemID: directItem.id, cardID, transcriptTarget: false }
    }
    const sessionID = subagentSessionForCard(cardID)
    if (sessionID) {
      const item = subagentGridItemForSession(items(), sessionID)
      if (!item) return null
      return {
        itemID: item.id,
        cardID: subagentProgressCardID(sessionID),
        sessionID,
        transcriptTarget: cardID !== subagentProgressCardID(sessionID),
      }
    }
    const topLevelID = topLevelCardIDForCard(cardID, cardTreeStore.order)
    if (!topLevelID || !itemByID().has(topLevelID)) return null
    return { itemID: topLevelID, cardID, transcriptTarget: false }
  }

  // Virtua drops the trailing buffer while scrolling. A resize at the live
  // edge would then retire a nearby delivery and remeasure its loading state.
  // Keep both sides of the same pixel budget using the list's own geometry.
  const [bufferedRange, setBufferedRange] = createSignal<readonly [number, number]>([0, -1], {
    equals: (a, b) => a[0] === b[0] && a[1] === b[1],
  })
  function syncBufferedRange() {
    const list = virtualizer
    if (!list || !list.viewportSize || !list.scrollSize) return
    const top = Math.max(0, list.scrollOffset)
    setBufferedRange([
      list.findItemIndex(Math.max(0, top - VIRTUAL_BUFFER_PIXELS)),
      list.findItemIndex(top + list.viewportSize + VIRTUAL_BUFFER_PIXELS),
    ])
  }

  const pinnedIndexes = createMemo(() => {
    const pinID = props.pinnedCardID()
    const ids = order()
    const target = pinID ? scrollTarget(pinID) : null
    const indexes = new Set<number>()
    const [first, last] = bufferedRange()
    for (let i = Math.max(0, first); i <= last && i < ids.length; i++) indexes.add(i)
    for (const itemID of [target?.itemID, focusedItemID()]) {
      const index = itemID ? indexByID().get(itemID) ?? -1 : -1
      if (index >= 0) indexes.add(index)
    }
    return [...indexes]
  })

  const scrollTargetElement = (cardID: string): HTMLElement | null => {
    const escaped = CSS.escape(cardID)
    return props.container.querySelector<HTMLElement>(`[data-card-id="${escaped}"]`)
  }

  const waitForScrollTargetElement = async (cardID: string): Promise<HTMLElement | null> => {
    for (let frame = 0; frame < CARD_SCROLL_TARGET_MAX_FRAMES; frame += 1) {
      const target = scrollTargetElement(cardID)
      if (target) return target
      await waitForAnimationFrame()
    }
    return scrollTargetElement(cardID)
  }

  function convergeMeasuredContent(): void {
    syncBufferedRange()
    props.onMeasuredContentChanged()
  }

  const measuredContentChangedOnFrame = createAnimationFrameScheduler(convergeMeasuredContent)

  const highlightCard = (cardID: string) => {
    const target = props.container.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(cardID)}"]`)
    if (!target) return
    target.classList.add("conversation-agent-target--pulse")
    window.setTimeout(() => target.classList.remove("conversation-agent-target--pulse"), 1400)
  }

  const scrollCardIntoView = async (request: ConversationCardScrollRequest): Promise<boolean> => {
    if (!virtualizer) return false
    const authority = captureApiAuthority(), epoch = boardStore.selectEpoch
    const owns = () => boardStore.selectEpoch === epoch && isApiAuthorityCurrent(authority)
    const target = scrollTarget(request.cardID)
    if (!target) return false
    const index = indexByID().get(target.itemID) ?? -1
    if (index < 0) return false
    if ((target.transcriptTarget || request.messageID) && target.sessionID) {
      props.onOpenSubagentConversation(target.sessionID)
    }
    const navigation = props.onCardScrollRequest(request)
    try {
      // The existing pin mounts the real card without a competing index scroll.
      const cardElement = await waitForScrollTargetElement(target.cardID)
      if (!cardElement || !owns()) return false
      if (request.readingRestore) return true
      if (request.messageID && target.sessionID) {
        return await requestConversationCardScroll({ ...request, surface: "subagent", sessionID: target.sessionID })
      }
      const resolveElement = conversationNavigationTarget(cardElement, request)
      if (!resolveElement) return false
      let element = resolveElement()
      for (let frame = 0; !element && frame < CARD_SCROLL_TARGET_MAX_FRAMES; frame++) {
        await waitForAnimationFrame()
        if (!owns()) return false
        element = resolveElement()
      }
      if (!element?.isConnected || !owns()) return false
      element.scrollIntoView({
        block: request.block ?? "start",
        inline: "nearest",
        behavior: "auto",
      })
      if (!await navigation.settle(resolveElement) || !owns()) return false
      element = resolveElement()
      if (!element?.isConnected) return false
      if (request.highlight) {
        if (request.messageID) {
          const highlighted = element
          highlighted.classList.add("conversation-agent-target--pulse")
          window.setTimeout(() => highlighted.classList.remove("conversation-agent-target--pulse"), 1400)
        } else highlightCard(target.cardID)
      }
      return true
    } finally {
      navigation.finish()
    }
  }

  const VirtualWindowShell = (shellProps: CustomContainerComponentProps) => {
    // Keep one dynamic style object so library updates retain the surrounding
    // surface's modal and interaction policy while rendered controls scroll.
    const windowStyle = createMemo(() => ({ ...shellProps.style, "pointer-events": "inherit" as const }))
    // Virtua publishes the window height synchronously while measuring its children.
    // React to that measurement directly, before observing the parent could create a resize loop.
    createEffect(on(() => windowStyle().height, () => measuredContentChangedOnFrame.schedule()))
    return (
      <div
        ref={shellProps.ref}
        class="conversation-virtual-window"
        data-follow-size="managed"
        data-count={order().length}
        style={windowStyle()}
      >
        {shellProps.children}
      </div>
    )
  }

  onMount(() => {
    const ro = new ResizeObserver(measuredContentChangedOnFrame.schedule)
    ro.observe(props.container)
    const stopCardScrollListener = listenConversationCardScroll(scrollCardIntoView)
    const onLayoutShiftSignal = () => {
      measuredContentChangedOnFrame.schedule()
    }
    const syncFocusedItem = (target: EventTarget | null) => {
      const item = target instanceof Element ? target.closest("[data-virtual-card-id]") : null
      setFocusedItemID(item && props.container.contains(item) ? item.getAttribute("data-virtual-card-id") : null)
    }
    const onFocusChange = (event: FocusEvent) => {
      syncFocusedItem(event.type === "focusout" ? event.relatedTarget : event.target)
    }
    syncFocusedItem(document.activeElement)
    props.container.addEventListener("focusin", onFocusChange)
    props.container.addEventListener("focusout", onFocusChange)
    props.container.addEventListener("click", onLayoutShiftSignal, { passive: true })
    props.container.addEventListener("transitionend", onLayoutShiftSignal, true)
    onCleanup(() => {
      props.container.removeEventListener("focusin", onFocusChange)
      props.container.removeEventListener("focusout", onFocusChange)
      props.container.removeEventListener("click", onLayoutShiftSignal)
      props.container.removeEventListener("transitionend", onLayoutShiftSignal, true)
      ro.disconnect()
      measuredContentChangedOnFrame.cancel()
      stopCardScrollListener()
    })
  })

  const visibleTreeGeneration = () => (order().length > 0 ? cardTreeStore.treeEpoch : 0)
  const visibleTreeGenerations = () => {
    const generation = visibleTreeGeneration()
    return generation ? [generation] : []
  }

  return (
    <For each={visibleTreeGenerations()}>
      {() => {
        let ownedHandle: VirtualizerHandle | undefined
        onCleanup(() => {
          if (virtualizer === ownedHandle) {
            virtualizer = undefined
            setBufferedRange([0, -1])
          }
        })
        return (
          <Virtualizer
            ref={(handle) => {
              if (handle) {
                ownedHandle = handle
                virtualizer = handle
                measuredContentChangedOnFrame.schedule()
                return
              }
              if (virtualizer === ownedHandle) virtualizer = undefined
            }}
            data={order()}
            shift={windowOrder().prepend}
            scrollRef={props.container}
            bufferSize={0}
            onScroll={syncBufferedRange}
            itemSize={ESTIMATED_CARD_HEIGHT}
            keepMounted={pinnedIndexes()}
            as={VirtualWindowShell}
          >
            {(id) => {
              const currentItem = (): SubagentConversationItem => {
                const item = itemByID().get(id)
                if (!item) throw new Error(`conversation virtualizer missing projected item ${id}`)
                return item
              }
              return (
                <VirtualizedConversationItem
                  item={currentItem}
                  isLast={() => id === order().at(-1)}
                  subagentRows={subagentRows}
                  activeSubagentSessionID={props.activeSubagentSessionID}
                  onOpenSubagentConversation={props.onOpenSubagentConversation}
                />
              )
            }}
          </Virtualizer>
        )
      }}
    </For>
  )
}

// ── Conversation Component ──
//
// Reads directly from `cardTreeStore`, the single reactive source of truth
// maintained by `services/tree-writer.ts`. Each top-level card id in
// `cardTreeStore.order` resolves to a CardNode via `cardTreeStore.cards[id]`;
// `<Card>` then walks the card's `childIDs` via the same proxy dereference,
// so targeted writes to any descendant update only that branch of the DOM.
// See specs/current/architecture/07-panel-reactivity.md for the design rationale.

export function Conversation(props: {
  container: HTMLElement
  item: () => WorkLedgerItemRow | null
  selectionReadFailed: boolean
  homeActive: boolean
  launcherIntent: ComposerIntent
  onComposerIntentChange?: (intent: ComposerIntent) => void | Promise<void>
  onFiles: () => void
  filesAvailable: () => boolean
  acceptedSubmissionRevision: number
  activeSubagentSessionID?: () => string
  onOpenSubagentConversation: (sessionID: string) => void
  onOpenMissionBoard: () => void
}) {
  const el = props.container
  let scrollController: AutoScrollController | undefined
  let reader: {
    key: string
    source: BoardSource
    authority: ApiAuthority
    pending?: MainConversationReadingPosition & { alignBottom?: boolean }
    restoring: boolean
  } | undefined
  let mounted = false
  let historyLoadInFlight = false
  let historyIntentUntil = 0
  let touchStartY: number | null = null

  const hasItems = selectedConversationHasVisibleItems

  const [tracking, setTracking] = createSignal(true)
  const readingKey = () => {
    const source = boardStore.selectedSource
    return source ? JSON.stringify([captureApiAuthority().revision, source.kind, source.id]) : ""
  }
  const ownsReader = (owner: NonNullable<typeof reader>) => reader === owner &&
    isApiAuthorityCurrent(owner.authority) && readingKey() === owner.key
  const rememberReadingPosition = (currentLayout = false) => {
    const owner = reader
    if (!owner || !ownsReader(owner) || owner.pending || !scrollController?.canCaptureReading() || boardStore.taskSwitching ||
      !ownsConversationHistory(owner.source, owner.authority) || !hasItems() || !el.isConnected ||
      el.clientHeight <= 0 || el.clientWidth <= 0 || el.closest("[inert], [hidden]")) return
    const position = scrollController.readingPosition()
    const remembered = mainReadingPosition(owner.key)
    // Layout-induced scroll/clamp events must not replace the pre-resize reader.
    // Explicit reading input and settled restoration can adopt the new layout.
    if (!currentLayout && remembered && !remembered.following && remembered.viewportWidth !== el.clientWidth && !scrollController.hasScrollInput()) return
    const anchor = position.following ? undefined : captureConversationReadingAnchor(el, remembered?.anchor)
    setMainReadingPosition(owner.key, { ...position, viewportWidth: el.clientWidth, anchor })
  }
  const changeTracking = (following: boolean, explicit = true) => {
    if (explicit && reader?.pending) {
      reader.pending = undefined
      reader.restoring = false
      setHistoryAnchorPinID(null)
    }
    setTracking(following)
    rememberReadingPosition(true)
  }
  const createReaderController = (
    position: MainConversationReadingPosition | undefined,
    restoration?: { resolveTop?: () => number | null; onRestoreSettled: (restored: boolean) => void },
  ) => {
    scrollController?.cleanup()
    setTracking(position?.following ?? true)
    const layoutRoot = el.parentElement
    if (!layoutRoot) throw new Error("Main conversation layout owner is missing")
    scrollController = setupAutoScroll(el, {
      initialPosition: position && !position.following ? { kind: "position", top: position.top, layoutRoot, ...restoration } : { kind: "bottom" },
      isTracking: () => tracking() && !missionContextReadingKey(),
      onUserScrollUp: () => changeTracking(false),
      onFollowRequested: () => changeTracking(true),
      onPositionRestored: () => rememberReadingPosition(true),
    })
  }
  const bindReader = () => {
    if (!mounted) return
    setHistoryAnchorPinID(null)
    const source = boardStore.selectedSource
    const key = readingKey()
    const position = key ? untrack(() => mainReadingPosition(key)) : undefined
    reader = source ? { key, source, authority: captureApiAuthority(), pending: position && !position.following ? position : undefined, restoring: false } : undefined
    historyIntentUntil = 0
    createReaderController(position && !position.following ? { ...position, top: position.anchor ? 0 : position.top } : position)
    resumeReadingOnFrame.schedule()
  }
  const resumeReading = async () => {
    const owner = reader
    const position = owner?.pending
    if (!owner || !position || owner.restoring || !ownsReader(owner) || boardStore.taskSwitching ||
      !ownsConversationHistory(owner.source, owner.authority)) return
    owner.restoring = true
    let handedToController = false
    const onRestoreSettled = (restored: boolean) => {
      if (!ownsReader(owner) || owner.pending !== position) return
      owner.pending = undefined
      owner.restoring = false
      setHistoryAnchorPinID(null)
      if (restored) rememberReadingPosition(true)
    }
    try {
      const anchor = position.anchor
      if (position.alignBottom) {
        createReaderController(position, { resolveTop: () => el.scrollHeight, onRestoreSettled })
      } else if (anchor) {
        const targetCard = () => renderedConversationCardTargetForMessage(anchor.messageID)?.renderedCardID
        while (ownsReader(owner) && owner.pending === position && !targetCard() && canLoadOlderConversationHistory(owner.source)) {
          if (!await loadOlderConversationHistory(owner.source, owner.authority)) break
        }
        if (!ownsReader(owner) || owner.pending !== position) return
        const cardID = targetCard()
        if (!cardID) throw new Error(`Main reading message ${anchor.messageID} is outside current conversation history`)
        if (conversationReadingAnchorOwner(el, anchor)) setHistoryAnchorPinID(cardID)
        else if (!await requestConversationCardScroll({ cardID, block: "start", readingRestore: true }))
          throw new Error(`Main reading card ${cardID} could not be mounted`)
        if (!ownsReader(owner) || owner.pending !== position) return
        let element = conversationReadingAnchorOwner(el, anchor)
        for (let frame = 0; (!element || element.getBoundingClientRect().height <= 0) && frame < CARD_SCROLL_TARGET_MAX_FRAMES; frame++) {
          await waitForAnimationFrame()
          if (!ownsReader(owner) || owner.pending !== position) return
          element = conversationReadingAnchorOwner(el, anchor)
        }
        if (!element) throw new Error(`Main reading message ${anchor.messageID} has no visible ${anchor.kind} anchor`)
        createReaderController(position, {
          resolveTop: () => {
            if (!ownsReader(owner) || owner.pending !== position) return null
            return resolveConversationReadingTop(el, anchor)
          },
          onRestoreSettled,
        })
      } else createReaderController(position, { onRestoreSettled })
      handedToController = true
      scrollController?.contentChanged()
    } finally {
      if (!handedToController) {
        owner.restoring = false
        if (ownsReader(owner)) setHistoryAnchorPinID(null)
      }
    }
  }
  const resumeReadingOnFrame = createAnimationFrameScheduler(() => {
    const owner = reader
    const position = owner?.pending
    void resumeReading().catch(error => {
      if (!owner || !ownsReader(owner) || owner.pending !== position ||
        (error instanceof DOMException && error.name === "AbortError")) return
      AppLog.error("conversation", "Main reading position could not be restored", {
        diagnosticID: `conversation-reading:${owner.key}`,
        diagnosticTitle: "Reading position could not be restored",
        diagnosticMessage: "The conversation is available; its saved reading location could not be restored.",
        diagnosticDetails: renderErrorMessage(error),
        source: owner.source,
      })
    })
  })
  const measuredContentChanged = () => {
    const owner = reader
    if (owner && ownsReader(owner) && !owner.pending && !tracking() && scrollController?.canCaptureReading() && !scrollController.hasScrollInput() && el.clientWidth > 0) {
      const position = mainReadingPosition(owner.key)
      if (position && !position.following && position.viewportWidth !== el.clientWidth) {
        // Align a paused live edge once on reflow, without enabling follow
        // or applying that alignment to a later navigation back to this chat.
        owner.pending = { ...position, alignBottom: position.atBottom }
        owner.restoring = false
        resumeReadingOnFrame.schedule()
      }
    }
    scrollController?.contentChanged()
  }
  const [pinnedCard, setPinnedCard] = createSignal<{ cardID: string; request?: ConversationCardScrollRequest } | null>(null)
  const historyAnchorPinID = () => pinnedCard()?.cardID ?? null
  const setHistoryAnchorPinID = (cardID: string | null) => setPinnedCard(cardID ? { cardID } : null)
  const beginCardNavigation = (request: ConversationCardScrollRequest) => {
    changeTracking(false, !request.readingRestore)
    setPinnedCard({ cardID: request.cardID, request })
    const owner = reader
    return {
      finish: () => {
        if (!request.readingRestore && pinnedCard()?.request === request) setPinnedCard(null)
      },
      settle: async (target: () => HTMLElement | null) => {
        if (!owner || !ownsReader(owner) || pinnedCard()?.request !== request) return false
        const element = target()
        if (!element?.isConnected) return false
        const offset = transcriptReadingOffset(el, element)
        let position: MainConversationReadingPosition | undefined
        const current = () => ownsReader(owner) && pinnedCard()?.request === request &&
          (!position || owner.pending === position)
        const resolveTop = () => {
          const element = target()
          return current() && element?.isConnected
            ? Math.max(0, el.scrollTop + element.getBoundingClientRect().top - el.getBoundingClientRect().top - offset)
            : null
        }
        const top = resolveTop()
        if (top === null) return false
        position = { top, following: false, viewportWidth: el.clientWidth }
        owner.pending = position
        owner.restoring = true
        return new Promise<boolean>((resolve) => {
          createReaderController(position, {
            resolveTop,
            onRestoreSettled: (restored) => {
              const accepted = current()
              if (ownsReader(owner) && owner.pending === position) {
                owner.pending = undefined
                owner.restoring = false
                if (restored && accepted) rememberReadingPosition(true)
              }
              resolve(restored && accepted && Boolean(target()?.isConnected))
            },
          })
          scrollController?.contentChanged()
        })
      },
    }
  }
  const [scrollButtonMount, setScrollButtonMount] = createSignal<HTMLElement | null>(null)
  const [homePromptMount, setHomePromptMount] = createSignal<HTMLElement | null>(null)
  const [homeAfterMount, setHomeAfterMount] = createSignal<HTMLElement | null>(null)
  const isSessionSource = () => boardStore.selectedSource?.kind === "session"
  const sessionBoard = () => (isSessionSource() ? (boardStore.board as any) : null)
  const emptyMissionSource = createMemo(() => {
    const source = boardStore.selectedSource
    const board = boardStore.board
    if (
      source?.kind !== "session" ||
      source.sessionKind !== "mission" ||
      board?.kind !== "session" ||
      board.sessionID !== source.id ||
      boardStore.taskSwitching ||
      hasItems()
    )
      return null
    return source
  })
  const emptyMissionItem = createMemo(() => {
    const source = emptyMissionSource()
    const item = props.item()
    if (!source || item?.kind !== "mission" || item.sessionID !== source.id ||
      projectDirectoryKey(item.directory) !== projectDirectoryKey(source.directory || "")) return null
    return item
  })
  const missionContextReadingKey = createMemo(() => emptyMissionItem() ? readingKey() : "")
  const currentTaskID = () => (isSessionSource() ? "" : String(activeTaskID() || boardStore.board?.task?.id || ""))
  const taskContextItem = () => {
    if (isSessionSource()) return null
    const taskID = currentTaskID()
    const tasks = [...boardStore.tasks, ...boardStore.pendingTasks]
    if (taskID) {
      return tasks.find((item: any) => item?.task?.id === taskID || item?.id === taskID) || null
    }
    return null
  }
  const taskContextID = () => {
    const item = taskContextItem()
    return currentTaskID() || String(item?.task?.id || item?.id || "")
  }
  const selectedTaskItem = () => {
    const taskID = currentTaskID()
    if (!taskID) return null
    return (
      boardStore.tasks.find((item: any) => item?.task?.id === taskID) ||
      boardStore.pendingTasks.find((item: any) => item?.task?.id === taskID || item?.id === taskID) ||
      null
    )
  }
  const selectedBoardTask = () => boardStore.board?.task ?? null
  const selectedTaskTitle = () => {
    if (isSessionSource()) {
      const sessionID = String(boardStore.selectedSource?.id || "")
      const ledgerSession = sessionID ? workLedgerSessionExecution(sessionID) : null
      return clipText(sessionBoard()?.title || ledgerSession?.title || sessionID)
    }
    const item = selectedTaskItem() || taskContextItem()
    const ledgerTask = currentTaskID() ? workLedgerTaskExecution(currentTaskID()) : null
    return clipText(
      item?.task?.title || item?.overview?.headline || selectedBoardTask()?.title || ledgerTask?.title || currentTaskID(),
    )
  }
  const selectedTaskStatus = () => {
    if (isSessionSource()) return String(sessionBoard()?.status || "")
    const item = selectedTaskItem() || taskContextItem()
    if (item?._pending) return "running"
    return String(item?.task?.status || selectedBoardTask()?.status || "")
  }
  const selectedTaskPresentationStatus = () => selectedTaskStatus().trim() || "idle"
  const selectedTaskDirectoryText = () => {
    if (isSessionSource()) return compactPath(sessionBoard()?.directory || "")
    const item = selectedTaskItem() || taskContextItem()
    return compactPath(item?.task?.directory || selectedBoardTask()?.directory || "")
  }
  const selectedTaskLoadError = () => {
    const failure = boardStore.taskSelectionError
    return failure?.taskID === currentTaskID() ? failure : null
  }
  const homeContentActive = () => props.homeActive && !taskContextID() && !selectedTaskLoadError() && !hasItems()
  const retryTaskLoad = () => {
    void retrySelectedTaskSelection().catch(() => undefined)
  }
  const selectedSessionDirectory = () => {
    if (!isSessionSource()) return ""
    const sessionID = String(boardStore.selectedSource?.id || "")
    const session = conversationSessionStore.sessions.find((item) => item.id === sessionID)
    return String(sessionBoard()?.directory || session?.directory || "").trim()
  }
  const homeProjectDirectory = () => selectedSessionDirectory() || settingsStore.directory.trim()
  const homeProjectName = (directory: string, customName?: string) => {
    const label = { directory, customName, unknownName: directory, implicitProjectName: t("work_ledger.implicit_project_row") }
    return customName?.trim() ? projectDisplayName(label) : projectLedgerDisplayName(label)
  }
  const homeProjectLabel = createMemo(() => {
    if (!homeContentActive()) return ""
    const directory = homeProjectDirectory()
    const project = workLedgerProject(directory)
    const name = homeProjectName(directory, project?.title)
    if (!project) return name
    const projects = workLedgerProjects().map((row) => ({
      directory: row.directory,
      name: homeProjectName(row.directory, row.title),
    }))
    const hint = projectDirectoryHints(projects).get(project.directory)
    return hint ? t("chat.home_project_with_context", { name, hint }) : name
  })
  const currentLaunchMode = createMemo<WelcomeSuggestionLaunchMode>(() =>
    props.launcherIntent.conversationTarget === "mission"
      ? "mission"
      : props.launcherIntent.productPillar === "code"
        ? "code"
        : "work",
  )

  const fallbackHomeSuggestions = createMemo<WelcomeSuggestionItem[]>(() => {
    const mode = currentLaunchMode()
    const base: WelcomeSuggestionItem[] = [
      {
        id: "long-range-orchestration",
        category: "starter",
        icon: "mission",
        label: t("chat.home_suggestion.long_range_orchestration"),
        prompt: t("chat.home_suggestion.long_range_orchestration_prompt"),
        launchMode: "mission",
      },
      {
        id: "bug",
        category: "starter",
        icon: "bug",
        label: t("chat.home_suggestion.bug"),
        prompt: t("chat.home_suggestion.bug_prompt"),
        launchMode: "code",
      },
      {
        id: "expert-squad",
        category: "starter",
        icon: "avatar-assistant",
        label: t("chat.home_suggestion.expert_squad"),
        prompt: t("chat.home_suggestion.expert_squad_prompt"),
        launchMode: "code",
      },
      {
        id: "research",
        category: "starter",
        icon: "avatar-deep-research",
        label: t("chat.home_suggestion.research"),
        prompt: t("chat.home_suggestion.research_prompt"),
        launchMode: "work",
      },
      {
        id: "webpage",
        category: "starter",
        icon: "web-search",
        label: t("chat.home_suggestion.webpage"),
        prompt: t("chat.home_suggestion.webpage_prompt"),
        launchMode: "work",
      },
      {
        id: "presentation",
        category: "starter",
        icon: "presentation",
        label: t("chat.home_suggestion.presentation"),
        prompt: t("chat.home_suggestion.presentation_prompt"),
        launchMode: "work",
      },
    ]
    return base.sort((left, right) => {
      const leftRank = left.launchMode === mode ? 0 : left.launchMode === "mission" ? 1 : 2
      const rightRank = right.launchMode === mode ? 0 : right.launchMode === "mission" ? 1 : 2
      return leftRank - rightRank
    })
  })

  const [welcomeSuggestionsPayload, setWelcomeSuggestionsPayload] = createSignal<WelcomeSuggestionsPayload | null>(null)
  const [deferredSuggestionsPayload, setDeferredSuggestionsPayload] = createSignal<WelcomeSuggestionsPayload | null>(null)
  const [refreshingSuggestions, setRefreshingSuggestions] = createSignal(false)
  const [suggestionsPointerInside, setSuggestionsPointerInside] = createSignal(false)
  let suggestionsBarEl: HTMLDivElement | undefined
  let manualRefreshController: AbortController | undefined

  const canHotSwapSuggestions = () => {
    if (suggestionsPointerInside()) return false
    if (suggestionsBarEl && document.activeElement && suggestionsBarEl.contains(document.activeElement)) return false
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (textarea && textarea.value.trim().length > 0) return false
    return true
  }

  const flushDeferredSuggestions = () => {
    const pending = deferredSuggestionsPayload()
    if (!pending || !canHotSwapSuggestions()) return
    setWelcomeSuggestionsPayload(pending)
    setDeferredSuggestionsPayload(null)
  }

  createEffect(() => {
    const active = homeContentActive()
    const connected = appStore.connected
    const directory = homeProjectDirectory()
    const locale = localeTag()
    if (!active || !connected) {
      manualRefreshController?.abort()
      manualRefreshController = undefined
      setRefreshingSuggestions(false)
      setDeferredSuggestionsPayload(null)
      if (!connected) setWelcomeSuggestionsPayload(null)
      return
    }
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const owns = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)

    void (async () => {
      try {
        const initial = await fetchWelcomeSuggestions({
          directory,
          locale,
          launchMode: untrack(currentLaunchMode),
          authority,
          signal: controller.signal,
        })
        if (!owns()) return
        setWelcomeSuggestionsPayload(initial)
        setDeferredSuggestionsPayload(null)

        if (initial.stale && initial.hasPersonalizationSignal) {
          setRefreshingSuggestions(true)
          try {
            const refreshed = await refreshWelcomeSuggestions({
              directory,
              locale,
              launchMode: untrack(currentLaunchMode),
              authority,
              signal: controller.signal,
            })
            if (!owns()) return
            if (canHotSwapSuggestions()) {
              setWelcomeSuggestionsPayload(refreshed)
            } else {
              setDeferredSuggestionsPayload(refreshed)
            }
          } finally {
            if (owns()) setRefreshingSuggestions(false)
          }
        }
      } catch {
        // Keep localized starter fallback quietly if offline or aborted.
      }
    })()
  })

  const handleManualRefreshSuggestions = async () => {
    if (refreshingSuggestions() || !appStore.connected || !homeContentActive()) return
    manualRefreshController?.abort()
    const controller = new AbortController()
    manualRefreshController = controller
    const authority = captureApiAuthority()
    const directory = homeProjectDirectory()
    const locale = localeTag()
    setRefreshingSuggestions(true)
    try {
      const refreshed = await refreshWelcomeSuggestions({
        directory,
        locale,
        launchMode: currentLaunchMode(),
        force: true,
        authority,
        signal: controller.signal,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setDeferredSuggestionsPayload(null)
      setWelcomeSuggestionsPayload(refreshed)
    } catch {
      // Retain existing suggestions quietly on transient failure.
    } finally {
      if (manualRefreshController === controller) {
        manualRefreshController = undefined
        setRefreshingSuggestions(false)
      }
    }
  }

  const homeSuggestions = createMemo<WelcomeSuggestionItem[]>(() => {
    const payload = welcomeSuggestionsPayload()
    if (!payload || payload.items.length === 0) return fallbackHomeSuggestions()
    if (payload.source === "starter") {
      const mode = currentLaunchMode()
      return [...payload.items].sort((left, right) => {
        const leftRank = left.launchMode === mode ? 0 : left.launchMode === "mission" ? 1 : 2
        const rightRank = right.launchMode === mode ? 0 : right.launchMode === "mission" ? 1 : 2
        return leftRank - rightRank
      })
    }
    return payload.items
  })

  const homeSuggestionScope = () => JSON.stringify([
    captureApiAuthority().revision,
    boardStore.selectEpoch,
    homeContentActive(),
    homeProjectDirectory(),
    props.launcherIntent.productPillar,
    props.launcherIntent.conversationTarget,
  ])
  const [homeSuggestionFailure, setHomeSuggestionFailure] = createSignal<{ error: unknown } | null>(null)
  createEffect(on(homeSuggestionScope, () => setHomeSuggestionFailure(null)))
  const fillHomeSuggestionPrompt = async (item: WelcomeSuggestionItem) => {
    const value = item.prompt
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (!textarea) return
    const draft = textarea.value
    const authority = captureApiAuthority()
    const scope = homeSuggestionScope()
    const ownsHome = () =>
      textarea.isConnected &&
      homeContentActive() &&
      isApiAuthorityCurrent(authority) &&
      homeSuggestionScope() === scope &&
      document.querySelector("#solidChatComposer textarea") === textarea
    const current = () => ownsHome() && textarea.value === draft
    setHomeSuggestionFailure(null)
    if (draft.trim()) {
      try {
        const result = await showAppDialog({
          title: t("chat.home_suggestion.replace_title"),
          message: t("chat.home_suggestion.replace_message", { example: value }),
          okLabel: t("chat.home_suggestion.replace_confirm"),
          cancelLabel: t("chat.home_suggestion.keep_draft"),
          cancel: true,
          openingGuard: current,
          returnFocusTarget: () => ownsHome() ? textarea : null,
        })
        if (!result.confirmed) return
      } catch (error) {
        if (current()) setHomeSuggestionFailure({ error })
        return
      }
    }
    if (!current()) return
    if (!draft.trim() && item.launchMode && item.launchMode !== currentLaunchMode() && props.onComposerIntentChange) {
      const nextIntent: ComposerIntent =
        item.launchMode === "mission"
          ? { productPillar: props.launcherIntent.productPillar, conversationTarget: "mission" }
          : { productPillar: item.launchMode, conversationTarget: "chat" }
      await props.onComposerIntentChange(nextIntent)
      if (!homeContentActive() || !isApiAuthorityCurrent(authority)) return
    }
    const activeTextarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (!activeTextarea) return
    activeTextarea.value = value
    activeTextarea.dispatchEvent(new Event("input", { bubbles: true }))
    activeTextarea.focus()
  }

  onMount(() => {
    const mount = el.parentElement
    if (!mount) throw new Error("Conversation requires chatScroll to be mounted inside conversation-scroll-shell")
    const promptMount = document.getElementById("solidChatHomePromptMount")
    const afterMount = document.getElementById("solidChatHomeAfterMount")
    const composerMount = document.getElementById("solidChatComposer")
    if (!promptMount || !afterMount || !composerMount) throw new Error("Conversation composition mounts are missing")
    const syncComposerClearance = () => {
      if (el.clientHeight <= 0) return
      el.style.setProperty("--conversation-composer-block-size", `${composerMount.getBoundingClientRect().height}px`)
      scrollController?.contentChanged()
    }
    const composerClearanceOnFrame = createAnimationFrameScheduler(syncComposerClearance)
    setScrollButtonMount(composerMount)
    setHomePromptMount(promptMount)
    setHomeAfterMount(afterMount)
    mounted = true
    bindReader()
    const stopReadingCapture = registerMainReadingCapture(rememberReadingPosition)
    const stopNativeTooltips = suppressMessageNativeTooltips(el)
    syncComposerClearance()
    const composerObserver = new ResizeObserver(composerClearanceOnFrame.schedule)
    composerObserver.observe(composerMount)
    // Conversation is rendered directly into an existing `.chat-scroll`
    // host owned by main.tsx. The host remains the
    // single scroll container while `virtua` owns only the virtualized
    // content window inside it.
    const markHistoryIntent = () => {
      historyIntentUntil = Date.now() + 700
    }
    const hasHistoryIntent = () => Date.now() <= historyIntentUntil
    const onHistoryWheel = (event: WheelEvent) => {
      if (!scrollController?.canCaptureReading()) return
      if (event.deltaY < 0) markHistoryIntent()
    }
    const keyboardLineStep = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight)
      return Number.isFinite(lineHeight) ? lineHeight * 3 : el.clientHeight * 0.1
    }
    const keyboardScrollActions: Record<string, () => void> = {
      ArrowUp: () => el.scrollBy({ top: -keyboardLineStep(), behavior: "smooth" }),
      ArrowDown: () => el.scrollBy({ top: keyboardLineStep(), behavior: "smooth" }),
      PageUp: () => el.scrollBy({ top: -el.clientHeight * 0.9, behavior: "smooth" }),
      PageDown: () => el.scrollBy({ top: el.clientHeight * 0.9, behavior: "smooth" }),
      Home: () => el.scrollTo({ top: 0, behavior: "smooth" }),
      End: () => el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }),
    }
    const onHistoryKeyDown = (event: KeyboardEvent) => {
      if (!scrollController?.canCaptureReading()) return
      if (event.target !== el || event.defaultPrevented) return
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const scroll = keyboardScrollActions[event.key]
      if (!scroll) return
      event.preventDefault()
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") markHistoryIntent()
      scroll()
    }
    const onHistoryTouchStart = (event: TouchEvent) => {
      if (!scrollController?.canCaptureReading()) return
      touchStartY = event.touches[0]?.clientY ?? null
    }
    const onHistoryTouchMove = (event: TouchEvent) => {
      if (!scrollController?.canCaptureReading()) return
      const y = event.touches[0]?.clientY ?? null
      if (touchStartY !== null && y !== null && y > touchStartY + 8) {
        markHistoryIntent()
      }
    }
    const captureOnFrame = createAnimationFrameScheduler(() => {
      if (!tracking()) rememberReadingPosition()
    })
    const onHistoryScroll = () => {
      if (!scrollController?.canCaptureReading()) return
      if (!tracking()) captureOnFrame.schedule()
      if (reader?.pending) return
      if (historyLoadInFlight || el.scrollTop > 96 || !hasHistoryIntent()) return
      const source = boardStore.selectedSource
      if (!canLoadOlderConversationHistory(source)) return
      historyIntentUntil = 0
      historyLoadInFlight = true
      const owner = reader
      let anchor: ReturnType<typeof firstVisibleConversationAnchor> = null
      let inputRevision: number | undefined
      const controller = scrollController
      void loadOlderConversationHistory(source, owner?.authority, {
        kind: "scroll",
        beforeCommit() {
          if (reader !== owner || !mounted || pinnedCard() || scrollController !== controller) return
          inputRevision = controller.readingRevision()
          anchor = firstVisibleConversationAnchor(el)
          if (anchor) setHistoryAnchorPinID(anchor.id)
        },
      })
        .then((loaded) => {
          if (!loaded || !anchor) return
          const id = anchor.id
          return restoreConversationAnchor(el, anchor, () =>
            mounted && reader === owner && controller === scrollController && controller.readingRevision() === inputRevision &&
            pinnedCard()?.cardID === id && !pinnedCard()?.request && !tracking(),
          )
        })
        .catch((error) => {
          if (error instanceof DOMException && error.name === "AbortError") return
          // loadOlderConversationHistory owns visible AppLog diagnostics.
        })
        .finally(() => {
          if (anchor && reader === owner && pinnedCard()?.cardID === anchor.id && !pinnedCard()?.request)
            setHistoryAnchorPinID(null)
          historyLoadInFlight = false
        })
    }
    el.addEventListener("wheel", onHistoryWheel, { passive: true })
    el.addEventListener("keydown", onHistoryKeyDown)
    el.addEventListener("touchstart", onHistoryTouchStart, { passive: true })
    el.addEventListener("touchmove", onHistoryTouchMove, { passive: true })
    el.addEventListener("scroll", onHistoryScroll, { passive: true })
    onCleanup(() => {
      el.removeEventListener("wheel", onHistoryWheel)
      el.removeEventListener("keydown", onHistoryKeyDown)
      el.removeEventListener("touchstart", onHistoryTouchStart)
      el.removeEventListener("touchmove", onHistoryTouchMove)
      el.removeEventListener("scroll", onHistoryScroll)
      captureOnFrame.cancel()
      composerObserver.disconnect()
      composerClearanceOnFrame.cancel()
      el.style.removeProperty("--conversation-composer-block-size")
      rememberReadingPosition()
      mounted = false
      stopReadingCapture()
      stopNativeTooltips()
      resumeReadingOnFrame.cancel()
      reader = undefined
      scrollController?.cleanup()
      scrollController = undefined
    })
  })

  createEffect(on(readingKey, bindReader, { defer: true }))
  createEffect(on(missionContextReadingKey, (key, previous) => {
    if (key) el.scrollTop = 0
    if (key || previous) scrollController?.contentChanged()
  }))

  createEffect(
    on(
      () => cardTreeStore.treeEpoch,
      () => {
        // Every replacement remounts Virtua, which can clamp the old scrollport.
        // Restore the saved reader against the new message/source geometry even
        // when the replacement explicitly preserves the current conversation.
        bindReader()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      publishedCardTreeVersion,
      () => {
        scrollController?.contentChanged()
        resumeReadingOnFrame.schedule()
      },
      { defer: true },
    ),
  )

  const emptyText = () => t("chat.empty")
  const scrollBottomLabel = () => t("chat.scroll_bottom")
  const scrollToBottom = () => {
    changeTracking(true)
    scrollController?.scrollToBottom()
    rememberReadingPosition()
  }

  createEffect(on(() => props.acceptedSubmissionRevision, scrollToBottom, { defer: true }))

  return (
    <>
      <Show when={emptyMissionItem()}>
        {(mission) => (
          <section class="chat-empty mission-empty-context" aria-label={t("mission.conversation.context")}>
            <div class="chat-empty-marker" aria-hidden="true">
              <Icon name="mission" size="large" />
            </div>
            <div class="mission-empty-context__body">
              <span class="chat-empty-kicker">
                {mission().pendingPromptText ? t("mission_board.create.manual_draft") : t("chat.empty")}
              </span>
              <h2 class="chat-empty-title">{mission().title || t("mission.title")}</h2>
              <Show when={mission().pendingPromptText} keyed>
                {(request) => (
                  <div
                    class="mission-empty-context__request"
                    role="region"
                    aria-label={t("mission.conversation.saved_request")}
                    tabIndex={0}
                  >
                    {request}
                  </div>
                )}
              </Show>
              <Show when={!props.selectionReadFailed}>
                <p class="mission-empty-context__hint">
                  {mission().archived !== undefined
                    ? t("mission.conversation.archived_hint")
                    : mission().pendingPromptText
                      ? t("mission.conversation.draft_hint")
                      : t("mission.conversation.empty_hint")}
                </p>
                <Show when={mission().archived === undefined}>
                  <div class="chat-empty-actions">
                    <Button type="button" variant="outline" size="sm" tone="neutral" onClick={props.onOpenMissionBoard}>
                      <Icon name="mission" size="compact" />
                      {t("mission_board.title")}
                    </Button>
                  </div>
                </Show>
              </Show>
            </div>
          </section>
        )}
      </Show>
      <Show when={taskContextID() && selectedTaskLoadError()} keyed>
        {(failure) => {
          const summary = failure.summary || formatErrorSummary(failure.details)
          const showDiagnostics = Boolean(failure.details && failure.details.trim() !== summary.trim())
          return (
            <div class="chat-empty chat-empty--task chat-empty--task-error" role="alert">
              <div class="chat-empty-marker" aria-hidden="true">
                <Icon name="status-failed" class="chat-empty-icon" size="display" />
              </div>
              <div class="chat-empty-copy">
                <span class="chat-empty-kicker">{t("chat.task_load_failed")}</span>
                <strong class="chat-empty-title">{clipText(failure.title || selectedTaskTitle() || failure.taskID)}</strong>
                <Show when={summary}>
                  <p class="chat-empty-error-details">{clipText(summary, 200)}</p>
                </Show>
                <div class="chat-empty-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="danger"
                    onClick={retryTaskLoad}
                    disabled={boardStore.taskSwitching}
                  >
                    {boardStore.taskSwitching ? t("common.retrying") : t("common.retry")}
                  </Button>
                </div>
                <Show when={showDiagnostics}>
                  <Disclosure.Root class="oc-feedback__details chat-empty-error-diagnostics">
                    <Disclosure.Trigger indicatorPosition="end">{t("common.details")}</Disclosure.Trigger>
                    <Disclosure.Content class="oc-feedback__diagnostic chat-empty-error-diagnostic">
                      {failure.details}
                    </Disclosure.Content>
                  </Disclosure.Root>
                </Show>
              </div>
            </div>
          )
        }}
      </Show>
      <Show when={!hasItems() && taskContextID() && !selectedTaskLoadError()}>
        <div class="chat-empty chat-empty--task" data-status={selectedTaskPresentationStatus()}>
          <div class="chat-empty-marker" aria-hidden="true">
            <Icon name="file-document" class="chat-empty-icon" size="display" />
          </div>
          <div class="chat-empty-copy">
            <span class="chat-empty-kicker">{emptyText()}</span>
            <strong class="chat-empty-title">{selectedTaskTitle()}</strong>
            <div class="chat-empty-meta">
              <span class="chat-empty-status">
                <StatusIndicator
                  status={selectedTaskPresentationStatus()}
                  label={taskActivityStatusOrIdleLabel(selectedTaskStatus())}
                  aria-hidden="true"
                />
                <span>{taskActivityStatusOrIdleLabel(selectedTaskStatus())}</span>
              </span>
              <Show when={selectedTaskDirectoryText()}>
                <span class="chat-empty-path">{selectedTaskDirectoryText()}</span>
              </Show>
            </div>
          </div>
        </div>
      </Show>
      <Show when={homeContentActive() ? homePromptMount() : null} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <div class="chat-home-prompt">
              <h1 class="chat-home-prompt__title">
                {homeProjectDirectory()
                  ? t("chat.home_prompt", { project: homeProjectLabel() })
                  : t("chat.home_prompt_global")}
              </h1>
              <p class="chat-home-prompt__subtitle">
                {t("chat.home_subtitle")}
              </p>
              <Show when={props.filesAvailable()}>
                <div class="chat-home-actions">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    class="chat-home-action"
                    onClick={props.onFiles}
                  >
                    <Icon name="folder" size="compact" />
                    {t("explorer.browse_project_files")}
                  </Button>
                </div>
              </Show>
            </div>
          </Portal>
        )}
      </Show>
      <Show when={homeContentActive() ? homeAfterMount() : null} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <div class="chat-home-after" aria-label={t("chat.home_suggestions_label")}>
              <Show when={homeSuggestionFailure()}>
                {(failure) => (
                  <Feedback tone="error" details={formatErrorDetails(failure().error)}>
                    {t("chat.home_suggestion.confirm_failed")}
                  </Feedback>
                )}
              </Show>
              <Show when={props.launcherIntent.conversationTarget === "mission"}>
                <div class="chat-home-notice">
                  <Icon name="info-circle" size="large" />
                  <div class="chat-home-notice-copy">
                    <strong>{t("mission.launcher.home_notice_title")}</strong>
                    <span>
                      {homeProjectDirectory()
                        ? t("mission.launcher.home_notice_body", { project: homeProjectLabel() })
                        : t("mission.launcher.home_notice_body_global")}
                    </span>
                  </div>
                </div>
              </Show>
              <div
                ref={suggestionsBarEl}
                class="chat-home-suggestions"
                data-suggestion-source={welcomeSuggestionsPayload()?.source ?? "starter"}
                onPointerEnter={() => setSuggestionsPointerInside(true)}
                onPointerLeave={() => {
                  setSuggestionsPointerInside(false)
                  flushDeferredSuggestions()
                }}
                onFocusOut={(event) => {
                  const nextTarget = event.relatedTarget
                  if (suggestionsBarEl && nextTarget instanceof Node && suggestionsBarEl.contains(nextTarget)) return
                  flushDeferredSuggestions()
                }}
              >
                <For each={homeSuggestions().slice(0, 4)}>
                  {(item) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="chat-home-suggestion"
                      data-suggestion-example={item.id}
                      data-suggestion-category={item.category}
                      onClick={() => void fillHomeSuggestionPrompt(item)}
                    >
                      <span class="chat-home-suggestion-icon">
                        <Icon name={item.icon} size="medium" />
                      </span>
                      <Show when={item.category === "continue"}>
                        <span class="chat-home-suggestion-badge">{t("chat.home_suggestion.badge_continue")}</span>
                      </Show>
                      <span>{item.label}</span>
                    </Button>
                  )}
                </For>
                <Show when={homeSuggestions().length > 4}>
                  <DropdownMenu.Root placement="bottom-end" fitViewport>
                    <DropdownMenu.Trigger
                      as={Button}
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="chat-home-suggestion"
                    >
                      <span class="chat-home-suggestion-icon">
                        <Icon name="more-horizontal" size="medium" />
                      </span>
                      <span>{t("common.more")}</span>
                      <Icon name="chevron-down" size="compact" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content>
                        <For each={homeSuggestions().slice(4)}>
                          {(item) => (
                            <DropdownMenu.Item
                              as="button"
                              type="button"
                              onSelect={() => void fillHomeSuggestionPrompt(item)}
                            >
                              <Icon name={item.icon} size="standard" />
                              <Show when={item.category === "continue"}>
                                <span class="chat-home-suggestion-badge">{t("chat.home_suggestion.badge_continue")}</span>
                              </Show>
                              {item.label}
                            </DropdownMenu.Item>
                          )}
                        </For>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </Show>
                <Show when={welcomeSuggestionsPayload()?.hasPersonalizationSignal}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tone="neutral"
                    class="chat-home-suggestion-refresh"
                    data-ui="home-suggestions-refresh"
                    aria-label={t(
                      refreshingSuggestions() ? "chat.home_suggestion.refreshing" : "chat.home_suggestion.refresh",
                    )}
                    disabled={refreshingSuggestions()}
                    onClick={() => void handleManualRefreshSuggestions()}
                  >
                    <Icon name={refreshingSuggestions() ? "loading" : "refresh"} size="standard" />
                  </Button>
                </Show>
              </div>
            </div>
          </Portal>
        )}
      </Show>
      <VirtualizedConversationCards
        container={el}
        pinnedCardID={historyAnchorPinID}
        activeSubagentSessionID={props.activeSubagentSessionID}
        onMeasuredContentChanged={measuredContentChanged}
        onCardScrollRequest={beginCardNavigation}
        onOpenSubagentConversation={props.onOpenSubagentConversation}
      />
      <ConversationArtifactSummary onContentChanged={() => scrollController?.contentChanged()} />
      <Show when={scrollButtonMount()} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <Show when={hasItems() && !tracking()}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="conversation-scroll-bottom"
                data-ui="conversation-scroll-bottom"
                title={scrollBottomLabel()}
                aria-label={scrollBottomLabel()}
                onClick={scrollToBottom}
              >
                <Icon name="chevron-down" size="medium" />
              </Button>
            </Show>
          </Portal>
        )}
      </Show>
    </>
  )
}
