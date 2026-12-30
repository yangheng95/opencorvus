import { formatLocalizedSessionTitle } from "../../utils/session-title"
import type {
  RsiConversationSummary,
  RsiEvolveResponse,
  RsiFrictionCluster,
  RsiGenerationItem,
  RsiOverviewResponse,
  RsiPointerSummary,
  RsiScope,
  RsiSkillItem,
} from "../../services/rsi-genome"
import type { RsiProactiveOpportunity, RsiDockSubTab } from "../../store/rsi-dock"

type RsiMainSection = "insights" | "capabilities" | "history"
type RsiDevToolSection = "assets" | "operations" | "logs"

type RsiDockRoute =
  | { view: "main"; section?: RsiMainSection }
  | { view: "settings"; devTool: RsiDevToolSection }

type RsiReadinessState =
  | "staged"
  | "running"
  | "locked"
  | "ready"
  | "cooling"
  | "collecting"

type RsiPrimaryAction = "approve" | "evolve" | "open_conversation" | "check" | "none"

type RsiSkillPrimaryAction = "promote_global" | "archive"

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

interface RsiReadinessSummary {
  autoEvolveEnabled: boolean
  replayIsolation: RsiOverviewResponse["replayIsolation"]
  state: RsiReadinessState
  reasons: RsiEvolutionReason[]
  stagedGeneration: RsiGenerationItem | null
  activeOperation: RsiEvolveResponse | null
  primaryAction: RsiPrimaryAction
}

type RsiQualificationSourceLabelInput = Pick<
  RsiOverviewResponse["replaySources"][number],
  "kind" | "title" | "agent" | "time" | "requestExcerpt"
>

export interface RsiQualificationSourceOptionPresentation {
  label: string
  description: string
  title: string
}

function qualificationSourceHeadlineAndDescription(
  source: RsiQualificationSourceLabelInput,
  kindLabel: string,
  locale: string,
): { headline: string; description: string } {
  const rawTitle = source.title.trim()
  const title = source.kind === "session" ? formatLocalizedSessionTitle(rawTitle) : rawTitle
  const excerpt = source.requestExcerpt?.trim()
  const distinctExcerpt =
    excerpt && excerpt.toLowerCase() !== rawTitle.toLowerCase() && excerpt.toLowerCase() !== title.toLowerCase()
      ? excerpt
      : undefined
  const headline = distinctExcerpt ?? title
  const metaParts = [new Date(source.time).toLocaleString(locale), kindLabel]
  if (distinctExcerpt && title) metaParts.push(title)
  metaParts.push(source.agent)
  return {
    headline,
    description: metaParts.join(" · "),
  }
}

export function formatRsiQualificationSourceLabel(
  source: RsiQualificationSourceLabelInput,
  kindLabel: string,
  locale: string,
  discriminator?: string,
): string {
  const { headline, description } = qualificationSourceHeadlineAndDescription(source, kindLabel, locale)
  const label = discriminator ? `#${discriminator} · ${headline}` : headline
  return `${label} · ${description}`
}

function stableTurnDiscriminator(
  source: Pick<RsiOverviewResponse["replaySources"][number], "delivery" | "occurrenceID">,
  peers: ReadonlyArray<Pick<RsiOverviewResponse["replaySources"][number], "delivery" | "occurrenceID">>,
): string {
  const token = (item: Pick<RsiOverviewResponse["replaySources"][number], "delivery" | "occurrenceID">) =>
    item.delivery.trim() || item.occurrenceID.trim()
  const own = token(source)
  for (let len = 6; len <= own.length; len += 2) {
    const suffix = own.slice(-len)
    if (peers.filter((peer) => token(peer).endsWith(suffix)).length === 1) return suffix
  }
  return own
}

