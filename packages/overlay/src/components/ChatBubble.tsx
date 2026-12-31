import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js"

import { cardTreeStore, type CardNode } from "../store/card-tree"
import { rootTaskSessionID, activeTaskID, boardStore, selectedTaskDirectory } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api-state"
import { showAppDialog } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import {
  collapsedActivityPreviewText,
  collectCardAnswerText,
  collectLatestActivityText,
  defaultExpandedForNode,
  visibleChildIDsForCard,
} from "../utils/card-tree"
import { bubbleAlign, isHiddenConversationCard } from "../utils/chat-bubble"
import { resolveTurnProcessFold } from "../utils/turn-process-fold"
import { agentIdentityLabel, normalizeAgentRole, userMessageAuthorLabel, workerSteerTargetSessionID } from "../utils/message"
import { cardDurationMs } from "../utils/card-timing"
import { formatDuration } from "../utils/time"
import { sendOperatorSteer, type OperatorSteerResult } from "../services/task"
import { currentTraceDirectory } from "../services/trace-directory"
import { localeTag, t } from "../utils/i18n"
import { OperatorSteerBox, OperatorSteerForm, createOperatorSteerController } from "./OperatorSteerBox"
import { Avatar } from "./Avatar"
import { CardErrorReasonIndicator } from "./CardHeaderChrome"
import { Card } from "./Card"
import { CardParts } from "./CardParts"
import { ReviewStreamSection } from "./ReviewStreamSection"
import { TracePanel } from "./TracePanel"
import { storeCardNode } from "./StoreCardNode"
import { Button } from "./ui/Button"
import { Badge } from "./ui/Badge"
import { Icon } from "./ui/Icon"
import { ConversationTurnControl } from "./ConversationTurnControl"
import { AssistantMessageFailure } from "./AssistantMessageFailure"
import { HabitGuardNotice } from "./HabitGuardNotice"
import { requestTurnFork, resolveTurnForkBoundary } from "../services/session-fork"
import {
  refreshRewoundWorkspaceFiles,
  requestSessionRewindForkOpen,
  requestSessionTurnRewind,
  resolveSessionTurnRewindTarget,
  submitTaskRewind,
} from "../services/rewind"

function UnsupportedChatBubbleChild(props: { child: CardNode; parentID: string }): null {
  throw new Error(`ChatBubble: unsupported child kind "${props.child.kind}" for ${props.parentID}`)
}

function messageParticipant(node: CardNode): string | undefined {
  const role = normalizeAgentRole(node.role || node.stage || "")
  return role === "user" && node.author !== "user" ? node.author : undefined
}

function ChatBubbleIdentity(props: { node: CardNode; compact?: boolean }) {
  const role = () => normalizeAgentRole(props.node.role || props.node.stage || "")
  const participant = () => messageParticipant(props.node)
  const showParticipantIdentity = () => Boolean(participant())
  const showSubagentIdentity = () => !showParticipantIdentity() && Boolean(props.compact) && role() !== "user"
  const identityLabel = () =>
    showParticipantIdentity()
      ? userMessageAuthorLabel(props.node.author)
      : showSubagentIdentity()
        ? agentIdentityLabel(props.node.agentID, role())
        : ""
  const pendingInputCount = () => props.node.pendingInputCount ?? 0
  const pendingInputLabel = () => t("chat.pending_input_count", {
    count: new Intl.NumberFormat(localeTag()).format(pendingInputCount()),
  })
  return (
    <div
      class="chat-bubble__identity-meta"
      data-agent-id={props.node.agentID}
      data-compact={props.compact ? "true" : "false"}
    >
      <Show when={showParticipantIdentity() || showSubagentIdentity()}>
        <Avatar
          role={showParticipantIdentity() ? "system" : "assistant"}
          status={props.node.status}
          class="chat-bubble__head-avatar"
        />
        <span class="chat-bubble__title">
          {identityLabel()}
        </span>
      </Show>
      <Show when={props.node.steered}>
        <Badge tone="accent" size="sm" aria-label={`${t("chat.steered_badge")}. ${t("chat.steered_hint")}`}>
          {t("chat.steered_badge")}
        </Badge>
      </Show>
      <Show when={pendingInputCount() > 0}>
        <Badge tone="muted" size="sm"
          aria-label={`${pendingInputLabel()}. ${t("chat.pending_input_hint")}`}>
          {pendingInputLabel()}
        </Badge>
      </Show>
    </div>
  )
}

