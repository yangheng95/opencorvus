import { createTargetPulse } from "../ui/target-pulse"
import {
  ErrorBoundary, For, Show, createMemo, onMount, onCleanup, createSignal, createEffect, on,
} from "solid-js"
import { Virtualizer, type CustomContainerComponentProps, type VirtualizerHandle } from "virtua/solid"
import { cardTreeStore } from "../../store/card-tree"
import { boardStore, isConversationSettled } from "../../store/board"
import { t } from "../../utils/i18n"
import { topLevelCardIDForCard } from "../../utils/card-tree"
import { StoreCardNode } from "../StoreCardNode"
import {
  conversationAgentRecordsForSource, conversationAgentSourceKey, conversationAgentStore,
} from "../../store/conversation-agents"
import {
  listenConversationCardScroll, requestConversationCardScroll, type ConversationCardScrollRequest,
} from "../../services/conversation-scroll"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { Feedback } from "../ui/Feedback"
import { formatErrorDetails } from "../../utils/error-details"
import {
  buildSubagentConversationItems, subagentGridItemForSession, subagentProgressCardID,
  subagentSessionIDFromProgressCardID, subagentSessionRows, type SubagentConversationItem,
  type SubagentSessionRow,
} from "../../utils/subagent-presentation"
import { SubagentProgressGrid } from "../SubagentProgressGrid"
import { ConversationCard } from "../ConversationCard"
import { conversationNavigationTarget } from "../../utils/conversation-source-navigation"
import {
  type ConversationController, ESTIMATED_CARD_HEIGHT, VIRTUAL_BUFFER_PIXELS, CARD_SCROLL_TARGET_MAX_FRAMES,
  clipText, waitForAnimationFrame, equalConversationItems,
} from "./model"

function ConversationCardRenderFailure(props: { id: string; error: unknown }) {
  const title = () => t("chat.render_error_title")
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
        <Feedback tone="error" details={formatErrorDetails(props.error)}>{t("chat.render_error_body")}</Feedback>
      </div>
    </article>
  )
}

function VirtualizedConversationItem(props: {
  item: () => SubagentConversationItem
  isLast: () => boolean
  showTurnControl: () => boolean
  showTurnActions: () => boolean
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
              {(node) => (
                <ConversationCard
                  node={node()}
                  depth={0}
                  collapsible={false}
                  showTurnControl={props.showTurnControl()}
                  showTurnActions={props.showTurnActions()}
                />
              )}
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

export function VirtualizedConversationCards(props: {
  container: HTMLElement
  pinnedCardID: () => string | null
  activeSubagentSessionID?: () => string
  onMeasuredContentChanged: () => void
  onCardScrollRequest: ConversationController["beginCardNavigation"]
  onOpenSubagentConversation: (sessionID: string) => void
}) {
  const pulse = createTargetPulse()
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
  const lastCardItemID = createMemo(() => {
    const list = items()
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (list[index]!.kind === "card") return list[index]!.id
    }
    return undefined
  })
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
    pulse(target)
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
          pulse(highlighted)
        } else highlightCard(target.cardID)
        if (element instanceof HTMLElement) {
          request.onLanded?.(element)
        }
        const active = document.activeElement
        if (!active || active === document.body || active === document.documentElement) {
          if (element instanceof HTMLElement) {
            if (!element.hasAttribute("tabindex") && element.tabIndex < 0) element.setAttribute("tabindex", "-1")
            element.focus({ preventScroll: true })
          }
        }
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
                  showTurnControl={() => isConversationSettled() && id === lastCardItemID()}
                  showTurnActions={() => isConversationSettled() && id !== lastCardItemID()}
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