export function formatRsiQualificationSourceOptions(
  sources: ReadonlyArray<
    Pick<
      RsiOverviewResponse["replaySources"][number],
      "occurrenceID" | "delivery" | "kind" | "title" | "agent" | "time" | "requestExcerpt"
    >
  >,
  kindLabels: Record<RsiOverviewResponse["replaySources"][number]["kind"], string>,
  locale: string,
): Map<string, RsiQualificationSourceOptionPresentation> {
  const headlineGroups = new Map<string, typeof sources[number][]>()
  const baseByID = new Map<string, { headline: string; description: string }>()
  for (const source of sources) {
    const base = qualificationSourceHeadlineAndDescription(source, kindLabels[source.kind], locale)
    baseByID.set(source.occurrenceID, base)
    const key = base.headline.toLowerCase()
    const bucket = headlineGroups.get(key)
    if (bucket) bucket.push(source)
    else headlineGroups.set(key, [source])
  }
  const options = new Map<string, RsiQualificationSourceOptionPresentation>()
  for (const source of sources) {
    const base = baseByID.get(source.occurrenceID)!
    const peers = headlineGroups.get(base.headline.toLowerCase())!
    const label =
      peers.length > 1
        ? `#${stableTurnDiscriminator(source, peers)} · ${base.headline}`
        : base.headline
    options.set(source.occurrenceID, {
      label,
      description: base.description,
      title: `${label} · ${base.description}`,
    })
  }
  return options
}

export function formatRsiQualificationSourceLabels(
  sources: ReadonlyArray<
    Pick<
      RsiOverviewResponse["replaySources"][number],
      "occurrenceID" | "delivery" | "kind" | "title" | "agent" | "time" | "requestExcerpt"
    >
  >,
  kindLabels: Record<RsiOverviewResponse["replaySources"][number]["kind"], string>,
  locale: string,
): Map<string, string> {
  const options = formatRsiQualificationSourceOptions(sources, kindLabels, locale)
  const labels = new Map<string, string>()
  for (const [id, option] of options) labels.set(id, option.title)
  return labels
}

interface RsiChangedAssetDescriptor {
  kind: "prompt" | "skill" | "expert_squad" | "micro_tool" | "hook" | "meta"
  key: string
  action: "added" | "modified" | "deleted"
}

const RSI_ASSET_KINDS = new Set<RsiChangedAssetDescriptor["kind"]>([
  "prompt",
  "skill",
  "expert_squad",
  "micro_tool",
  "hook",
  "meta",
])
const RSI_ASSET_ACTIONS = new Set<RsiChangedAssetDescriptor["action"]>(["added", "modified", "deleted"])

export function parseRsiChangedAssets(value: unknown): RsiChangedAssetDescriptor[] {
  if (!Array.isArray(value)) return []
  const items: RsiChangedAssetDescriptor[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as { kind?: unknown; key?: unknown; action?: unknown }
    if (
      typeof rec.kind === "string" &&
      RSI_ASSET_KINDS.has(rec.kind as RsiChangedAssetDescriptor["kind"]) &&
      typeof rec.key === "string" &&
      rec.key.trim().length > 0 &&
      typeof rec.action === "string" &&
      RSI_ASSET_ACTIONS.has(rec.action as RsiChangedAssetDescriptor["action"])
    ) {
      items.push({
        kind: rec.kind as RsiChangedAssetDescriptor["kind"],
        key: rec.key,
        action: rec.action as RsiChangedAssetDescriptor["action"],
      })
    }
  }
  return items
}

function formatRsiChangedAssetsSummary(
  changedAssets: readonly RsiChangedAssetDescriptor[],
  translate?: (key: string) => string,
): string {
  const grouped = new Map<RsiChangedAssetDescriptor["kind"], string[]>()
  for (const item of changedAssets) {
    const list = grouped.get(item.kind) ?? []
    const actionText = translate ? translate(`rsi.assets.action_${item.action}`) : item.action
    list.push(`${actionText} ${item.key}`)
    grouped.set(item.kind, list)
  }
  return [...grouped.entries()]
    .map(([kind, items]) => {
      const label = translate ? translate(`rsi.module.${kind}`) : kind
      const suffix = items.length > 4 ? ` (+${items.length - 4})` : ""
      return `[${label}] ${items.slice(0, 4).join(", ")}${suffix}`
    })
    .join(" | ")
}

