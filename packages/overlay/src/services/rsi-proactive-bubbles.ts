import { createSignal } from "solid-js"
import {
  rsiDockLiveStatus,
  rsiDockOpen,
  rsiProactiveBubblesEnabled,
  setRsiDockLiveStatus,
  type RsiDockSubTab,
} from "../store/rsi-dock"
import type { RsiOverviewResponse, RsiScope } from "./rsi-genome"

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
}

/**
 * Declarative registry of user-perceptible work-time evolution scenarios.
 * Adding a new scenario animation only requires registering an entry here
 * plus its corresponding `.rsi-bubble-motif[data-motif="..."]` CSS motion rule.
 */
export const RSI_PROACTIVE_SCENARIOS: readonly RsiProactiveScenarioSpec[] = [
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
  preview?: boolean
  metrics: {
    occurrences: number
    signals: number
    frictionCount: number
    pruneCount: number
    skillName?: string
  }
}

const PENDING_STATES = new Set(["queued", "running", "cancelling", "reconciling"])

export function detectProactiveOpportunities(
  overview: RsiOverviewResponse,
  preferredScope: RsiScope,
  projectDirectory: string,
): RsiProactiveOpportunity[] {
  const scope: RsiScope = preferredScope === "project" && overview.project ? "project" : "global"
  const pointer = scope === "project" ? overview.project : overview.global
  if (!pointer) return []
  if (pointer.factoryMode || pointer.stagedOperationID) return []
  if (overview.operations.some((op) => PENDING_STATES.has(op.state))) return []

  const readiness = pointer.triggerReadiness
  const frictionClusters = overview.frictionClusters
  const pruneSkills = overview.skills.filter((skill) => skill.lifecycle === "prune_candidate")
  const hasHighFriction = frictionClusters.some(
    (cluster) => cluster.kind === "prefix_cache_regression" || cluster.severity === "high",
  )
  const hasSkillFriction = frictionClusters.some(
    (cluster) =>
      cluster.kind === "verified_error_recovery" ||
      cluster.kind === "verifier_rejection_recovery" ||
      cluster.kind === "repeat_execution" ||
      cluster.kind === "post_edit_correction" ||
      cluster.kind === "user_rewind" ||
      cluster.kind === "skill_contract_failure",
  )
  const windowReady =
    readiness.reason === "ready" ||
    (readiness.newOccurrences >= readiness.requiredOccurrences &&
      readiness.recurringSignals >= readiness.requiredSignals)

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

  if (pruneSkills.length > 0) {
    detected.push({
      ...base,
      id: "prune_degraded_skill",
      signature: `${pointer.scopeKey}:prune:${pruneSkills.map((s) => s.skillName).sort().join(",")}`,
    })
  }

  if (scope === "project" && (hasSkillFriction || readiness.recurringSignals >= readiness.requiredSignals)) {
    detected.push({
      ...base,
      id: "crystallize_skill",
      signature: `${pointer.scopeKey}:skill:${readiness.newOccurrences}:${readiness.recurringSignals}:${frictionClusters.length}`,
    })
  }

  if (windowReady && (overview.expertSquads.length === 0 || frictionClusters.length >= 2)) {
    detected.push({
      ...base,
      id: "distill_expert_squad",
      signature: `${pointer.scopeKey}:squad:${readiness.newOccurrences}:${readiness.recurringSignals}:${overview.expertSquads.length}`,
    })
  }

  if (hasHighFriction || frictionClusters.length >= 2) {
    detected.push({
      ...base,
      id: "optimize_workflow",
      signature: `${pointer.scopeKey}:workflow:${frictionClusters.map((c) => `${c.kind}:${c.occurrences}`).join(",")}`,
    })
  }

  return detected
}

const [liveOpportunities, setLiveOpportunities] = createSignal<RsiProactiveOpportunity[]>([])
const [previewOpportunity, setPreviewOpportunity] = createSignal<RsiProactiveOpportunity | null>(null)
const [dismissedSignatures, setDismissedSignatures] = createSignal<Set<string>>(new Set())

export function activeProactiveOpportunity(): RsiProactiveOpportunity | null {
  const preview = previewOpportunity()
  if (preview) return preview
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
  setRsiDockLiveStatus({
    scope,
    reason: pointer?.triggerReadiness.reason,
    hasRunningOperation: overview.operations.some((op) => PENDING_STATES.has(op.state)),
    hasStagedApproval: Boolean(pointer?.stagedOperationID),
    activeOpportunityCount: visibleCount,
    updatedAt: Date.now(),
  })
}

export function triggerProactivePreview(
  id: RsiProactiveScenarioId,
  options?: { scope?: RsiScope; projectDirectory?: string },
): void {
  const scope: RsiScope = options?.scope ?? (options?.projectDirectory ? "project" : "global")
  const dir = scope === "project" ? (options?.projectDirectory ?? "") : ""
  setPreviewOpportunity({
    id,
    signature: `preview:${id}:${Date.now()}`,
    scope,
    scopeKey: scope === "project" ? "preview:project" : "global",
    projectID: null,
    projectDirectory: dir,
    preview: true,
    metrics: {
      occurrences: 15,
      signals: 4,
      frictionCount: 3,
      pruneCount: 1,
      skillName: "legacy-helper",
    },
  })
}

export function dismissProactiveOpportunity(opportunity: RsiProactiveOpportunity): void {
  if (opportunity.preview) {
    setPreviewOpportunity((current) => (current?.signature === opportunity.signature ? null : current))
    return
  }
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
