import { createTargetPulse } from "./ui/target-pulse"
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type Accessor } from "solid-js"
import { suppressMessageNativeTooltips } from "../utils/message-native-tooltip"
import { projectSubagentConversationCard, type SubagentConversationTranscript } from "../services/subagent-conversation"
import { setupAutoScroll, type AutoScrollController } from "../utils/dom-utils"
import { type ConversationCardScrollRequest } from "../services/conversation-scroll"
import { captureConversationReadingAnchor, resolveConversationReadingTop } from "../utils/conversation-reading-anchor"
import type { ConversationReadingPosition } from "../store/conversation-ui"
import { conversationNavigationTarget } from "../utils/conversation-source-navigation"
import { t } from "../utils/i18n"
import { subagentDisplayRole } from "../utils/subagent-presentation"
import { isAgentActivityTerminalStatus, type AgentActivityRecord } from "../utils/agent-activity"
import { ConversationCard } from "./ConversationCard"
import { Icon } from "./ui/Icon"

export function SubagentConversationScroll(props: {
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
        {(node) => (
          <ConversationCard
            node={node()}
            depth={0}
            collapsible={false}
            steerInPanel
            showTurnControl={isAgentActivityTerminalStatus(props.activity()?.status)}
          />
        )}
      </Show>
    </div>
  )
}