function ChatBubbleFailureState(props: { node: CardNode }) {
  const errorReason = () => props.node.errorReason?.trim() || ""
  return (
    <Show when={!props.node.messageFailures?.length && (props.node.status === "error" || props.node.terminalReason === "aborted") && errorReason()}>
      <AssistantMessageFailure reason={errorReason()} details={props.node.errorDetails} cardID={props.node.id}
        cancelled={props.node.terminalReason === "aborted"}
        messageID={props.node.terminalReason === "aborted" ? props.node.messageID : undefined} />
    </Show>
  )
}

// User-role hook continuations can be displayed on the receiving agent's channel.
function hookReview(node: CardNode) {
  return node.author === "hook" ? node.habitGuard : undefined
}

function ChatBubbleAgentChildBody(props: {
  child: CardNode
  depth: number
  rootTaskSessionID?: string
  onOperatorSteer: (sessionID: string, requestID: string, message: string) => Promise<OperatorSteerResult>
}) {
  const visibleChildIDs = createMemo(() => visibleChildIDsForCard(props.child))
  const steerTargetSessionID = createMemo(() => workerSteerTargetSessionID(props.child, props.rootTaskSessionID))

  return (
    <>
      <Show when={props.child.reviewStream}>
        <ReviewStreamSection reviewStream={props.child.reviewStream!} />
      </Show>
      <Show when={hookReview(props.child)}>
        {(review) => <HabitGuardNotice review={review()} compact />}
      </Show>
      <Show when={!hookReview(props.child) && (props.child.parts.length > 0 || props.child.structuredResponses?.length)}>
        <CardParts
          parts={props.child.parts}
          collapsedContexts={props.child.collapsedContexts}
          depth={props.depth + 1}
          streaming={props.child.status === "running"}
          collapseWorkDetails
          turnArtifacts={props.child.turnArtifacts}
          messageFailures={props.child.messageFailures}
          structuredResponses={props.child.structuredResponses}
          renderNestedCard={(node, depth) => <Card node={node} depth={depth} />}
        />
      </Show>
      <Show when={visibleChildIDs().length > 0}>
        <div class="chat-bubble__children">
          <For each={visibleChildIDs()}>
            {(childID) => (
              <ChatBubbleChild
                childID={childID}
                depth={props.depth + 1}
                parentID={props.child.id}
                rootTaskSessionID={props.rootTaskSessionID}
                onOperatorSteer={props.onOperatorSteer}
              />
            )}
          </For>
        </div>
      </Show>
      <For each={props.child.habitGuardReviews}>
        {(item) => <HabitGuardNotice review={item.review} compact />}
      </For>
      <ChatBubbleFailureState node={props.child} />
      <Show when={steerTargetSessionID()}>
        <OperatorSteerBox
          stateKey={steerTargetSessionID()!}
          onSend={(requestID, message) => props.onOperatorSteer(steerTargetSessionID()!, requestID, message)}
        />
      </Show>
    </>
  )
}

