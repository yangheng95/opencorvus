import { For, Match, Show, Switch, createMemo } from "solid-js"

import type { CardNode } from "../store/card-tree"
import { rootTaskSessionID, activeTaskID } from "../store/board"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import {
  collapsedActivityPreviewText,
  collectCardAnswerText,
  collectLatestActivityText,
  defaultExpandedForNode,
  visibleChildIDsForCard,
} from "../utils/card-tree"
import { bubbleAlign } from "../utils/chat-bubble"
import { agentIdentityLabel, normalizeAgentRole, userMessageAuthorLabel, workerSteerTargetSessionID } from "../utils/message"
import { cardDurationMs } from "../utils/card-timing"
import { formatDuration } from "../utils/time"
import { resolveTurnProcessFold } from "../utils/turn-process-fold"
import { stageAccent } from "../utils/card-color"
import { sendOperatorSteer, type OperatorSteerResult } from "../services/task"
import { localeTag, t } from "../utils/i18n"
import { OperatorSteerBox, OperatorSteerForm, createOperatorSteerController } from "./OperatorSteerBox"
import { Avatar } from "./Avatar"
import { CardDurationChip, CardErrorReasonIndicator } from "./CardHeaderChrome"
import { Card } from "./Card"
import { CardParts } from "./CardParts"
import { FilePart, isImageFilePart, messageAttachmentDisplayLabel } from "./FilePart"
import { ReviewStreamSection } from "./ReviewStreamSection"
import { storeCardNode } from "./StoreCardNode"
import { Button } from "./ui/Button"
import { Badge } from "./ui/Badge"
import { Icon } from "./ui/Icon"
import { ConversationTurnControl } from "./ConversationTurnControl"
import { AssistantMessageFailure } from "./AssistantMessageFailure"

function UnsupportedChatBubbleChild(props: { child: CardNode; parentID: string }): null {
  throw new Error(`ChatBubble: unsupported child kind "${props.child.kind}" for ${props.parentID}`)
}

function messageParticipant(node: CardNode): string | undefined {
  const role = normalizeAgentRole(node.role || node.stage || "")
  return role === "user" && node.author !== "user" ? node.author : undefined
}

