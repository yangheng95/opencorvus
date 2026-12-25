import { createTargetPulse } from "../ui/target-pulse"
import { ErrorBoundary, For, Show, createMemo, onMount, onCleanup, createSignal, createEffect, on } from "solid-js"
import { Portal } from "solid-js/web"
import { Virtualizer, type CustomContainerComponentProps, type VirtualizerHandle } from "virtua/solid"
import { cardTreeStore } from "../../store/card-tree"
import { boardStore } from "../../store/board"
import { t } from "../../utils/i18n"
import { topLevelCardIDForCard } from "../../utils/card-tree"
import { taskActivityStatusOrIdleLabel } from "../../utils/status-labels"
import { StoreCardNode } from "../StoreCardNode"
import {
  conversationAgentRecordsForSource,
  conversationAgentSourceKey,
  conversationAgentStore,
} from "../../store/conversation-agents"
import {
  listenConversationCardScroll,
  requestConversationCardScroll,
  type ConversationCardScrollRequest,
} from "../../services/conversation-scroll"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { Icon } from "../ui/Icon"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { StatusIndicator } from "../ui/StatusIndicator"
import {
  buildSubagentConversationItems,
  subagentGridItemForSession,
  subagentProgressCardID,
  subagentSessionIDFromProgressCardID,
  subagentSessionRows,
  type SubagentConversationItem,
  type SubagentSessionRow,
} from "../../utils/subagent-presentation"
import { SubagentProgressGrid } from "../SubagentProgressGrid"
import { ConversationCard } from "../ConversationCard"
import { ConversationArtifactSummary } from "../ConversationArtifactSummary"
import { conversationNavigationTarget } from "../../utils/conversation-source-navigation"
import {
  type ConversationProps,
  type ConversationController,
  ESTIMATED_CARD_HEIGHT,
  VIRTUAL_BUFFER_PIXELS,
  CARD_SCROLL_TARGET_MAX_FRAMES,
  clipText,
  waitForAnimationFrame,
  equalConversationItems,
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

export function ConversationView(props: ConversationProps & { controller: ConversationController }) {
  const {
    el, hasItems, tracking, measuredContentChanged, artifactContentChanged, historyAnchorPinID,
    beginCardNavigation, scrollButtonMount, scrollToBottom, emptyMissionItem, taskContextID, selectedTaskTitle,
    selectedTaskStatus, selectedTaskPresentationStatus, selectedTaskDirectoryText, selectedTaskLoadError,
    retryTaskLoad, homeContentActive, homeProjectDirectory, homeProjectLabel, homePromptMount, homeAfterMount,
    setSuggestionsBar, setSuggestionsPointerInside, flushDeferredSuggestions, suggestionLoadFailure,
    homeSuggestionFailure, welcomeSuggestionsPayload, homeSuggestions, refreshingSuggestions,
    handleManualRefreshSuggestions, fillHomeSuggestionPrompt,
  } = props.controller
  const emptyText = () => t("chat.empty")
  const scrollBottomLabel = () => t("chat.scroll_bottom")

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
                    aria-disabled={boardStore.taskSwitching || undefined}
                    aria-busy={boardStore.taskSwitching || undefined}
                    onClick={() => {
                      if (!boardStore.taskSwitching) retryTaskLoad()
                    }}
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
            </div>
          </Portal>
        )}
      </Show>
      <Show when={homeContentActive() ? homeAfterMount() : null} keyed>
        {(mount) => (
          <Portal mount={mount}>
            <div class="chat-home-after" aria-label={t("chat.home_suggestions_label")}>
              <Show when={suggestionLoadFailure()}>
                {failure => <Feedback tone="warning" details={formatErrorDetails(failure().error)}>
                  {t("chat.home_suggestion.load_failed")}
                </Feedback>}
              </Show>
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
                ref={setSuggestionsBar}
                class="chat-home-suggestions"
                data-suggestion-source={welcomeSuggestionsPayload()?.source ?? "starter"}
                onPointerEnter={() => setSuggestionsPointerInside(true)}
                onPointerLeave={() => {
                  setSuggestionsPointerInside(false)
                  flushDeferredSuggestions()
                }}
                onFocusOut={(event) => {
                  const nextTarget = event.relatedTarget
                  if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return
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
                      type="button"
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
                    title={t(
                      refreshingSuggestions() ? "chat.home_suggestion.refreshing" : "chat.home_suggestion.refresh",
                    )}
                    aria-label={t(
                      refreshingSuggestions() ? "chat.home_suggestion.refreshing" : "chat.home_suggestion.refresh",
                    )}
                    aria-disabled={refreshingSuggestions() || undefined}
                    aria-busy={refreshingSuggestions() || undefined}
                    onClick={() => {
                      if (!refreshingSuggestions()) void handleManualRefreshSuggestions()
                    }}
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
      <ConversationArtifactSummary onContentChanged={artifactContentChanged} />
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
