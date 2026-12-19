import type {
  RsiEvolveResponse,
  RsiFrictionCluster,
  RsiGenerationItem,
  RsiOverviewResponse,
  RsiPointerSummary,
  RsiScope,
} from "../../services/rsi-genome"
import type { RsiProactiveOpportunity } from "../../services/rsi-proactive-bubbles"
import type { RsiDockSubTab } from "../../store/rsi-dock"

export type RsiPanelTab = "insights" | "capabilities" | "history" | "settings"

export type RsiPanelDisclosureTarget = "lineage" | "operations" | "logs" | "assets"

export interface RsiPanelRoute {
  tab: RsiPanelTab
  disclosure?: RsiPanelDisclosureTarget
}

export type RsiReadinessState =
  | "staged"
  | "running"
  | "locked"
  | "paused"
  | "ready"
  | "cooling"
  | "collecting"

export type RsiEvolutionReason =
  | { kind: "prune_skills"; count: number; sampleName: string }
  | {
      kind: "friction_clusters"
      count: number
      topKind: RsiFrictionCluster["kind"]
      topOccurrences: number
    }
  | { kind: "crystallize_skill"; signals: number }
  | { kind: "distill_squad"; runs: number }
  | { kind: "window_ready"; runs: number; days: number }
  | { kind: "need_more_runs"; remaining: number; current: number; required: number }
  | { kind: "waiting_window"; nextEligibleAt: number | null }
  | { kind: "no_recurring_signal" }
  | { kind: "need_more_projects"; remaining: number; current: number; required: number }
  | { kind: "cooldown"; nextEligibleAt: number | null }

export interface RsiReadinessSummary {
  state: RsiReadinessState
  reasons: RsiEvolutionReason[]
  stagedGeneration: RsiGenerationItem | null
  activeOperation: RsiEvolveResponse | null
  canTriggerDirectly: boolean
  primaryAction: "approve" | "cancel" | "curate" | "none"
}

const PENDING_STATES = new Set<RsiEvolveResponse["state"]>(["queued", "running", "cancelling", "reconciling"])

export function resolvePanelTab(subTab?: RsiDockSubTab, hasAssetPath = false): RsiPanelRoute {
  if (hasAssetPath || subTab === "assets") return { tab: "settings", disclosure: "assets" }
  switch (subTab) {
    case "friction":
      return { tab: "insights" }
    case "skills":
    case "expert_squads":
      return { tab: "capabilities" }
    case "generations":
      return { tab: "history" }
    case "operations":
      return { tab: "history", disclosure: "operations" }
    case "logs":
      return { tab: "history", disclosure: "logs" }
    default:
      return { tab: "insights" }
  }
}