function ChatBubbleChild(props: {
  childID: string
  depth: number
  parentID: string
  rootTaskSessionID?: string
  onOperatorSteer: (sessionID: string, requestID: string, message: string) => Promise<OperatorSteerResult>
}) {
  const child = () => storeCardNode(props.childID, props.parentID)

  return (
    <div
      class="chat-bubble__child"
      data-card-id={child().id}
      data-kind={child().kind}
      data-stage={child().stage || child().role || ""}
      data-status={child().status || "none"}
      data-depth={props.depth + 1}
    >
      <Show when={child().kind === "agent"}>
        <div class="chat-bubble__child-identity">
          <ChatBubbleIdentity node={child()} compact />
          <Show when={(child().status === "error" || child().terminalReason === "aborted") && String(child().errorReason || "").trim()}>
            {(reason) => (
              <CardErrorReasonIndicator
                reason={reason()}
                details={child().errorDetails}
                cancelled={child().terminalReason === "aborted"}
              />
            )}
          </Show>
        </div>
      </Show>
      <Switch fallback={<UnsupportedChatBubbleChild child={child()} parentID={props.parentID} />}>
        <Match when={child().kind === "message" && hookReview(child())}>
          {(review) => <HabitGuardNotice review={review()} compact />}
        </Match>
        <Match when={child().kind === "message"}>
          <CardParts
            parts={child().parts}
            collapsedContexts={child().collapsedContexts}
            depth={props.depth + 1}
            streaming={child().status === "running"}
            collapseWorkDetails
            turnArtifacts={child().turnArtifacts}
            messageFailures={child().messageFailures}
            structuredResponses={child().structuredResponses}
            renderNestedCard={(node, depth) => <Card node={node} depth={depth} />}
          />
        </Match>
        <Match when={child().kind === "agent"}>
          <ChatBubbleAgentChildBody
            child={child()}
            depth={props.depth}
            rootTaskSessionID={props.rootTaskSessionID}
            onOperatorSteer={props.onOperatorSteer}
          />
        </Match>
      </Switch>
    </div>
  )
}

