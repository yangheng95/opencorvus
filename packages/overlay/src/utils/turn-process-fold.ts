import type { CardNode, CardStatus } from "../store/card-tree"
import { messageIDsForCardRuns, partitionCardMessageRuns, type CardMessageRun } from "./card-message-run"
import { conversationSourceIdentity, isConversationSourcePart } from "./conversation-source"
import {
  filterVisibleCardParts,
  hiddenCollapsedContextMessageIDs,
  visibleCollapsedContextMessageIDs,
} from "./message-origin"
import { type CardPart, isCollapsedExecutionMessagePart } from "./message-part"
import { localeTag, t, tc } from "./i18n"
import { describeToolPart } from "./tool"

export interface CardDisplayGroup {
  runs: CardMessageRun[]
  execution: boolean
}

interface CardDisplayProjectionInput {
  parts: CardPart[]
  collapsedContexts?: CardNode["collapsedContexts"]
  turnArtifacts?: CardNode["turnArtifacts"]
  messageFailures?: CardNode["messageFailures"]
  structuredResponses?: CardNode["structuredResponses"]
  collapseWorkDetails?: boolean
}

export interface TurnProcessFoldInput extends CardDisplayProjectionInput {
  cardID?: string
  status?: CardStatus
  terminalReason?: string
  isUser?: boolean
}

export interface TurnProcessFoldResult {
  foldable: boolean
  foldKey: string
  processGroups: CardDisplayGroup[]
  answerGroups: CardDisplayGroup[]
  toolCallCount: number
  contextCount: number
  stepCount: number
  processMessageIDs: string[]
  processSourceIdentities: string[]
}

export function turnProcessSummary(durationText: string | undefined, steps: number, parts: readonly unknown[]) {
  const duration = durationText?.trim()
  const worked = duration
    ? t("chat.turn_process.worked_duration", { duration })
    : steps > 0
      ? tc("chat.turn_process.worked_steps", steps, { count: steps })
      : t("chat.turn_process.worked")
  const failed = parts.filter((part) => describeToolPart(part)?.status === "error").length
  if (!failed) return worked
  return [worked, t("tool.group_errors", { count: failed.toLocaleString(localeTag()) })].join(t("card.meta_separator"))
}

/** Partition a card's visible parts into chronological display groups while preserving
 * narrative, delegated-context, interaction, artifact, and failure boundaries. */
function buildCardDisplayGroups(input: CardDisplayProjectionInput): CardDisplayGroup[] {
  const hiddenIDs = hiddenCollapsedContextMessageIDs(input.collapsedContexts)
  const displayParts = filterVisibleCardParts(input.parts, input.collapsedContexts)
  const projectedMessageIDs = [
    ...(input.turnArtifacts || []),
    ...(input.messageFailures || []),
    ...(input.structuredResponses || []),
  ]
    .map((item) => item.messageID)
    .filter((id) => !hiddenIDs.has(id))
  const runs = partitionCardMessageRuns(
    displayParts,
    visibleCollapsedContextMessageIDs(input.collapsedContexts),
    projectedMessageIDs,
  )
  const groups: CardDisplayGroup[] = []
  for (const run of runs) {
    const execution =
      Boolean(input.collapseWorkDetails) &&
      !run.collapsedContext &&
      run.parts.some(isCollapsedExecutionMessagePart) &&
      run.parts.every((part) => isCollapsedExecutionMessagePart(part) || isConversationSourcePart(part)) &&
      !(input.turnArtifacts || []).some((item) => item.messageID === run.messageID) &&
      !(input.messageFailures || []).some((item) => item.messageID === run.messageID) &&
      !(input.structuredResponses || []).some((item) => item.messageID === run.messageID)
    const previous = groups.at(-1)
    if (execution && previous?.execution) previous.runs.push(run)
    else groups.push({ runs: [run], execution })
  }
  return groups
}

function groupIsProcessOnly(group: CardDisplayGroup): boolean {
  return group.execution || group.runs.every((run) => run.collapsedContext)
}

function groupHasProcessWork(group: CardDisplayGroup): boolean {
  return (
    groupIsProcessOnly(group) ||
    group.runs.some((run) => !run.collapsedContext && run.parts.some(isCollapsedExecutionMessagePart))
  )
}