export function formatRsiOutcomeNotes(
  input: {
    title?: string
    hypothesis?: string
    versionNotes?: string
    notesSource?: string
    changedAssets?: readonly RsiChangedAssetDescriptor[]
  },
  translate: (key: string) => string,
): string {
  const title = (input.title ?? "").trim()
  const hypothesis = (input.hypothesis ?? "").trim()
  const raw = (input.versionNotes ?? "").trim()
  const changed = input.changedAssets ?? []
  const localizedSummary = changed.length > 0 ? formatRsiChangedAssetsSummary(changed, translate) : ""
  if (input.notesSource === "explicit") {
    return raw
  }
  if (input.notesSource === "generated") {
    const distinctLead = hypothesis && hypothesis !== title ? hypothesis : ""
    return [distinctLead, localizedSummary].filter(Boolean).join("\n")
  }
  if (!raw) return localizedSummary
  const rawSummary = changed.length > 0 ? formatRsiChangedAssetsSummary(changed) : ""
  const base = hypothesis || title
  const expectedGenerated = rawSummary ? (base ? `${base}\n${rawSummary}` : rawSummary) : base
  if (raw === expectedGenerated) {
    const distinctLead = base && base !== title ? base : ""
    return [distinctLead, localizedSummary].filter(Boolean).join("\n")
  }
  if (rawSummary && raw === rawSummary) {
    return localizedSummary
  }
  if (rawSummary && raw.endsWith(`\n${rawSummary}`)) {
    const lead = raw.slice(0, -(`\n${rawSummary}`).length).trim()
    const distinctLead = lead && lead !== title ? lead : ""
    return [distinctLead, localizedSummary].filter(Boolean).join("\n")
  }
  return raw === title ? "" : raw
}

const PENDING_STATES = new Set<RsiEvolveResponse["state"]>(["queued", "running", "cancelling", "reconciling"])
export const pending = (op: RsiEvolveResponse) => PENDING_STATES.has(op.state)

export function resolveDockTarget(subTab?: RsiDockSubTab, hasAssetPath = false): RsiDockRoute {
  if (hasAssetPath || subTab === "assets") return { view: "settings", devTool: "assets" }
  switch (subTab) {
    case "friction":
      return { view: "main", section: "insights" }
    case "skills":
    case "expert_squads":
      return { view: "main", section: "capabilities" }
    case "generations":
      return { view: "main", section: "history" }
    case "operations":
      return { view: "settings", devTool: "operations" }
    case "logs":
      return { view: "settings", devTool: "logs" }
    default:
      return { view: "main" }
  }
}

export function recommendedSkillAction(skill: Pick<RsiSkillItem, "scope" | "lifecycle">): RsiSkillPrimaryAction {
  if (skill.scope === "project" && skill.lifecycle === "candidate_global") return "promote_global"
  return "archive"
}

export function findConversationForGeneration(
  gen: Pick<RsiGenerationItem, "commitSha" | "activationID">,
  conversations: readonly RsiConversationSummary[],
): RsiConversationSummary | undefined {
  return (
    conversations.find((item) => gen.activationID !== null && item.activationID === gen.activationID) ??
    conversations.find((item) => item.commitSha === gen.commitSha)
  )
}

// Manual mode masks the patrol verdict, but the Gateway still supplies the window measurements.
function windowReason(pointer: RsiPointerSummary, hasPruneCandidate: boolean, now: number) {
  const tr = pointer.triggerReadiness
  if (tr.ready) return "ready"
  if (tr.reason !== "auto_evolve_disabled") return tr.reason
  if (tr.nextEligibleAt !== null && tr.nextEligibleAt > now)
    return tr.newOccurrences === 0 ? "cooldown_active" : "window_accumulating"
  if (tr.activeDays < tr.requiredActiveDays || tr.windowElapsedHours < tr.windowRequiredHours)
    return "window_accumulating"
  if (tr.newOccurrences < tr.requiredOccurrences) return "insufficient_occurrences"
  if (pointer.scope === "global" && tr.qualifyingProjects < tr.requiredProjects)
    return "insufficient_cross_project_clusters"
  if (!hasPruneCandidate && (tr.freshSignals < 1 || tr.recurringSignals < tr.requiredSignals))
    return "insufficient_signal_confidence"
  return "ready"
}