function ChatBubbleIdentity(props: { node: CardNode; compact?: boolean; hideDuration?: boolean }) {
  const role = () => normalizeAgentRole(props.node.role || props.node.stage || "")
  const participant = () => messageParticipant(props.node)
  const identityLabel = () =>
    role() === "user"
      ? userMessageAuthorLabel(props.node.author)
      : agentIdentityLabel(props.node.agentID, role())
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
      <Avatar role={participant() ? "system" : role()} status={props.node.status} class="chat-bubble__head-avatar" />
      <span class="chat-bubble__title" title={participant()}>
        {identityLabel()}
      </span>
      <Show when={props.node.steered}>
        <Badge tone="accent" size="sm" title={t("chat.steered_hint")}>
          {t("chat.steered_badge")}
        </Badge>
      </Show>
      <Show when={pendingInputCount() > 0}>
        <Badge tone="muted" size="sm" title={t("chat.pending_input_hint")}
          aria-label={`${pendingInputLabel()}. ${t("chat.pending_input_hint")}`}>
          {pendingInputLabel()}
        </Badge>
      </Show>
      <Show when={!props.hideDuration}>
        <CardDurationChip node={props.node} />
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
      <Show when={props.child.parts.length > 0 || props.child.structuredResponses?.length}>
        <CardParts
          parts={props.child.parts}
          collapsedContextMessageIDs={props.child.collapsedContextMessageIDs}
          compactionContextMessageIDs={props.child.compactionContextMessageIDs}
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
  const childStyle = createMemo<Record<string, string> | undefined>(() => {
    if (child().kind !== "agent") return undefined
    const role = normalizeAgentRole(child().role || child().stage || "")
    const accent = stageAccent(role)
    return accent ? { "--card-stage": accent } : undefined
  })

  return (
    <div
      class="chat-bubble__child"
      data-card-id={child().id}
      data-kind={child().kind}
      data-stage={child().stage || child().role || ""}
      data-status={child().status || "none"}
      data-depth={props.depth + 1}
      style={childStyle()}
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
        <Match when={child().kind === "message"}>
          <CardParts
            parts={child().parts}
            collapsedContextMessageIDs={child().collapsedContextMessageIDs}
            compactionContextMessageIDs={child().compactionContextMessageIDs}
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

export function ChatBubble(props: { node: CardNode; depth: number; collapsible?: boolean }) {
  const align = () => bubbleAlign(props.node)
  const normalizedRole = () => normalizeAgentRole(props.node.role || props.node.stage || "")
  const isUser = () => normalizedRole() === "user"
  const isGoalController = () => messageParticipant(props.node) === "goal-controller"
  const collapsible = () => isGoalController() || (!isUser() && props.collapsible !== false)
  const defaultExpanded = () => (isGoalController() ? false : defaultExpandedForNode(props.node))
  const expanded = () =>
    (isUser() && !isGoalController()) || !collapsible() || cardExpanded(props.node.id, defaultExpanded())
  const errorReason = () => (props.node.status === "error" ? String(props.node.errorReason || "").trim() : "")
  const collapsedPreview = createMemo(() => {
    if (expanded() || isGoalController()) return ""
    const text = collectLatestActivityText(props.node)
    return collapsedActivityPreviewText(text, props.node.title)
  })
  const userPartPartition = createMemo(() => {
    if (!isUser()) return { images: [], body: props.node.parts }
    const images = []
    const body = []
    for (const part of props.node.parts) {
      if (isImageFilePart(part)) images.push(part)
      else body.push(part)
    }
    return { images, body }
  })
  const visibleChildIDs = createMemo(() => visibleChildIDsForCard(props.node))
  const answerText = createMemo(() => collectCardAnswerText(props.node))
  const hasFinalTurnOutput = createMemo(() => {
    if (!answerText().trim()) return false
    if (isUser()) return true
    return props.node.status !== "pending" && props.node.status !== "running"
  })

  const setExpanded = (value: boolean) => {
    if (!collapsible()) return
    setCardExpanded(props.node.id, value)
  }

  const toggleExpanded = () => {
    setExpanded(!expanded())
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
  }, steerTargetSessionID())
  const onAgentSteerToggle = () => {
    const nextOpen = !steerController.open()
    setExpanded(true)
    steerController.setOpen(nextOpen)
  }

  const isPrimaryAssistantRole = () => {
    const role = normalizedRole()
    return role === "orchestrator" || role === "assistant"
  }
  const settledTurnDurationText = createMemo(() => {
    if (props.node.status !== "completed") return ""
    const ms = cardDurationMs(props.node, props.node.timeCompleted ?? props.node.time)
    return ms === null ? "" : formatDuration(ms)
  })
  const hasTurnProcessFold = createMemo(() =>
    resolveTurnProcessFold({
      cardID: props.node.id,
      status: props.node.status,
      terminalReason: props.node.terminalReason,
      isUser: isUser(),
      parts: userPartPartition().body,
      collapsedContextMessageIDs: props.node.collapsedContextMessageIDs,
      turnArtifacts: props.node.turnArtifacts,
      messageFailures: props.node.messageFailures,
      structuredResponses: props.node.structuredResponses,
      collapseWorkDetails: true,
    }).foldable,
  )

  const renderBodyParts = () => (
    <CardParts
      parts={userPartPartition().body}
      attachmentParts={props.node.parts}
      filePresentation={isUser() ? "thumbnail" : "content"}
      fileMessageRole={isUser() ? "user" : "assistant"}
      collapsedContextMessageIDs={props.node.collapsedContextMessageIDs}
      compactionContextMessageIDs={props.node.compactionContextMessageIDs}
      depth={props.depth}
      streaming={props.node.status === "running"}
      collapseWorkDetails
      turnArtifacts={props.node.turnArtifacts}
      messageFailures={props.node.messageFailures}
      structuredResponses={props.node.structuredResponses}
      turnProcess={{
        cardID: props.node.id,
        status: props.node.status,
        terminalReason: props.node.terminalReason,
        isUser: isUser(),
        durationText: settledTurnDurationText(),
      }}
      renderNestedCard={(node, depth) => <Card node={node} depth={depth} />}
    />
  )

  const articleStyle = createMemo<Record<string, string> | undefined>(() => {
    const style: Record<string, string> = {}
    const accent = stageAccent(normalizedRole())
    if (accent) style["--card-stage"] = accent
    return Object.keys(style).length > 0 ? style : undefined
  })

  const showIdentityRow = () => {
    if (
      isUser() &&
      !messageParticipant(props.node) &&
      !errorReason() &&
      !(props.node.pendingInputCount ?? 0) &&
      !props.node.steered
    ) {
      return false
    }
    if (
      isPrimaryAssistantRole() &&
      !collapsible() &&
      hasTurnProcessFold() &&
      !errorReason() &&
      !(props.node.pendingInputCount ?? 0) &&
      !props.node.steered
    ) {
      return false
    }
    return true
  }

  return (
    <article
      class="chat-bubble-row"
      data-card-id={props.node.id}
      data-kind={props.node.kind}
      data-role={normalizedRole()}
      data-participant-author={messageParticipant(props.node)}
      data-stage={normalizedRole()}
      data-align={align()}
      data-status={props.node.status || "none"}
      data-depth={props.depth}
      style={articleStyle()}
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
                      <ChatBubbleIdentity node={props.node} hideDuration={!!errorReason()} />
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
                    <ChatBubbleIdentity node={props.node} hideDuration={!!errorReason()} />
                    <Show when={collapsedPreview()}>
                      {(preview) => <span class="chat-bubble__collapsed-preview">{preview()}</span>}
                    </Show>
                  </span>
                </Button>
              </Show>
              <Show when={errorReason()}>
                {(reason) => (
                  <CardErrorReasonIndicator
                    reason={reason()}
                    details={props.node.errorDetails}
                    cancelled={props.node.terminalReason === "aborted"}
                  />
                )}
              </Show>
              <Show when={errorReason()}>
                <CardDurationChip node={props.node} />
              </Show>
            </div>
          </Show>
          <Show when={expanded()}>
            <div class="chat-bubble__body">
              <div class="chat-bubble__body-inner">
                <Show when={userPartPartition().images.length > 0}>
                  <div class="chat-bubble__image-strip" data-ui="message-image-attachment-strip">
                    <For each={userPartPartition().images}>
                      {(part) => <FilePart part={part} presentation="thumbnail" messageRole="user" displayLabel={messageAttachmentDisplayLabel(part, props.node.parts)} />}
                    </For>
                  </div>
                </Show>
                <Show when={userPartPartition().body.length > 0 || props.node.structuredResponses?.length}>{renderBodyParts()}</Show>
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
                  <ChatBubbleFailureState node={props.node} />
                </Show>
                <Show when={steerTargetSessionID()}>
                  <OperatorSteerForm controller={steerController} />
                </Show>
              </div>
            </div>
          </Show>
        </div>
        <Show when={hasFinalTurnOutput() || steerTargetSessionID()}>
          <ConversationTurnControl
            node={props.node}
            copyText={hasFinalTurnOutput() ? answerText() : undefined}
            agentSteerOpen={steerController.open()}
            onAgentSteerToggle={steerTargetSessionID() ? onAgentSteerToggle : undefined}
          />
        </Show>
      </div>
    </article>
  )
}
