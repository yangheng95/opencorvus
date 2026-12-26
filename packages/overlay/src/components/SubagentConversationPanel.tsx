import { createTargetPulse } from "./ui/target-pulse"
import { ConversationPages } from "./ConversationPages"
import { createRowPages } from "./DeliveryRows"
import type { ConversationCursor } from "../services/conversation-history-path"
import {
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
} from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { boardStore, selectedTaskDirectory } from "../store/board"
import { suppressMessageNativeTooltips } from "../utils/message-native-tooltip"
import { useNowTick } from "../services/clock"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import {
  createSubagentConversationLiveProjection,
  createSubagentTranscriptRefreshController,
  listenSubagentConversationUpdates,
  loadSubagentConversation,
  mergeSubagentConversation,
  observeSubagentConversationLiveEvent,
  projectSubagentConversationLive,
  reconcileSubagentConversationLive,
  projectSubagentConversationCard,
  subagentConversationTargetKey,
  subagentConversationTranscriptRevision,
  type SubagentConversationTranscript,
  type SubagentConversationTarget,
} from "../services/subagent-conversation"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails } from "../services/diagnostics"
import { setupAutoScroll, type AutoScrollController } from "../utils/dom-utils"
import { listenConversationCardScroll, type ConversationCardScrollRequest } from "../services/conversation-scroll"
import { captureConversationReadingAnchor, resolveConversationReadingTop } from "../utils/conversation-reading-anchor"
import type { ConversationReadingPosition } from "../store/conversation-ui"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { conversationNavigationTarget } from "../utils/conversation-source-navigation"
import { formatNumber, t } from "../utils/i18n"
import { formatDuration } from "../utils/time"
import { summarizeTodos } from "../utils/todos"
import {
  subagentDisplayRole,
  subagentElapsedDurationMs,
  subagentProgressEvents,
  subagentRowPresentation,
  subagentSessionRows,
  subagentTaskHeadline,
  summarizeSubagentStatuses,
  type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { isAgentActivityTerminalStatus, type AgentActivityRecord } from "../utils/agent-activity"
import { ConversationCard } from "./ConversationCard"
import { TodoProgress } from "./TodoProgress"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { StatusIndicator } from "./ui/StatusIndicator"
import { SelectControl } from "./ui/SelectControl"
import { Feedback } from "./ui/Feedback"
import { SubagentSessionIdentity } from "./SubagentSessionIdentity"
import { TeamCollaborationSection } from "./TeamCollaborationSection"

function selectedConversationDirectory(): string {
  const source = boardStore.selectedSource
  if (!source) return ""
  if (source.kind === "task") {
    const task = boardStore.board?.task
    if (task?.id !== source.id) return ""
    return String(task.directory || "").trim()
  }
  const board = boardStore.board
  if (board?.kind !== "session" || board.sessionID !== source.id) return ""
  return String(board.directory || "").trim()
}

const MAX_REMEMBERED_READING_POSITIONS = 32

function SubagentConversationScroll(props: {
  conversation: Accessor<SubagentConversationTranscript>
  active: Accessor<boolean>
  readingPosition: Accessor<ConversationReadingPosition | undefined>
  saveReadingPosition: (position: ConversationReadingPosition) => void
  activity: Accessor<AgentActivityRecord | undefined>
  registerNavigation: (navigate: ((request: ConversationCardScrollRequest) => Promise<boolean>) | undefined) => void
}) {
  const pulse = createTargetPulse()
  let scrollElement: HTMLDivElement | undefined
  let scrollController: AutoScrollController | undefined
  let restoringPosition = false
  const [tracking, setTracking] = createSignal(props.readingPosition()?.following ?? true)
  const card = createMemo(() => {
    const activity = props.activity()
    const conversation = props.conversation()
    if (!activity || activity.sessionID !== conversation.sessionID) return null
    const projected = projectSubagentConversationCard(conversation, activity.status)
    if (!projected) return null
    const displayRole = subagentDisplayRole({
      stage: projected.stage,
      agentID: projected.agentID || activity.agentID,
    })
    return {
      ...projected,
      stage: displayRole,
      role: displayRole,
      time: activity.startedAt,
      timeCompleted: isAgentActivityTerminalStatus(activity.status) ? activity.completedAt : undefined,
    }
  })
  const saveReadingPosition = () => {
    if (!scrollController?.canCaptureReading()) return
    // Hiding the pane can clamp its geometry before Solid retires this owner.
    // The last visible observation remains the reader's intended position.
    if (scrollController?.hasViewportResize() && !scrollController.hasScrollInput()) return
    if (props.active() && !restoringPosition && scrollController && scrollElement && scrollElement.clientHeight > 0)
      props.saveReadingPosition({
        ...scrollController.readingPosition(),
        anchor: captureConversationReadingAnchor(scrollElement, props.readingPosition()?.anchor),
      })
  }
  const changeTracking = (value: boolean) => {
    setTracking(value)
    saveReadingPosition()
  }

  const [navigationRevision, setNavigationRevision] = createSignal(0)
  let requestedNavigation: {
    request: ConversationCardScrollRequest; resolve: (found: boolean) => void; element: () => HTMLElement | null
  } | undefined

  props.registerNavigation((request) => {
    if (!props.active() || !scrollElement || !request.messageID || props.conversation().sessionID !== request.sessionID) return Promise.resolve(false)
    const target = conversationNavigationTarget(scrollElement, request)
    if (!target) return Promise.resolve(false)
    requestedNavigation?.resolve(false)
    return new Promise<boolean>((resolve) => {
      requestedNavigation = { request, resolve, element: target }
      setNavigationRevision(value => value + 1)
    })
  })
  onCleanup(() => props.registerNavigation(undefined))

  createEffect(
    on(() => [props.active(), navigationRevision()] as const, ([active]) => {
      if (!active) return
      if (!scrollElement) throw new Error("Sub-agent conversation scroll container is missing")
      const layoutRoot = scrollElement.closest<HTMLElement>(".right-dock")
      if (!layoutRoot) throw new Error("Sub-agent conversation requires its right dock layout owner")
      const navigation = requestedNavigation
      requestedNavigation = undefined
      const messageElement = () => navigation?.element()
      const messageTop = () => {
        const element = messageElement()
        return element && scrollElement && element.getBoundingClientRect().height > 0
          ? Math.max(0, scrollElement.scrollTop + element.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top - 16)
          : null
      }
      const position = navigation ? { top: messageTop() ?? 0, following: false } : props.readingPosition()
      restoringPosition = Boolean(position && !position.following)
      setTracking(position?.following ?? true)
      const restorePosition = (position: ConversationReadingPosition) => {
        restoringPosition = true
        return {
          kind: "position" as const,
          top: position.top,
          layoutRoot,
          resolveTop: navigation ? messageTop : position.anchor ? () => resolveConversationReadingTop(scrollElement!, position.anchor!) : undefined,
          onRestoreSettled: (restored: boolean) => {
            restoringPosition = false
            saveReadingPosition()
            if (navigation) {
              const element = messageElement()
              if (restored && element && navigation.request.highlight) {
                pulse(element)
              }
              navigation.resolve(restored && !!element && props.active())
            }
          },
        }
      }
      scrollController = setupAutoScroll(scrollElement, {
        initialPosition: position && !position.following ? restorePosition(position) : { kind: "bottom" },
        onViewportResize: () => {
          const position = props.readingPosition()
          return position && !position.following ? restorePosition(position) : undefined
        },
        isTracking: tracking,
        onUserScrollUp: () => changeTracking(false),
        onFollowRequested: () => changeTracking(true),
        onPositionRestored: saveReadingPosition,
      })
      onCleanup(() => {
        scrollController?.cleanup()
        scrollController = undefined
      })
    }),
  )

  createEffect(
    on(
      props.conversation,
      () => {
        scrollController?.contentChanged()
      },
      { defer: true },
    ),
  )

  onMount(() => {
    if (!scrollElement) return
    const stopNativeTooltips = suppressMessageNativeTooltips(scrollElement)
    onCleanup(stopNativeTooltips)
  })
  onCleanup(saveReadingPosition)

  return (
    <div
      ref={scrollElement}
      class="subagent-conversation-panel__scroll"
      data-ui="subagent-conversation-scroll"
      onScroll={saveReadingPosition}
    >
      <Show
        when={card()}
        fallback={
          <div class="right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="config-agent-models" size="medium" />
            </span>
            <strong>{t("right_dock.tool.subagent")}</strong>
            <p>{t("subagent.conversation.empty")}</p>
          </div>
        }
      >
        {(node) => <ConversationCard node={node()} depth={0} collapsible={false} />}
      </Show>
    </div>
  )
}

export function SubagentConversationPanel(props: {
  active: Accessor<boolean>
  sessionID: Accessor<string>
  onSessionSelect: (sessionID: string) => void
}) {
  const readingPositions = new Map<string, ConversationReadingPosition>()
  const saveReadingPosition = (targetKey: string, position: ConversationReadingPosition) => {
    readingPositions.delete(targetKey)
    readingPositions.set(targetKey, position)
    if (readingPositions.size > MAX_REMEMBERED_READING_POSITIONS)
      readingPositions.delete(readingPositions.keys().next().value!)
  }
  const sessionRows = createMemo(() =>
    subagentSessionRows(conversationAgentRecordsForSource(boardStore.selectedSource)),
  )
  const agentOptions = createMemo<SubagentSessionRow[]>(
    sessionRows,
    undefined,
    {
      equals: (previous, next) =>
        previous.length === next.length &&
        previous.every(
          (option, index) =>
            option.sessionID === next[index]?.sessionID &&
            option.label === next[index]?.label &&
            option.capabilityLabel === next[index]?.capabilityLabel &&
            option.activity.status === next[index]?.activity.status,
        ),
    },
  )
  const selectedOption = createMemo(
    () => agentOptions().find((option) => option.sessionID === props.sessionID().trim()) ?? null,
  )
  const selectedRecord = createMemo(() => {
    const sessionID = props.sessionID().trim()
    if (!sessionID) return undefined
    return sessionRows().find((row) => row.sessionID === sessionID)?.activity
  })
  const [showAgentList, setShowAgentList] = createSignal(false)
  const showingList = createMemo(() => showAgentList() || !selectedRecord())
  const readingActive = () => props.active() && !showingList()
  createEffect(on(props.sessionID, () => setShowAgentList(false), { defer: true }))
  const selectAgent = (sessionID: string) => {
    props.onSessionSelect(sessionID)
    setShowAgentList(false)
  }
  let panelElement: HTMLElement | undefined
  let backButton: HTMLButtonElement | undefined
  let navigationFocusOrigin: HTMLButtonElement | undefined
  const navigationFocus = createAnimationFrameScheduler(() => {
    const origin = navigationFocusOrigin
    navigationFocusOrigin = undefined
    if (!props.active() || !panelElement?.isConnected || !panelElement.getClientRects().length) return
    if (document.activeElement !== origin && document.activeElement !== document.body) return
    const target = showingList()
      ? panelElement.querySelector<HTMLButtonElement>(".subagent-conversation-panel__agent-row[data-active='true']")
      : backButton
    if (target && !target.disabled && !target.closest("[hidden], [inert]") && target.getClientRects().length)
      target.focus({ preventScroll: true })
  })
  const focusAfterNavigation = (origin: HTMLButtonElement) => {
    navigationFocusOrigin = origin
    navigationFocus.schedule()
  }
  const memberKey = createMemo(() => {
    const source = boardStore.selectedSource
    const sessionID = props.sessionID().trim()
    const directory = selectedConversationDirectory()
    if (!source || !sessionID || !directory) return null
    const record = selectedRecord()
    if (!record) return null
    return subagentConversationTargetKey({
      authority: captureApiAuthority(),
      source: { ...source },
      sessionID,
      directory,
    })
  })
  const [pageState, setPageState] = createSignal<{ owner: string | null; path: ConversationCursor[] }>()
  const pages = () => {
    const state = pageState()
    return state && state.owner === memberKey() ? state.path : []
  }
  const changePage = (path: ConversationCursor[]) => setPageState({ owner: memberKey(), path })
  const targetKey = createMemo(() => {
    const member = memberKey()
    if (!member || !pages().length) return member
    return subagentConversationTargetKey({ ...JSON.parse(member), cursor: pages().at(-1) })
  })
  const requestKey = createMemo(() => (readingActive() ? targetKey() : null))
  let transcriptAbort: AbortController | undefined
  createEffect(() => {
    if (requestKey()) return
    transcriptAbort?.abort()
  })
  const [liveProjection, setLiveProjection] = createSignal(createSubagentConversationLiveProjection(props.sessionID()))
  let pendingLiveProjection: ReturnType<typeof createSubagentConversationLiveProjection> | undefined
  const flushLiveProjection = createAnimationFrameScheduler(() => {
    if (!pendingLiveProjection) return
    setLiveProjection(pendingLiveProjection)
    pendingLiveProjection = undefined
  })
  type ConversationRead = {
    transcript: SubagentConversationTranscript
    received: SubagentConversationTranscript
    observedLive: ReturnType<typeof createSubagentConversationLiveProjection>
  }
  // Share the resource's own storage with presentation. Its accessor throws on
  // failed refreshes, while the last accepted value is still valid for this target.
  const conversationStorage = createSignal<ConversationRead>()
  const [conversation, { refetch }] = createResource<ConversationRead, string>(
    requestKey,
    async (serialized, context) => {
      transcriptAbort?.abort()
      const controller = new AbortController()
      transcriptAbort = controller
      const target = JSON.parse(serialized) as SubagentConversationTarget
      const observedLive = untrack(() => pendingLiveProjection ?? liveProjection())
      try {
        const previous = context.value?.transcript.targetKey === serialized ? context.value.transcript : undefined
        const delta = await loadSubagentConversation({
          ...target,
          afterSequence: target.source.kind === "task" ? previous?.lastLiveSequence : undefined,
          afterLiveEpoch: target.source.kind === "task" ? previous?.liveEpoch : undefined,
          signal: controller.signal,
        })
        // Solid owns settlement of the original resource request. Retain its
        // actual value, but only the current source may merge prior cursors.
        if (!isApiAuthorityCurrent(target.authority) || transcriptAbort !== controller || requestKey() !== serialized)
          return { transcript: delta, received: delta, observedLive }
        return {
          transcript: previous ? mergeSubagentConversation(previous, delta) : delta,
          received: delta,
          observedLive,
        }
      } finally {
        if (transcriptAbort === controller) transcriptAbort = undefined
      }
    },
    { storage: () => conversationStorage },
  )
  createEffect(
    on(targetKey, (target) => {
      flushLiveProjection.cancel()
      pendingLiveProjection = undefined
      const sessionID = target ? (JSON.parse(target) as { sessionID: string }).sessionID : ""
      setLiveProjection(createSubagentConversationLiveProjection(sessionID))
    }),
  )
  const transcriptRefresh = createSubagentTranscriptRefreshController(() => refetch())
  const stopConversationUpdates = listenSubagentConversationUpdates((update) => {
    const target = requestKey()
    if (!target || pages().length) return
    if (update.kind === "snapshot") {
      const source = boardStore.selectedSource
      if (source?.kind === update.source.kind && source.id === update.source.id)
        transcriptRefresh.invalidate(target, !conversation.loading)
      return
    }
    pendingLiveProjection = observeSubagentConversationLiveEvent(pendingLiveProjection ?? liveProjection(), update.event)
    flushLiveProjection.schedule()
  })
  const displayedConversation = createMemo(() => {
    const target = targetKey()
    const read = conversationStorage[0]()
    if (!target || !read || read.transcript.targetKey !== target) return undefined
    if (pages().length) return read.transcript
    const flushedLive = liveProjection()
    return projectSubagentConversationLive(
      read.transcript,
      reconcileSubagentConversationLive(read.received, read.observedLive, pendingLiveProjection ?? flushedLive),
    )
  })
  let navigateMessage: ((request: ConversationCardScrollRequest) => Promise<boolean>) | undefined
  const [navigation, setNavigation] = createSignal<{
    request: ConversationCardScrollRequest; target: string; resolve: (found: boolean) => void
    landing?: Promise<boolean>
  }>()
  const finishNavigation = (found: boolean) => {
    const pending = navigation()
    setNavigation(undefined)
    pending?.resolve(found)
  }
  const navigationOnFrame = createAnimationFrameScheduler(() => {
    const pending = navigation()
    if (!pending || pending.landing) return
    if (!requestKey() || memberKey() !== pending.target || !navigateMessage) { finishNavigation(false); return }
    pending.landing = navigateMessage(pending.request)
    void pending.landing.then(found => {
      if (navigation() === pending) finishNavigation(found && memberKey() === pending.target)
    }, () => {
      if (navigation() === pending) finishNavigation(false)
    })
  })
  const stopMessageNavigation = listenConversationCardScroll((request) => {
    const target = memberKey()
    if (!requestKey() || !target || !request.messageID || request.sessionID !== props.sessionID()) return false
    finishNavigation(false)
    if (pages().length) changePage([])
    return new Promise<boolean>((resolve) => setNavigation({ request, target, resolve }))
  }, "subagent")
  createEffect(() => {
    const pending = navigation()
    if (!pending) return
    if (!requestKey() || memberKey() !== pending.target) { finishNavigation(false); return }
    if (conversation.loading) return
    const transcript = displayedConversation()
    if (conversation.error || !transcript?.messages.some(message => message.messageID === pending.request.messageID)) {
      if (!conversation.error && transcript?.older) {
        changePage([...pages(), transcript.older])
        return
      }
      finishNavigation(false)
      return
    }
    navigationOnFrame.schedule()
  })
  onCleanup(() => {
    stopMessageNavigation()
    navigationOnFrame.cancel()
    finishNavigation(false)
  })
  createEffect(() => {
    const read = conversationStorage[0]()
    if (!read || read.transcript.targetKey !== targetKey()) return
    const current = untrack(() => pendingLiveProjection ?? liveProjection())
    const next = reconcileSubagentConversationLive(read.received, read.observedLive, current)
    if (next === current) return
    // The display already uses this same completed read and reconciliation;
    // clearing the queue cannot briefly expose the previous HTTP base.
    flushLiveProjection.cancel()
    pendingLiveProjection = undefined
    setLiveProjection(next)
  })
  createEffect(() => {
    const target = pages().length ? "" : requestKey() ?? ""
    const record = selectedRecord()
    transcriptRefresh.observe(
      target,
      record ? subagentConversationTranscriptRevision(record) : "",
      !conversation.loading,
    )
  })
  onCleanup(() => {
    navigationFocus.cancel()
    readingPositions.clear()
    stopConversationUpdates()
    flushLiveProjection.cancel()
    transcriptRefresh.dispose()
    transcriptAbort?.abort()
  })

  const now = useNowTick()
  const [objectiveExpanded, setObjectiveExpanded] = createSignal(false)
  createEffect(on(props.sessionID, () => setObjectiveExpanded(false), { defer: true }))
  const statusCounts = createMemo(() => summarizeSubagentStatuses(sessionRows()))
  const selectedObjective = createMemo(() => {
    const record = selectedRecord()
    return record ? subagentTaskHeadline(record, 420) : ""
  })
  const selectedDuration = createMemo(() => {
    const record = selectedRecord()
    if (!record) return ""
    const ms = subagentElapsedDurationMs(record, now())
    return ms === null ? "" : formatDuration(ms)
  })
  const selectedTodos = createMemo(() => summarizeTodos(selectedRecord()?.todos ?? []))
  const members = createRowPages(sessionRows, () =>
    showingList() ? sessionRows().findIndex(row => row.sessionID === props.sessionID()) : -1,
  )
  const hasMultipleAgents = () => sessionRows().length > 1

  return (
    <section ref={panelElement} class="subagent-conversation-panel" data-session-id={props.sessionID()}>
      <div class="subagent-conversation-panel__agent-selector" hidden={showingList()}>
        <Show
          when={hasMultipleAgents()}
          fallback={
            <Show when={selectedOption()}>
              {(record) => (
                <div class="subagent-conversation-panel__single-header">
                  <StatusIndicator
                    status={record().activity.status}
                    label={t(`agent_rail.status.${record().activity.status}`)}
                    appearance="dot"
                    aria-hidden="true"
                  />
                  <span class="subagent-conversation-panel__single-name">
                    <SubagentSessionIdentity identity={record()} />
                  </span>
                </div>
              )}
            </Show>
          }
        >
          <Button
            ref={backButton}
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="subagent-conversation-panel__back-btn"
            aria-label={t("subagent.conversation.all_agents", { count: sessionRows().length })}
            title={t("subagent.conversation.all_agents", { count: sessionRows().length })}
            onClick={(event) => {
              const origin = event.currentTarget
              setShowAgentList(true)
              focusAfterNavigation(origin)
            }}
          >
            <Icon name="nav-back" size="compact" />
            <span class="subagent-conversation-panel__back-count">{formatNumber(sessionRows().length)}</span>
          </Button>
          <SelectControl
            options={agentOptions()}
            value={selectedOption()}
            optionValue="sessionID"
            optionTextValue="label"
            ariaLabel={t("right_dock.tool.subagent")}
            triggerTitle={selectedOption()?.sessionID}
            class="subagent-conversation-panel__select"
            optionData={(option) => ({
              "data-ui": "subagent-switcher-option",
              "data-status": option.activity.status,
            })}
            onChange={(record) => {
              if (record) selectAgent(record.sessionID)
            }}
            renderValue={(record) => {
              if (!record) return ""
              const status = record.activity.status
              return (
                <span class="subagent-conversation-panel__select-value">
                  <StatusIndicator
                    status={status}
                    label={t(`agent_rail.status.${status}`)}
                    appearance="dot"
                    aria-hidden="true"
                  />
                  <span class="subagent-conversation-panel__select-name">
                    <SubagentSessionIdentity identity={record} />
                  </span>
                </span>
              )
            }}
            renderOptionLabel={(record) => {
              const status = record.activity.status
              const statusLabel = t(`agent_rail.status.${status}`)
              return (
                <span class="subagent-conversation-panel__select-option">
                  <StatusIndicator
                    status={status}
                    label={statusLabel}
                    appearance="dot"
                    aria-hidden="true"
                  />
                  <span class="subagent-conversation-panel__select-name">
                    <SubagentSessionIdentity identity={record} />
                  </span>
                  <span
                    class="subagent-conversation-panel__agent-status subagent-conversation-panel__agent-status--compact"
                    data-status={status}
                  >
                    <span>{statusLabel}</span>
                  </span>
                </span>
              )
            }}
          />
        </Show>
        <Show when={selectedRecord()}>
          {(record) => (
            <span class="subagent-conversation-panel__selector-meta">
              <Show when={selectedDuration()}>
                {(duration) => <span class="subagent-conversation-panel__duration">{duration()}</span>}
              </Show>
              <span
                class="subagent-conversation-panel__agent-status subagent-conversation-panel__agent-status--compact"
                data-status={record().status}
              >
                {t(`agent_rail.status.${record().status}`)}
              </span>
            </span>
          )}
        </Show>
      </div>
      <Show
        when={
          !showingList() &&
          (selectedObjective() ||
            selectedTodos().total > 0 ||
            selectedRecord()?.memberResponsibility ||
            (selectedRecord()?.memberOwnedPaths?.length ?? 0) > 0)
        }
      >
        <div class="subagent-conversation-panel__brief">
          <Show when={selectedRecord()?.memberResponsibility}>
            {(responsibility) => (
              <div class="subagent-conversation-panel__charter">
                <span class="subagent-conversation-panel__charter-label">{t("team.member.responsibility")}</span>
                <span class="subagent-conversation-panel__charter-text">{responsibility()}</span>
              </div>
            )}
          </Show>
          <Show when={(selectedRecord()?.memberOwnedPaths?.length ?? 0) > 0}>
            <div class="team-collab-board-item__paths">
              {(selectedRecord()?.memberOwnedPaths ?? []).map((ownedPath) => (
                <span class="team-collab-path-chip">{ownedPath}</span>
              ))}
            </div>
          </Show>
          <Show when={selectedObjective()}>
            {(objective) => (
              <button
                type="button"
                class="subagent-conversation-panel__objective"
                data-expanded={objectiveExpanded() ? "true" : "false"}
                aria-expanded={objectiveExpanded()}
                aria-label={
                  objectiveExpanded()
                    ? t("subagent.conversation.objective_collapse")
                    : t("subagent.conversation.objective_expand")
                }
                title={objective()}
                onClick={() => setObjectiveExpanded((value) => !value)}
              >
                <span class="subagent-conversation-panel__objective-text">{objective()}</span>
              </button>
            )}
          </Show>
          <Show when={selectedTodos().total > 0 && selectedRecord()}>
            {(record) => (
              <TodoProgress
                summary={selectedTodos()}
                variant="subagent"
                terminal={isAgentActivityTerminalStatus(record().status)}
              />
            )}
          </Show>
        </div>
      </Show>
      <div class="subagent-conversation-panel__selected-agent" data-ui="subagent-selected-agent" hidden={showingList()}>
        <Show
          when={targetKey()}
          fallback={
            <div class="right-dock-panel-empty">
              <span class="right-dock-panel-empty__icon" aria-hidden="true">
                <Icon name="config-agent-models" size="medium" />
              </span>
              <strong>{t("right_dock.tool.subagent")}</strong>
              <p>{t("subagent.conversation.no_selection")}</p>
            </div>
          }
        >
          <ConversationPages path={pages()} older={displayedConversation()?.older}
            busy={conversation.loading || !!navigation()} change={changePage} />
          <Show when={conversation.state === "errored"}>
            <Feedback
              class="subagent-conversation-panel__feedback"
              tone="error"
              title={t("subagent.conversation.load_failed")}
              details={
                <div
                  class="subagent-conversation-panel__error-details"
                  role="region"
                  aria-label={t("subagent.conversation.error_details")}
                  tabIndex={0}
                >
                  {formatErrorDetails(conversation.error)}
                </div>
              }
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={conversation.loading || undefined}
                  aria-busy={conversation.loading || undefined}
                  onClick={() => {
                    if (!conversation.loading) void refetch()
                  }}
                >
                  {t(conversation.loading ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t(displayedConversation() ? "subagent.conversation.refresh_hint" : "subagent.conversation.retry_hint")}
            </Feedback>
          </Show>
          <Show
            when={displayedConversation()?.targetKey}
            keyed
            fallback={
              <Show when={conversation.loading}>
                <div class="right-dock-panel-empty">
                  <span class="right-dock-panel-empty__icon" aria-hidden="true">
                    <Icon name="config-agent-models" size="medium" />
                  </span>
                  <p>{t("subagent.conversation.loading")}</p>
                </div>
              </Show>
            }
          >
            {(target) => (
              <SubagentConversationScroll
                conversation={() => displayedConversation()!}
                active={() => readingActive() && requestKey() === target}
                readingPosition={() => readingPositions.get(target)}
                saveReadingPosition={(position) => saveReadingPosition(target, position)}
                activity={selectedRecord}
                registerNavigation={(navigate) => { navigateMessage = navigate }}
              />
            )}
          </Show>
        </Show>
      </div>
      <Show when={showingList()}>
        <div class="subagent-conversation-panel__list" aria-label={t("right_dock.tool.subagent")}>
          <div class="subagent-conversation-panel__list-heading">
            <span>{t("subagent.conversation.all_agents", { count: formatNumber(sessionRows().length) })}</span>
            <span class="subagent-conversation-panel__list-summary">
              <Show when={statusCounts().running > 0}>
                <span data-status="running">
                  {formatNumber(statusCounts().running)} {t("agent_rail.status.running")}
                </span>
              </Show>
              <Show when={statusCounts().pending > 0}>
                <span data-status="pending">
                  {formatNumber(statusCounts().pending)} {t("agent_rail.status.pending")}
                </span>
              </Show>
              <Show when={statusCounts().completed > 0}>
                <span>
                  {formatNumber(statusCounts().completed)} {t("agent_rail.status.completed")}
                </span>
              </Show>
              <Show when={statusCounts().error > 0}>
                <span data-status="error">
                  {formatNumber(statusCounts().error)} {t("agent_rail.status.error")}
                </span>
              </Show>
              <Show when={statusCounts().skipped > 0}>
                <span data-status="skipped">
                  {formatNumber(statusCounts().skipped)} {t("agent_rail.status.skipped")}
                </span>
              </Show>
            </span>
          </div>
          <members.Controls />
          <Key each={members.visible()} by="sessionID">
            {(row) => {
              const status = () => row().activity.status
              const role = () => subagentDisplayRole(row().activity)
              const statusLabel = () => t(`agent_rail.status.${status()}`)
              const events = createMemo(() =>
                subagentProgressEvents({
                  record: row().activity,
                  directory: selectedTaskDirectory(),
                }),
              )
              const presentation = createMemo(() =>
                subagentRowPresentation({
                  record: row().activity,
                  events: events(),
                  formatEditedFiles: (files) => t("subagent.progress.edited_files", { files }),
                  emptyLabel:
                    status() === "pending" || status() === "running"
                      ? t("subagent.progress.waiting")
                      : t("subagent.progress.no_activity"),
                  limit: 120,
                }),
              )
              const duration = createMemo(() => {
                const ms = subagentElapsedDurationMs(row().activity, now())
                return ms === null ? "" : formatDuration(ms)
              })
              return (
                <Button
                  type="button"
                  variant="ghost"
                  size="control"
                  tone="neutral"
                  class="oc-navigation-row subagent-conversation-panel__agent-row"
                  data-active={String(row().sessionID === props.sessionID())}
                  data-agent={role()}
                  data-status={status()}
                  onClick={(event) => {
                    const origin = event.currentTarget
                    selectAgent(row().sessionID)
                    focusAfterNavigation(origin)
                  }}
                >
                  <span class="subagent-conversation-panel__agent-top">
                    <span class="subagent-conversation-panel__agent-identity">
                      <StatusIndicator
                        status={status()}
                        label={statusLabel()}
                        appearance="dot"
                        aria-hidden="true"
                      />
                      <span class="subagent-conversation-panel__agent-role">
                        <SubagentSessionIdentity identity={row()} />
                      </span>
                    </span>
                    <span class="subagent-conversation-panel__agent-meta">
                      <Show when={duration()}>
                        {(text) => <span class="subagent-conversation-panel__duration">{text()}</span>}
                      </Show>
                      <span class="subagent-conversation-panel__agent-status" data-status={status()}>
                        {statusLabel()}
                      </span>
                      <span class="subagent-conversation-panel__agent-chevron" aria-hidden="true">
                        <Icon name="chevron" size="compact" />
                      </span>
                    </span>
                  </span>
                  <span
                    class="subagent-conversation-panel__agent-task"
                    data-tone={presentation().primary.tone}
                    title={presentation().objective || presentation().primary.text}
                  >
                    {presentation().primary.text}
                  </span>
                </Button>
              )
            }}
          </Key>
          <Show when={sessionRows().length === 0 && !(boardStore.board?.team?.board?.items?.length || boardStore.board?.team?.messages?.length)}>
            <div class="right-dock-panel-empty">
              <span class="right-dock-panel-empty__icon" aria-hidden="true">
                <Icon name="config-agent-models" size="medium" />
              </span>
              <strong>{t("right_dock.tool.subagent")}</strong>
              <p>{t("subagent.conversation.no_selection")}</p>
            </div>
          </Show>
          <TeamCollaborationSection />
        </div>
      </Show>
    </section>
  )
}