export function isRsiEvaluationModelMissing(input: {
  configLoaded: boolean
  configuredModel?: unknown
}): boolean {
  return input.configLoaded && !(typeof input.configuredModel === "string" && input.configuredModel.trim().length > 0)
}

export function isManualWindowReady(pointer: RsiPointerSummary, hasPruneCandidate = false, now = Date.now()): boolean {
  if (pointer.factoryMode || pointer.stagedCommit || pointer.stagedOperationID) return false
  const tr = pointer.triggerReadiness
  return tr.ready || (tr.reason === "auto_evolve_disabled" && windowReason(pointer, hasPruneCandidate, now) === "ready")
}

export function summarizeRsiReadiness(input: {
  overview: RsiOverviewResponse
  pointer: RsiPointerSummary
  scope: RsiScope
  opportunities: readonly RsiProactiveOpportunity[]
}): RsiReadinessSummary {
  const { overview, pointer, scope, opportunities } = input
  const activeOperation = overview.operations.find((op) => op.scopeKey === pointer.scopeKey && pending(op)) ?? null
  const stagedGeneration = pointer.stagedCommit
    ? (overview.recentGenerations.find((gen) => gen.commitSha === pointer.stagedCommit) ?? null)
    : null
  const base = {
    autoEvolveEnabled: pointer.autoEvolveEnabled,
    replayIsolation: overview.replayIsolation,
    stagedGeneration,
    activeOperation,
    reasons: [],
  }
  const readiness = pointer.triggerReadiness
  if (pointer.stagedCommit || pointer.stagedOperationID) return { ...base, state: "staged", primaryAction: "approve" }
  if (activeOperation || readiness.reason === "operation_in_flight")
    return { ...base, state: "running", primaryAction: "open_conversation" }
  if (pointer.factoryMode) return { ...base, state: "locked", primaryAction: "none" }

  const pruneSkills = overview.skills.filter((skill) => skill.lifecycle === "prune_candidate")
  const now = Date.now()
  const reason = windowReason(pointer, pruneSkills.length > 0, now)
  if (reason === "cooldown_active") {
    return {
      ...base,
      state: "cooling",
      reasons: [{ kind: "cooldown", nextEligibleAt: readiness.nextEligibleAt }],
      primaryAction: "check",
    }
  }

  const sortedFriction = [...overview.frictionClusters].sort((a, b) => {
    const rank = (s: RsiFrictionCluster["severity"]) => (s === "high" ? 3 : s === "medium" ? 2 : 1)
    return rank(b.severity) - rank(a.severity) || b.occurrences - a.occurrences
  })
  const opportunityIds = new Set(opportunities.filter((item) => item.scopeKey === pointer.scopeKey).map((item) => item.id))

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
  if (reason === "ready") {
    readyReasons.push({
      kind: "window_ready",
      runs: readiness.newOccurrences,
      days: readiness.activeDays,
    })
  }

  if (reason === "ready" || (opportunityIds.size > 0 && readyReasons.length > 0)) {
    return { ...base, state: "ready", reasons: readyReasons.slice(0, 3), primaryAction: "evolve" }
  }

  const waitingReasons: RsiEvolutionReason[] = []
  switch (reason) {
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
      const until = readiness.nextEligibleAt
      waitingReasons.push({ kind: "waiting_window", nextEligibleAt: until && until > now ? until : null })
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

  return { ...base, state: "collecting", reasons: waitingReasons.slice(0, 3), primaryAction: "check" }
}
