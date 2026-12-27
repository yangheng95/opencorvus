import type { ConversationEvent } from "./event-identity"
import {
  type QuestionInteraction,
  reuseQuestionInteraction,
  questionInteraction,
  resolveQuestionInteraction,
} from "../../utils/question-interaction"
import { standaloneInteractions, projection, flushCardStats, markCardTreeVisibleChanged } from "./indexes"
import { type PermissionInteraction, permissionInteraction, reusePermissionInteraction } from "../../utils/permission-interaction"
import { permissionDraft, retireMissingPermissions } from "../../store/permission-draft"
import { boardStore, type Board } from "../../store/board"
import { regroupTimelineSegments } from "./timeline"
import { rebuildCardHierarchy } from "./hierarchy"
import { propsOf } from "./identity"
import { batch } from "solid-js"
import { interactionToCardSeeds } from "../../utils/interaction"
import { compareTimelineOrderKeys, requireTimelineOrderKey } from "../../utils/timeline-order"

export function handleTaskChanged(event: ConversationEvent): void {
  // Source of truth for task.request and interactions is boardStore.board — the
  // live overlay writes to it via applyBoardDelta / loadBoard, tests write via
  // the replay harness. Tree-writer just projects the current boardStore view
  // into cardTreeStore; it does NOT read the event payload directly.
  //
  // Note: orchestrator root session terminal is no longer derived from
  // task.status — every session (including the root) emits its own
  // execution lifecycle terminal when its physical Turn closes.
  void event
  rebuildBoardDerivedCards()
}

export function handleInteraction(): void {
  // Interactions are sourced from boardStore.board.interactions, not the event
  // payload — the board routes handle the write, we reproject.
  rebuildBoardDerivedCards()
}

export function commitStandaloneQuestionInteractions(interactions: QuestionInteraction[]): void {
  for (const interaction of interactions) {
    standaloneInteractions.set(interaction.id, interaction)
  }
}

export function commitStandalonePermissionInteractions(interactions: PermissionInteraction[]): void {
  for (const interaction of interactions) standaloneInteractions.set(interaction.id, interaction)
}

/** Replace the complete admitted interaction snapshot, retaining immutable owners. */
export function replaceStandaloneInteractions(
  questions: QuestionInteraction[],
  permissions: PermissionInteraction[],
): void {
  const next = new Map<string, QuestionInteraction | PermissionInteraction>()
  for (const question of questions) {
    next.set(question.id, reuseQuestionInteraction(standaloneInteractions.get(question.id), question))
  }
  for (const permission of permissions) {
    if (next.has(permission.id)) throw new Error(`permission ${permission.id} conflicts with a Question interaction`)
    next.set(permission.id, reusePermissionInteraction(standaloneInteractions.get(permission.id), permission))
  }
  validateConversationBoardInteractions(boardStore.board, [...next.values()])
  retireMissingPermissions(standaloneInteractions.values(), next)
  standaloneInteractions.clear()
  for (const [id, interaction] of next) standaloneInteractions.set(id, interaction)
  regroupTimelineSegments({ deferHierarchy: true })
  rebuildCardHierarchy()
}

export function handleStandalonePermission(event: ConversationEvent): void {
  const source = boardStore.selectedSource
  if (source?.kind !== "session") return
  const props = propsOf(event)
  if (event.type === "permission.asked") {
    const interaction = permissionInteraction({ ...props, orderKey: event.orderKey }, source.directory || "")
    const existing = standaloneInteractions.get(interaction.id)
    standaloneInteractions.set(interaction.id, reusePermissionInteraction(existing, interaction))
  } else {
    const requestID = String(props.requestID || "")
    const sessionID = String(props.sessionID || "")
    if (!requestID || !sessionID) throw new Error(`${event.type} missing requestID/sessionID`)
    const existing = standaloneInteractions.get(requestID)
    if (!existing || existing.type !== "permission") return
    if (existing.sessionID !== sessionID) throw new Error(`${event.type} ${requestID} session identity conflict`)
    permissionDraft(existing, "permission").clear()
    standaloneInteractions.delete(requestID)
  }
  regroupTimelineSegments({ deferHierarchy: true })
  rebuildCardHierarchy()
}

export function handleStandaloneQuestion(event: ConversationEvent): void {
  const source = boardStore.selectedSource
  if (source?.kind !== "session") return
  const type = String(event?.type || "")
  const props = propsOf(event)
  const requestID = String(props.id || props.requestID || "")
  const sessionID = String(props.sessionID || props.session_id || "")
  if (!requestID || !sessionID) {
    throw new Error(`${type} missing requestID/sessionID`)
  }
  if (type === "question.asked") {
    const question = questionInteraction({ ...props, orderKey: event.orderKey }, source.directory || "")
    standaloneInteractions.set(requestID, reuseQuestionInteraction(standaloneInteractions.get(requestID), question))
    regroupTimelineSegments({ deferHierarchy: true })
    rebuildCardHierarchy()
    return
  }

  const resolved = resolveQuestionInteraction(
    standaloneInteractions.get(requestID),
    type,
    props,
    event.orderKey,
    source.directory || "",
  )
  standaloneInteractions.set(requestID, resolved)
  regroupTimelineSegments({ deferHierarchy: true })
  rebuildCardHierarchy()
}

// ── Board-derived projections ──

export function rebuildBoardDerivedCards(): void {
  if (projection.projectionDeferralDepth > 0) {
    projection.deferredBoardProjection = true
    return
  }
  // Agent and user messages remain owned by their real sessions. Board
  // snapshots only trigger hierarchy reconciliation for durable projections.
  batch(() => {
    const board = boardStore.board
    for (const item of board?.interactions ?? []) {
      if (item.type === "permission" && item.status !== "pending" && board?.task?.directory) {
        permissionDraft({ id: item.id, directory: board.task.directory }, "interaction").clear()
      }
    }
    regroupTimelineSegments({ deferHierarchy: true, refreshAllMetadata: true })
    rebuildCardHierarchy()
    // Drain the stats dirty queue inside the same batch as the structural
    // rewrites so collapsed bubble caches reflect the new hierarchy before
    // any subscriber observes the visible-version bump.
    flushCardStats()
    markCardTreeVisibleChanged()
  })
}

export function validateConversationBoardInteractions(
  board: Board | null,
  standaloneInteractions: (QuestionInteraction | PermissionInteraction)[] = [],
): void {
  const boardInteractions = Array.isArray(board?.interactions) ? board.interactions : []
  const seedIDs = new Set<string>()
  const seeds = [...boardInteractions, ...standaloneInteractions]
    .flatMap((interaction) => interactionToCardSeeds(interaction))
    .sort((left, right) => compareTimelineOrderKeys(left?.info?.orderKey, right?.info?.orderKey, "interaction seed"))
  for (const seed of seeds) {
    const seedID = String(seed?.info?.id || "")
    if (!seedID) throw new Error("interaction card seed missing info.id")
    if (seedIDs.has(seedID)) throw new Error(`duplicate interaction card seed ${seedID}`)
    seedIDs.add(seedID)
    requireTimelineOrderKey(seed?.info?.orderKey, `interaction card seed ${seedID}`)
  }
}