function groupHasPendingInteraction(group: CardDisplayGroup): boolean {
  return group.runs.some((run) =>
    run.parts.some(
      (part) =>
        (part?.type === "interaction-question" || part?.type === "interaction-permission") &&
        part.phase === "pending" &&
        part.interaction?.status === "pending",
    ),
  )
}

function groupHasInteractiveArtifact(group: CardDisplayGroup): boolean {
  return group.runs.some((run) => run.parts.some((part) => part?.type === "interactive-artifact"))
}

function groupHasVisibleAnswer(
  group: CardDisplayGroup,
  turnArtifacts?: CardNode["turnArtifacts"],
  structuredResponses?: CardNode["structuredResponses"],
): boolean {
  if (groupIsProcessOnly(group)) return false
  for (const run of group.runs) {
    if (run.collapsedContext) continue
    if (turnArtifacts?.some((summary) => summary.messageID === run.messageID)) return true
    if (structuredResponses?.some((response) => response.messageID === run.messageID)) return true
    for (const part of run.parts) {
      const type = part?.type
      if (type === "text" && String(part?.text || "").trim()) return true
      if (type === "interactive-artifact" || type === "file") return true
    }
  }
  return false
}

function collectProcessStats(groups: readonly CardDisplayGroup[]): {
  toolCallCount: number
  contextCount: number
  stepCount: number
  processMessageIDs: string[]
  processSourceIdentities: string[]
} {
  let toolCallCount = 0
  let contextCount = 0
  const sourceIdentities = new Set<string>()
  const runs: CardMessageRun[] = []
  for (const group of groups) {
    for (const run of group.runs) {
      runs.push(run)
      if (run.collapsedContext) contextCount += 1
      for (const part of run.parts) {
        if (part?.type === "tool") toolCallCount += 1
        if (isConversationSourcePart(part)) {
          sourceIdentities.add(conversationSourceIdentity(part))
        }
      }
    }
  }
  return {
    toolCallCount,
    contextCount,
    stepCount: groups.length,
    processMessageIDs: messageIDsForCardRuns(runs),
    processSourceIdentities: [...sourceIdentities],
  }
}

/**
 * Determine whether a settled non-user turn can fold its chronological intermediate
 * process prefix above its final visible answer (aligned with DeepSeek Harness
 * `TurnProcessNodeView`).
 *
 * Live, stopped, failed, and pending-interaction turns always stay open, and
 * interactive artifacts are never hidden inside a folded prefix.
 */
export function resolveTurnProcessFold(input: TurnProcessFoldInput): TurnProcessFoldResult {
  const groups = buildCardDisplayGroups(input)
  const unfolded = (): TurnProcessFoldResult => ({
    foldable: false,
    foldKey: "",
    processGroups: [],
    answerGroups: groups,
    toolCallCount: 0,
    contextCount: 0,
    stepCount: 0,
    processMessageIDs: [],
    processSourceIdentities: [],
  })

  if (input.isUser || !input.collapseWorkDetails || groups.length < 2) return unfolded()
  if ((input.status !== "completed" && input.status !== "idle") || input.terminalReason === "aborted") return unfolded()
  if ((input.messageFailures?.length ?? 0) > 0) return unfolded()
  if (groups.some(groupHasPendingInteraction)) return unfolded()

  let lastAnswerIndex = -1
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    if (groupHasVisibleAnswer(groups[index]!, input.turnArtifacts, input.structuredResponses)) {
      lastAnswerIndex = index
      break
    }
  }
  if (lastAnswerIndex <= 0) return unfolded()

  // Allow folding when the answer is the final group, or when followed by a single
  // trailing execution group (e.g. an orchestrator turn that narrates a decision
  // and immediately invokes `delegate_team_work`).
  const trailingCount = groups.length - 1 - lastAnswerIndex
  if (trailingCount > 1) return unfolded()
  if (trailingCount === 1 && !groups[groups.length - 1]!.execution) return unfolded()

  const processGroups = groups.slice(0, lastAnswerIndex)
  if (!processGroups.some(groupHasProcessWork)) return unfolded()
  if (processGroups.some(groupHasInteractiveArtifact)) return unfolded()

  const answerGroups = groups.slice(lastAnswerIndex)
  const stats = collectProcessStats(processGroups)
  const anchor = input.cardID?.trim() || stats.processMessageIDs[0] || processGroups[0]?.runs[0]?.key || "turn"
  return {
    foldable: true,
    foldKey: `turn-process:${anchor}`,
    processGroups,
    answerGroups,
    ...stats,
  }
}
