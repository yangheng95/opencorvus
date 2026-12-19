import { createSignal } from "solid-js"
import { isManualWindowReady, pending, summarizeRsiReadiness } from "../components/settings/rsi-presentation"
import {
  rsiDockLiveStatus,
  rsiDockOpen,
  rsiProactiveBubblesEnabled,
  setRsiDockLiveStatus,
  type RsiDockSubTab,
} from "../store/rsi-dock"
import type { RsiOverviewResponse, RsiScope, triggerRsiEvolution } from "./rsi-genome"

export type RsiProactiveScenarioId =
  | "crystallize_skill"
  | "distill_expert_squad"
  | "optimize_workflow"
  | "prune_degraded_skill"

export type RsiProactiveMotif =
  | "orbit-crystal"
  | "squad-constellation"
  | "workflow-stream"
  | "prune-sweep"

export interface RsiProactiveScenarioSpec {
  id: RsiProactiveScenarioId
  motif: RsiProactiveMotif
  tone: "accent" | "ok" | "warn"
  badgeKey: string
  titleKey: string
  bodyKey: string
  primaryActionKey: string
  secondaryActionKey: string
  targetSubTab: RsiDockSubTab
  request: Pick<Parameters<typeof triggerRsiEvolution>[0], "mode" | "maxTier" | "targetModules">
}

/**
 * Declarative registry of user-perceptible work-time evolution scenarios.
 * Adding a new scenario animation only requires registering an entry here
 * plus its corresponding `.rsi-bubble-motif[data-motif="..."]` CSS motion rule.
 */
const RSI_PROACTIVE_SCENARIOS: readonly RsiProactiveScenarioSpec[] = [
  {
    id: "crystallize_skill",
    motif: "orbit-crystal",
    tone: "accent",
    badgeKey: "rsi.proactive.crystallize_skill.badge",
    titleKey: "rsi.proactive.crystallize_skill.title",
    bodyKey: "rsi.proactive.crystallize_skill.body",
    primaryActionKey: "rsi.proactive.crystallize_skill.action",
    secondaryActionKey: "rsi.proactive.open_dock",
    targetSubTab: "skills",
    request: { mode: "crystallize" },
  },
  {
    id: "distill_expert_squad",
    motif: "squad-constellation",
    tone: "accent",
    badgeKey: "rsi.proactive.distill_expert_squad.badge",
    titleKey: "rsi.proactive.distill_expert_squad.title",
    bodyKey: "rsi.proactive.distill_expert_squad.body",
    primaryActionKey: "rsi.proactive.distill_expert_squad.action",
    secondaryActionKey: "rsi.proactive.open_dock",
    targetSubTab: "expert_squads",
    request: { mode: "curate", maxTier: 4, targetModules: ["expert_squad"] },
  },
  {
    id: "optimize_workflow",
    motif: "workflow-stream",
    tone: "ok",
    badgeKey: "rsi.proactive.optimize_workflow.badge",
    titleKey: "rsi.proactive.optimize_workflow.title",
    bodyKey: "rsi.proactive.optimize_workflow.body",
    primaryActionKey: "rsi.proactive.optimize_workflow.action",
    secondaryActionKey: "rsi.proactive.open_dock",
    targetSubTab: "friction",
    request: { mode: "curate", maxTier: 2, targetModules: ["prompt", "hook", "micro_tool"] },
  },
  {
    id: "prune_degraded_skill",
    motif: "prune-sweep",
    tone: "warn",
    badgeKey: "rsi.proactive.prune_degraded_skill.badge",
    titleKey: "rsi.proactive.prune_degraded_skill.title",
    bodyKey: "rsi.proactive.prune_degraded_skill.body",
    primaryActionKey: "rsi.proactive.prune_degraded_skill.action",
    secondaryActionKey: "rsi.proactive.open_dock",
    targetSubTab: "skills",
    request: { mode: "prune" },
  },
] as const

const SCENARIO_BY_ID = new Map<RsiProactiveScenarioId, RsiProactiveScenarioSpec>(
  RSI_PROACTIVE_SCENARIOS.map((spec) => [spec.id, spec]),
)

export function proactiveScenarioSpec(id: RsiProactiveScenarioId): RsiProactiveScenarioSpec {
  return SCENARIO_BY_ID.get(id)!
}

export interface RsiProactiveOpportunity {
  id: RsiProactiveScenarioId
  signature: string
  scope: RsiScope
  scopeKey: string
  projectID: string | null
  projectDirectory: string
  metrics: {
    occurrences: number
    signals: number
    frictionCount: number
    pruneCount: number
    skillName?: string
  }
}