export function ChatBubble(props: {
  node: CardNode
  depth: number
  collapsible?: boolean
  showTurnControl?: boolean
  showTurnActions?: boolean
}) {
  const align = () => bubbleAlign(props.node)
  const normalizedRole = () => normalizeAgentRole(props.node.role || props.node.stage || "")
  const isUser = () => normalizedRole() === "user"
  const hiddenCard = () => isHiddenConversationCard(props.node, cardTreeStore.cards)
  const collapsible = () => !isUser() && props.collapsible !== false
  const defaultExpanded = () => Boolean(hookReview(props.node) || props.node.habitGuardReviews?.length) || defaultExpandedForNode(props.node)
  const expanded = () => isUser() || !collapsible() || cardExpanded(props.node.id, defaultExpanded())
  const errorReason = () => (props.node.status === "error" ? String(props.node.errorReason || "").trim() : "")
  const collapsedPreview = createMemo(() => {
    if (expanded()) return ""
    const text = hookReview(props.node)?.summary ?? collectLatestActivityText(props.node)
    return collapsedActivityPreviewText(text, props.node.title)
  })
  const visibleChildIDs = createMemo(() => visibleChildIDsForCard(props.node))
  const turnFold = createMemo(() => resolveTurnProcessFold({
    cardID: props.node.id,
    status: props.node.status,
    terminalReason: props.node.terminalReason,
    isUser: isUser(),
    parts: props.node.parts,
    collapsedContexts: props.node.collapsedContexts,
    turnArtifacts: props.node.turnArtifacts,
    messageFailures: props.node.messageFailures,
    structuredResponses: props.node.structuredResponses,
    collapseWorkDetails: true,
  }))
  const answerText = createMemo(() => hookReview(props.node)?.summary ?? collectCardAnswerText(props.node, turnFold()))
  const hasFinalTurnOutput = createMemo(() => {
    if (!answerText().trim()) return false
    if (isUser()) return true
    return props.node.status !== "pending" && props.node.status !== "running"
  })
  const turnForkBoundary = createMemo(() => resolveTurnForkBoundary(props.node, isUser(), answerText()))
  const turnRewindTarget = createMemo(() => resolveSessionTurnRewindTarget(props.node, isUser()))
  const canTaskRewind = createMemo(
    () =>
      Boolean(activeTaskID()) &&
      props.node.kind === "agent" &&
      props.node.status !== "pending" &&
      props.node.status !== "running" &&
      typeof props.node.time === "number" &&
      props.node.time > 0,
  )

  const requestTaskTurnRewind = async (): Promise<void> => {
    const authority = captureApiAuthority()
    const epoch = boardStore.selectEpoch
    const taskID = activeTaskID()
    const directory = selectedTaskDirectory().trim()
    const { time, id } = props.node
    if (!taskID || !directory || typeof time !== "number" || time <= 0) return
    const choice = await showAppDialog({
      title: t("card.rewind_confirm.title"),
      message: t("card.rewind_confirm.message"),
      okLabel: t("card.rewind_confirm.apply"),
      cancel: true,
      cancelLabel: t("common.cancel"),
    })
    if (
      !choice.confirmed ||
      !isApiAuthorityCurrent(authority) ||
      epoch !== boardStore.selectEpoch ||
      taskID !== activeTaskID() || directory !== selectedTaskDirectory().trim()
    ) {
      return
    }
    try {
      await submitTaskRewind({ taskID, directory, cursorTime: time, anchorID: id })
    } catch (error) {
      reportError({
        id: `card-rewind:${id}`,
        title: t("card.rewind_failed_title"),
        message: t("card.rewind_failed_message"),
        details: formatErrorDetails(error),
      })
    }
  }

  const setExpanded = (value: boolean) => {
    if (!collapsible()) return
    setCardExpanded(props.node.id, value)
  }

  const toggleExpanded = () => {
    setExpanded(!expanded())
  }

  const traceSessionID = createMemo(() =>
    activeTaskID() && props.node.kind === "agent" ? props.node.sessionID : undefined,
  )
  const [traceOpen, setTraceOpen] = createSignal(false)
  let articleRef: HTMLElement | undefined
  let traceTrigger: HTMLElement | undefined
  const onTraceToggle = () => {
    if (!traceSessionID()) return
    if (!traceOpen()) {
      const selector = '[data-ui="conversation-turn-trace"]'
      const active = document.activeElement
      traceTrigger = active instanceof HTMLElement && active.matches(selector) && articleRef?.contains(active)
        ? active
        : Array.from(articleRef?.querySelectorAll<HTMLElement>(selector) ?? [])
          .find(trigger => trigger.closest("article") === articleRef)
      if (!expanded()) setExpanded(true)
    }
    setTraceOpen(open => !open)
  }

  const steerTargetSessionID = createMemo(() => workerSteerTargetSessionID(props.node, rootTaskSessionID()))

  const onOperatorSteer = async (sessionID: string, requestID: string, message: string) => {
    const taskID = activeTaskID()
    if (!taskID) throw new Error(t("card.agent_reply_missing_task"))
    return await sendOperatorSteer(taskID, sessionID, requestID, message)
  }

  const steerController = createOperatorSteerController(async (requestID, message) => {
    const sessionID = steerTargetSessionID()
    if (!sessionID) throw new Error(t("card.agent_reply_missing_task"))
    return await onOperatorSteer(sessionID, requestID, message)
  }, steerTargetSessionID)
  const onAgentSteerToggle = () => {
    const nextOpen = !steerController.open()
    setExpanded(true)
    steerController.setOpen(nextOpen)
  }

  const settledTurnDurationText = createMemo(() => {
    if (props.node.status !== "completed") return ""
    const ms = cardDurationMs(props.node, props.node.timeCompleted ?? props.node.time)
    return ms === null ? "" : formatDuration(ms)
  })

  const renderBodyParts = () => (
    <CardParts
      parts={props.node.parts}
      filePresentation={isUser() ? "thumbnail" : "content"}
      fileMessageRole={isUser() ? "user" : "assistant"}
      userInput={isUser() && !messageParticipant(props.node)}
      collapsedContexts={props.node.collapsedContexts}
      depth={props.depth}
      streaming={props.node.status === "running"}
      collapseWorkDetails
      turnArtifacts={props.node.turnArtifacts}
      messageFailures={props.node.messageFailures}
      structuredResponses={props.node.structuredResponses}
      turnProcess={{
        fold: turnFold(),
        durationText: settledTurnDurationText(),
      }}
      renderNestedCard={(node, depth) => <Card node={node} depth={depth} />}
    />
  )

  const hasVisibleInlineMessageFailure = () =>
    expanded() &&
    !hookReview(props.node) &&
    Boolean(props.node.parts.length > 0 || props.node.structuredResponses?.length) &&
    Boolean(props.node.messageFailures?.some((failure) => Boolean(failure.messageID)))

  const showHeaderErrorIndicator = () => Boolean(errorReason()) && !hasVisibleInlineMessageFailure()

  const showIdentityRow = () =>
    collapsible() ||
    showHeaderErrorIndicator() ||
    (props.node.pendingInputCount ?? 0) > 0 ||
    Boolean(props.node.steered)

  const turnAccessibleLabel = createMemo(() => {
    const speaker = isUser()
      ? userMessageAuthorLabel(props.node.author)
      : agentIdentityLabel(props.node.agentID, normalizedRole())
    const index = cardTreeStore.order.indexOf(props.node.id)
    const ordinal = index >= 0
      ? (index + 1).toLocaleString(localeTag(), { useGrouping: false })
      : props.node.id.slice(-4)
    return `${speaker} #${ordinal}`
  })

  const hasTurnActions = createMemo(
    () =>
      hasFinalTurnOutput() ||
      Boolean(steerTargetSessionID()) ||
      Boolean(traceSessionID()) ||
      Boolean(turnForkBoundary()) ||
      Boolean(turnRewindTarget()) ||
      canTaskRewind(),
  )

  const showTurnControl = createMemo(
    () =>
      props.showTurnControl === true &&
      props.node.status !== "pending" &&
      props.node.status !== "running" &&
      hasTurnActions(),
  )

  const showTurnActionsOnly = createMemo(
    () =>
      !showTurnControl() &&
      props.showTurnActions === true &&
      (!isUser() || (!messageParticipant(props.node) && Boolean(turnForkBoundary()))) &&
      props.node.status !== "pending" &&
      props.node.status !== "running" &&
      hasTurnActions(),
  )

  return (
    <Show when={!hiddenCard()}>
      <article
        ref={articleRef}
        class="chat-bubble-row"
        aria-label={turnAccessibleLabel()}
      data-card-id={props.node.id}
      data-kind={props.node.kind}
      data-role={normalizedRole()}
      data-participant-author={messageParticipant(props.node)}
      data-stage={normalizedRole()}
      data-align={align()}
      data-status={props.node.status || "none"}
      data-depth={props.depth}
    >
      <div class="chat-bubble-shell" data-align={align()}>
        <div
          class="chat-bubble"
          data-align={align()}
          data-stage={normalizedRole()}
          data-status={props.node.status || "none"}
          data-expanded={expanded() ? "true" : "false"}
        >
          <Show when={showIdentityRow()}>
            <div class="chat-bubble__identity-row">
              <Show
                when={collapsible()}
                fallback={
                  <div class="chat-bubble__head-static" data-ui="chat-bubble-head-static">
                    <span class="chat-bubble__head-content">
                      <ChatBubbleIdentity node={props.node} />
                    </span>
                  </div>
                }
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="mini"
                  tone="neutral"
                  class="chat-bubble__head-main"
                  data-chrome="text-disclosure"
                  data-ui="chat-bubble-head-main"
                  aria-expanded={expanded()}
                  onClick={toggleExpanded}
                >
                  <span class="chat-bubble__disclosure-icon" aria-hidden="true">
                    <Icon name={expanded() ? "chevron-down" : "chevron"} size="compact" />
                  </span>
                  <span class="chat-bubble__head-content">
                    <ChatBubbleIdentity node={props.node} />
                    <Show when={collapsedPreview()}>
                      {(preview) => <span class="chat-bubble__collapsed-preview">{preview()}</span>}
                    </Show>
                  </span>
                </Button>
              </Show>
              <Show when={showHeaderErrorIndicator() ? errorReason() : ""}>
                {(reason) => (
                  <CardErrorReasonIndicator
                    reason={reason()}
                    details={props.node.errorDetails}
                    cancelled={props.node.terminalReason === "aborted"}
                  />
                )}
              </Show>
            </div>
          </Show>
          <Show when={expanded()}>
            <div class="chat-bubble__body">
              <div class="chat-bubble__body-inner">
                <Show
                  when={hookReview(props.node)}
                  fallback={<Show when={props.node.parts.length > 0 || props.node.structuredResponses?.length}>{renderBodyParts()}</Show>}
                >
                  {(review) => <HabitGuardNotice review={review()} />}
                </Show>
                <Show when={props.node.reviewStream}>
                  <ReviewStreamSection reviewStream={props.node.reviewStream!} />
                </Show>
                <Show when={visibleChildIDs().length > 0}>
                  <div class="chat-bubble__children">
                    <For each={visibleChildIDs()}>
                      {(childID) => (
                        <ChatBubbleChild
                          childID={childID}
                          depth={props.depth}
                          parentID={props.node.id}
                          rootTaskSessionID={rootTaskSessionID()}
                          onOperatorSteer={onOperatorSteer}
                        />
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={!isUser()}>
                  <For each={props.node.habitGuardReviews}>
                    {(item) => <HabitGuardNotice review={item.review} />}
                  </For>
                  <ChatBubbleFailureState node={props.node} />
                </Show>
                <Show when={isUser() && props.node.terminalReason === "aborted"}>
                  <ChatBubbleFailureState node={props.node} />
                </Show>
                <Show when={traceOpen() && traceSessionID()}>
                  <TracePanel
                    sessionID={traceSessionID()!}
                    directory={currentTraceDirectory()}
                    returnFocusTarget={traceTrigger}
                    onClose={() => setTraceOpen(false)}
                  />
                </Show>
                <Show when={steerTargetSessionID()}>
                  <OperatorSteerForm controller={steerController} />
                </Show>
              </div>
            </div>
          </Show>
        </div>
        <Show when={showTurnControl() || showTurnActionsOnly()}>
          <ConversationTurnControl
            node={props.node}
            turnLabel={turnAccessibleLabel()}
            showFacts={showTurnControl()}
            copyText={hasFinalTurnOutput() ? answerText() : undefined}
            traceOpen={traceOpen()}
            onTraceToggle={traceSessionID() ? onTraceToggle : undefined}
            agentSteerOpen={steerController.open()}
            onAgentSteerToggle={steerTargetSessionID() ? onAgentSteerToggle : undefined}
            forkTurnMode={turnForkBoundary()?.mode}
            onForkTurn={turnForkBoundary() ? () => requestTurnFork(turnForkBoundary()!) : undefined}
            rewindLabel={canTaskRewind() ? t("card.rewind") : undefined}
            onRewindTurn={
              turnRewindTarget()
                ? async () => {
                    const target = turnRewindTarget()!
                    const applied = await requestSessionTurnRewind(target)
                    if (applied?.forkedSession) {
                      try {
                        await requestSessionRewindForkOpen({
                          parentSessionID: target.sessionID,
                          origin: applied.origin,
                          forkedSession: applied.forkedSession,
                        })
                      } finally {
                        if (applied.filesReverted) refreshRewoundWorkspaceFiles()
                      }
                    }
                  }
                : canTaskRewind()
                  ? requestTaskTurnRewind
                  : undefined
            }
          />
        </Show>
      </div>
      </article>
    </Show>
  )
}