export function summarizeRsiReadiness(input: {
  overview: RsiOverviewResponse
  pointer: RsiPointerSummary
  scope: RsiScope
  opportunities: readonly RsiProactiveOpportunity[]
}): RsiReadinessSummary {
  const { overview, pointer, scope, opportunities } = input
  const activeOperation = overview.operations.find((op) => PENDING_STATES.has(op.state)) ?? null
  const stagedGeneration = pointer.stagedCommit
    ? (overview.recentGenerations.find((gen) => gen.commitSha === pointer.stagedCommit) ?? null)
    : null

  if (pointer.stagedCommit) {
    return {
      state: "staged",
      reasons: [],
      stagedGeneration,
      activeOperation,
      canTriggerDirectly: false,
      primaryAction: "approve",
    }
  }

  if (activeOperation) {
    return {
      state: "running",
      reasons: [],
      stagedGeneration: null,
      activeOperation,
      canTriggerDirectly: false,
      primaryAction: activeOperation.state === "running" || activeOperation.state === "queued" ? "cancel" : "none",
    }
  }

  if (pointer.factoryMode) {
    return {
      state: "locked",
      reasons: [],
      stagedGeneration: null,
      activeOperation: null,
      canTriggerDirectly: false,
      primaryAction: "none",
    }
  }

  if (!pointer.autoEvolveEnabled) {
    return {
      state: "paused",
      reasons: [],
      stagedGeneration: null,
      activeOperation: null,
      canTriggerDirectly: true,
      primaryAction: "curate",
    }
  }

  const readiness = pointer.triggerReadiness
  if (!readiness.ready) return waitingSummary(readiness)

  const pruneSkills = overview.skills.filter((skill) => skill.lifecycle === "prune_candidate")
  const sortedFriction = [...overview.frictionClusters].sort((a, b) => {
    const rank = (s: RsiFrictionCluster["severity"]) => (s === "high" ? 3 : s === "medium" ? 2 : 1)
    return rank(b.severity) - rank(a.severity) || b.occurrences - a.occurrences
  })
  const opportunityIds = new Set(
    opportunities.filter((item) => item.scopeKey === pointer.scopeKey).map((item) => item.id),
  )

  const readyReasons: RsiEvolutionReason[] = []
  if (pruneSkills.length > 0) {
    readyReasons.push({
      kind: "prune_skills",
      count: pruneSkills.length,
      sampleName: pruneSkills[0]!.skillName,
    })
  }
  if (sortedFriction.length > 0) {
    const top = sortedFriction[0]!
    readyReasons.push({
      kind: "friction_clusters",
      count: sortedFriction.length,
      topKind: top.kind,
      topOccurrences: top.occurrences,
    })
  }
  if (scope === "project" && opportunityIds.has("crystallize_skill")) {
    readyReasons.push({
      kind: "crystallize_skill",
      signals: readiness.recurringSignals,
    })
  }
  if (opportunityIds.has("distill_expert_squad")) {
    readyReasons.push({
      kind: "distill_squad",
      runs: readiness.newOccurrences,
    })
  }
  readyReasons.push({
    kind: "window_ready",
    runs: readiness.newOccurrences,
    days: readiness.activeDays,
  })
  return {
    state: "ready",
    reasons: readyReasons.slice(0, 3),
    stagedGeneration: null,
    activeOperation: null,
    canTriggerDirectly: true,
    primaryAction: "curate",
  }
}

function waitingSummary(readiness: RsiPointerSummary["triggerReadiness"]): RsiReadinessSummary {
  if (readiness.reason === "cooldown_active") {
    return {
      state: "cooling",
      reasons: [{ kind: "cooldown", nextEligibleAt: readiness.nextEligibleAt }],
      stagedGeneration: null,
      activeOperation: null,
      canTriggerDirectly: true,
      primaryAction: "curate",
    }
  }

  const waitingReasons: RsiEvolutionReason[] = []
  switch (readiness.reason) {
    case "insufficient_occurrences": {
      const remaining = Math.max(1, readiness.requiredOccurrences - readiness.newOccurrences)
      waitingReasons.push({
        kind: "need_more_runs",
        remaining,
        current: readiness.newOccurrences,
        required: readiness.requiredOccurrences,
      })
      break
    }
    case "insufficient_signal_confidence": {
      waitingReasons.push({ kind: "no_recurring_signal" })
      break
    }
    case "insufficient_cross_project_clusters": {
      const remaining = Math.max(1, readiness.requiredProjects - readiness.qualifyingProjects)
      waitingReasons.push({
        kind: "need_more_projects",
        remaining,
        current: readiness.qualifyingProjects,
        required: readiness.requiredProjects,
      })
      break
    }
    case "window_accumulating":
    default: {
      waitingReasons.push({ kind: "waiting_window", nextEligibleAt: readiness.nextEligibleAt })
      if (readiness.newOccurrences < readiness.requiredOccurrences) {
        waitingReasons.push({
          kind: "need_more_runs",
          remaining: Math.max(1, readiness.requiredOccurrences - readiness.newOccurrences),
          current: readiness.newOccurrences,
          required: readiness.requiredOccurrences,
        })
      }
      break
    }
  }

  return {
    state: "collecting",
    reasons: waitingReasons.slice(0, 3),
    stagedGeneration: null,
    activeOperation: null,
    canTriggerDirectly: true,
    primaryAction: "curate",
  }
}