export function detectProactiveOpportunities(
  overview: RsiOverviewResponse,
  preferredScope: RsiScope,
  projectDirectory: string,
): RsiProactiveOpportunity[] {
  const scope: RsiScope = preferredScope === "project" && overview.project ? "project" : "global"
  const pointer = scope === "project" ? overview.project : overview.global
  if (!pointer) return []
  if (pointer.factoryMode || pointer.stagedCommit || pointer.stagedOperationID) return []
  if (overview.operations.some((op) => op.scopeKey === pointer.scopeKey && pending(op))) return []

  const readiness = pointer.triggerReadiness
  if (readiness.reason === "cooldown_active") return []
  const frictionClusters = overview.frictionClusters
  const pruneSkills = overview.skills.filter((skill) => skill.lifecycle === "prune_candidate")
  const windowReady = readiness.ready || isManualWindowReady(pointer, pruneSkills.length > 0)

  const base = {
    scope,
    scopeKey: pointer.scopeKey,
    projectID: pointer.projectID,
    projectDirectory: scope === "project" ? projectDirectory : "",
    metrics: {
      occurrences: readiness.newOccurrences,
      signals: readiness.recurringSignals,
      frictionCount: frictionClusters.length,
      pruneCount: pruneSkills.length,
      skillName: pruneSkills[0]?.skillName,
    },
  }

  const detected: RsiProactiveOpportunity[] = []

  if (pruneSkills.length > 0 && (windowReady || pointer.autoEvolveEnabled)) {
    detected.push({
      ...base,
      id: "prune_degraded_skill",
      signature: `${pointer.scopeKey}:prune:${pruneSkills.map((s) => s.skillName).sort().join(",")}`,
    })
  }

  // Historical clusters span more than the current window. Only the gateway
  // knows which distinct runs still count toward a new recommendation.
  if (!windowReady || readiness.recurringSignals < readiness.requiredSignals) return detected

  const workflowIssue = frictionClusters.some(
    (cluster) =>
      cluster.kind === "prefix_cache_regression" || (cluster.severity === "high" && cluster.occurrences > 1),
  )
  if (workflowIssue) {
    detected.push({
      ...base,
      id: "optimize_workflow",
      signature: `${pointer.scopeKey}:workflow:${frictionClusters.map((c) => `${c.fingerprint}:${c.occurrences}`).join(",")}`,
    })
  }

  if (overview.replaySources.some((source) => source.kind === "mission")) {
    detected.push({
      ...base,
      id: "distill_expert_squad",
      signature: `${pointer.scopeKey}:squad:${readiness.newOccurrences}:${readiness.recurringSignals}`,
    })
  }

  if (scope === "project") {
    detected.push({
      ...base,
      id: "crystallize_skill",
      signature: `${pointer.scopeKey}:skill:${readiness.newOccurrences}:${readiness.recurringSignals}:${frictionClusters.length}`,
    })
  }

  return detected
}

const [liveOpportunities, setLiveOpportunities] = createSignal<RsiProactiveOpportunity[]>([])
const [dismissedSignatures, setDismissedSignatures] = createSignal<Set<string>>(new Set())

export function activeProactiveOpportunity(): RsiProactiveOpportunity | null {
  if (!rsiProactiveBubblesEnabled() || rsiDockOpen()) return null
  const dismissed = dismissedSignatures()
  return liveOpportunities().find((item) => !dismissed.has(item.signature)) ?? null
}

export function liveProactiveOpportunities(): RsiProactiveOpportunity[] {
  return liveOpportunities()
}

export function syncLiveProactiveOverview(
  overview: RsiOverviewResponse | null,
  preferredScope: RsiScope,
  projectDirectory: string,
): void {
  if (!overview) {
    setLiveOpportunities([])
    setRsiDockLiveStatus({
      hasRunningOperation: false,
      hasStagedApproval: false,
      activeOpportunityCount: 0,
      updatedAt: Date.now(),
    })
    return
  }
  const scope: RsiScope = preferredScope === "project" && overview.project ? "project" : "global"
  const pointer = scope === "project" ? overview.project : overview.global
  const opportunities = detectProactiveOpportunities(overview, scope, projectDirectory)
  setLiveOpportunities(opportunities)
  const dismissed = dismissedSignatures()
  const visibleCount = opportunities.filter((item) => !dismissed.has(item.signature)).length
  const summary = pointer && summarizeRsiReadiness({ overview, pointer, scope, opportunities })
  setRsiDockLiveStatus({
    scope,
    reason: summary?.state === "ready" ? "ready" : pointer?.triggerReadiness.reason,
    hasRunningOperation: summary?.state === "running",
    hasStagedApproval: summary?.state === "staged",
    activeOpportunityCount: visibleCount,
    updatedAt: Date.now(),
  })
}

export function dismissProactiveOpportunity(opportunity: RsiProactiveOpportunity): void {
  const currentBatch = liveOpportunities()
  setDismissedSignatures((current) => {
    const next = new Set(current)
    next.add(opportunity.signature)
    // Snooze other currently queued live suggestions in the same scope batch so
    // dismissing one cue never immediately spams a second suggestion back-to-back.
    for (const item of currentBatch) {
      if (item.scopeKey === opportunity.scopeKey) next.add(item.signature)
    }
    return next
  })
  const dismissed = dismissedSignatures()
  const remaining = liveOpportunities().filter((item) => !dismissed.has(item.signature)).length
  setRsiDockLiveStatus({
    ...rsiDockLiveStatus(),
    activeOpportunityCount: remaining,
    updatedAt: Date.now(),
  })
}
