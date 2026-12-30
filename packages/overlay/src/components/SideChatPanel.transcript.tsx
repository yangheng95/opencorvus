import { createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api-state"
import { boardStore } from "../store/board"
import { connectSideChat, type SideChatSession, type SideChatSource } from "../services/side-chat"
import {
  sideChatReadingPosition, setSideChatReadingPosition,
  type ConversationReadingPosition,
} from "../store/conversation-ui"
import type { SubagentConversationTranscript, SubagentTranscriptMessage } from "../services/subagent-conversation"
import { listenConversationCardScroll } from "../services/conversation-scroll"
import { conversationNavigationTarget } from "../utils/conversation-source-navigation"
import { createTargetPulse } from "./ui/target-pulse"
import { pauseAutoScrollForReading, setupAutoScroll, type AutoScrollController } from "../utils/dom-utils"
import { observeScrollableContentBelow, type ScrollOverflowObserver } from "../utils/scroll-overflow"
import { suppressMessageNativeTooltips } from "../utils/message-native-tooltip"
import { captureConversationReadingAnchor, resolveConversationReadingTop } from "../utils/conversation-reading-anchor"
import {
  assistantMessageFailure, conversationMessageHasDisplayContent, countPendingUserInputs, isCardBodyMessagePart,
} from "../utils/message-part"
import { isGoalControllerMessage } from "../utils/message"
import { isHiddenControlTextPart, isHiddenTranscriptMessage } from "../utils/message-origin"
import { ConversationCard } from "./ConversationCard"
import { type InteractionData } from "./InteractionCard"

export function SideMessage(props: { message: SubagentTranscriptMessage; showTurnControl?: boolean }) {
  const node = createMemo(() => {
    const message = props.message
    const user = message.info.role === "user"
    const time = message.info.time as { completed?: number } | undefined
    const failure = assistantMessageFailure(message.info)
    const errorReason = failure?.reason
    return {
      id: `side-message:${message.messageID}`,
      kind: "agent" as const,
      sessionID: message.sessionID,
      messageID: message.messageID,
      agentID: user && message.info.author === "user" ? "user" : message.agentID,
      author: String(message.info.author),
      role: message.stage,
      stage: message.stage,
      title: message.agentID,
      parts: message.parts.filter((part) => isCardBodyMessagePart(part) && !isHiddenControlTextPart(part)),
      pendingInputCount: countPendingUserInputs([message.info]),
      childIDs: [],
      status: failure
        ? failure.cancelled ? ("completed" as const) : ("error" as const)
        : user || time?.completed
          ? ("completed" as const)
          : ("running" as const),
      terminalReason: failure?.cancelled ? ("aborted" as const) : undefined,
      errorReason,
      errorDetails: failure?.details,
      orderKey: message.orderKey,
      time: message.time,
      timeCompleted: time?.completed,
    }
  })
  return <ConversationCard node={node()} depth={0} collapsible={false} showTurnControl={props.showTurnControl} />
}

export function createSideChatTranscript(
  props: { source: SideChatSource | undefined },
  occurrence: () => { source: string; selection: { id: string } },
  session: () => SideChatSession | undefined,
  resetActions: () => void,
  report: (error: unknown) => void,
) {
  const [transcript, setTranscript] = createSignal<SubagentConversationTranscript>()
  const [connected, setConnected] = createSignal(false)
  const [active, setActive] = createSignal(false)
  const [interactions, setInteractions] = createSignal<InteractionData[]>([])
  const [tracking, setTracking] = createSignal(true)
  const [hasOverflowBelow, setHasOverflowBelow] = createSignal(false)
  let scroll!: HTMLDivElement
  let overflowObserver: ScrollOverflowObserver | undefined
  let follow: AutoScrollController | undefined
  let reader: {
    token: ReturnType<typeof occurrence>
    key: string
    authority: ApiAuthority
    epoch: number
    controller: AutoScrollController
    restoring: boolean
  } | undefined
  const inherited = createMemo(() => new Set(session()?.metadata.sideChat.inheritedMessageIDs ?? []))
  const displayedMessages = createMemo(
    () =>
      transcript()?.messages.filter(
        (message) =>
          conversationMessageHasDisplayContent(message) &&
          !isGoalControllerMessage(message.info) &&
          !isHiddenTranscriptMessage({ info: message.info, parts: message.parts, fallbackChannel: message.stage }),
      ) ?? [],
  )
  const history = createMemo(() => displayedMessages().filter((item) => inherited().has(item.messageID)))
  const messages = createMemo(() => displayedMessages().filter((item) => !inherited().has(item.messageID)))
  const messageIDs = createMemo(() => messages().map((message) => message.messageID))
  const messageByID = createMemo(() => new Map(messages().map((message) => [message.messageID, message])))

  const rememberReadingPosition = () => {
    const owner = reader
    if (!owner || owner.token !== occurrence() || owner.restoring || !owner.controller.canCaptureReading() || !isApiAuthorityCurrent(owner.authority) || boardStore.selectEpoch !== owner.epoch) return
    if (!scroll?.isConnected || scroll.clientHeight <= 0 || scroll.closest("[inert], [hidden]")) return
    if (owner.controller.hasViewportResize() && !owner.controller.hasScrollInput()) return
    setSideChatReadingPosition(owner.key, { ...owner.controller.readingPosition(), anchor: captureConversationReadingAnchor(scroll, sideChatReadingPosition(owner.key)?.anchor) })
  }
  onMount(() => {
    const stopNativeTooltips = suppressMessageNativeTooltips(scroll)
    overflowObserver = observeScrollableContentBelow(scroll, setHasOverflowBelow)
    onCleanup(() => {
      overflowObserver?.dispose()
      overflowObserver = undefined
      stopNativeTooltips()
    })
  })

  createEffect(
    on(
      occurrence,
      (current) => {
        setTranscript(undefined)
        setConnected(false)
        resetActions()
        setActive(false)
        setInteractions([])
        const source = props.source
        const sessionID = current.selection.id
        if (!source || !sessionID) return
        const authority = captureApiAuthority()
        const readingKey = JSON.stringify([current.source, sessionID])
        const position = untrack(() => sideChatReadingPosition(readingKey))
        let anchoredEmpty = !position && untrack(() => messages().length === 0)
        setTracking(anchoredEmpty ? false : (position?.following ?? true))
        const layoutRoot = scroll.closest<HTMLElement>(".right-dock")
        if (!layoutRoot) throw new Error("Side Chat requires its right dock layout owner")
        const restorePosition = (position: ConversationReadingPosition, resize = false) => ({
          kind: "position" as const, top: position.top, layoutRoot,
          resolveTop: resize && position.atBottom
            ? () => scroll.scrollHeight
            : position.anchor ? () => resolveConversationReadingTop(scroll, position.anchor!) : undefined,
          onRestoreSettled: () => {
            if (current !== occurrence() || reader?.controller !== controller) return
            reader.restoring = false
            rememberReadingPosition()
          },
        })
        const controller = setupAutoScroll(scroll, {
          initialPosition: position && !position.following
            ? restorePosition(position)
            : anchoredEmpty
              ? { kind: "position", top: 0, layoutRoot }
              : { kind: "bottom" },
          onViewportResize: () => {
            if (current !== occurrence() || reader?.controller !== controller) return
            const position = sideChatReadingPosition(readingKey)
            if (!position || position.following) return
            reader.restoring = true
            return restorePosition(position, true)
          },
          isTracking: tracking,
          onUserScrollUp: () => { anchoredEmpty = false; setTracking(false); rememberReadingPosition() },
          onFollowRequested: () => { anchoredEmpty = false; setTracking(true); rememberReadingPosition() },
          onPositionRestored: rememberReadingPosition,
        })
        follow = controller
        reader = { token: current, key: readingKey, authority, epoch: boardStore.selectEpoch, controller, restoring: Boolean(position && !position.following) }
        createEffect(() => {
          if (!anchoredEmpty || messages().length === 0) return
          anchoredEmpty = false
          setTracking(true)
          controller.scrollToBottom()
        })
        onCleanup(() => {
          if (reader?.controller === controller) reader = undefined
          controller.cleanup()
          if (follow === controller) follow = undefined
        })
        const owns = () => reader?.controller === controller && current === occurrence() && isApiAuthorityCurrent(authority)
        const pulse = createTargetPulse()
        onCleanup(listenConversationCardScroll((request) => {
          if (!owns() || request.sessionID !== sessionID || !request.messageID || !scroll.clientHeight ||
              scroll.closest("[hidden], [inert]") || !messageByID().has(request.messageID)) return false
          const target = conversationNavigationTarget(scroll, request)?.()
          if (!target?.isConnected || !target.getClientRects().length) return false
          pauseAutoScrollForReading(target)
          target.scrollIntoView({ block: request.block ?? "start", inline: "nearest" })
          if (request.highlight) pulse(target)
          rememberReadingPosition()
          return true
        }, "side-chat"))
        const dispose = connectSideChat(
          { ...source, sessionID, authority },
          {
            transcript: (value) => {
              if (owns()) setTranscript(value)
            },
            connection: (value) => {
              if (owns()) setConnected(value)
            },
            activity: (value) => {
              if (owns()) setActive(value)
            },
            interactions: (value) => {
              if (owns()) setInteractions(value)
            },
            error: (error) => {
              if (owns()) report(error)
            },
          },
        )
        onCleanup(dispose)
      },
    ),
  )
  let lastRevealedPermissionID: string | undefined
  createEffect(() => {
    transcript()
    const currentInteractions = interactions()
    const pendingPermission = currentInteractions.find((item) => item.type === "permission")
    if (pendingPermission && pendingPermission.id !== lastRevealedPermissionID) {
      lastRevealedPermissionID = pendingPermission.id
      setTracking(false)
      overflowObserver?.measure()
      requestAnimationFrame(() => {
        const card = scroll?.querySelector<HTMLElement>('[data-ui="interaction-card"][data-kind="permission"], .interaction-card')
        card?.scrollIntoView({ block: "start", inline: "nearest" })
      })
      return
    }
    if (!pendingPermission) lastRevealedPermissionID = undefined
    follow?.contentChanged()
    overflowObserver?.measure()
  })
  function scrollToLatest() {
    const owner = reader
    if (!owner || owner.token !== occurrence() || owner.controller !== follow || !isApiAuthorityCurrent(owner.authority) || boardStore.selectEpoch !== owner.epoch) return
    setTracking(true)
    owner.controller.scrollToBottom()
    rememberReadingPosition()
    overflowObserver?.measure()
  }

  return {
    connected, active, interactions, tracking, hasOverflowBelow, inherited, displayedMessages, history, messages,
    messageIDs, messageByID, rememberReadingPosition, scrollToLatest,
    measureOverflowBelow: () => { overflowObserver?.measure() },
    get scroll() { return scroll },
    set scroll(value: HTMLDivElement) { scroll = value },
    get follow() { return follow },
  }
}
