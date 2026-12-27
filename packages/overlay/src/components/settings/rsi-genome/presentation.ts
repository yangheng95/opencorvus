import {
  type RsiAssetFileEntry,
  type RsiAssetKind,
  type RsiAuditAction,
  type RsiAuditLogItem,
  type RsiEvolveOutcome,
  type RsiFrictionCluster,
  type RsiGenerationItem,
  type RsiSkillLifecycle,
  type RsiTier,
} from "../../../services/rsi-genome"
import { formatTimestamp, reasonLabel } from "../rsi-control"
import { type RsiEvolutionReason } from "../rsi-presentation"
import { localeTag, t, tc } from "../../../utils/i18n"
import { type BadgeTone } from "../../ui/Badge"

export function moduleLabel(kind: RsiAssetKind): string {
  switch (kind) {
    case "prompt":
      return t("rsi.module.prompt")
    case "skill":
      return t("rsi.module.skill")
    case "expert_squad":
      return t("rsi.module.expert_squad")
    case "micro_tool":
      return t("rsi.module.micro_tool")
    case "hook":
      return t("rsi.module.hook")
    case "meta":
      return t("rsi.module.meta")
  }
}

export function assetChangeActionLabel(action: "added" | "modified" | "deleted"): string {
  switch (action) {
    case "added":
      return t("rsi.assets.action_added")
    case "modified":
      return t("rsi.assets.action_modified")
    case "deleted":
      return t("rsi.assets.action_deleted")
  }
}

function buildGeneratedModuleSummary(
  changedAssets: readonly { kind: RsiAssetKind; key: string; action: "added" | "modified" | "deleted" }[],
  localized: boolean,
): string {
  const grouped = new Map<RsiAssetKind, string[]>()
  for (const item of changedAssets) {
    const list = grouped.get(item.kind) ?? []
    list.push(localized ? `${assetChangeActionLabel(item.action)} ${item.key}` : `${item.action} ${item.key}`)
    grouped.set(item.kind, list)
  }
  return [...grouped.entries()]
    .map(([kind, items]) => {
      const label = localized ? moduleLabel(kind) : kind
      const suffix = items.length > 4 ? ` (+${items.length - 4})` : ""
      return `[${label}] ${items.slice(0, 4).join(", ")}${suffix}`
    })
    .join(" | ")
}

export function formatGenerationNotes(
  gen: Pick<RsiGenerationItem, "title" | "hypothesis" | "versionNotes" | "changedAssets">,
): string {
  const raw = (gen.versionNotes || gen.hypothesis || "").trim()
  if (!raw) return ""
  const changed = gen.changedAssets ?? []
  if (changed.length === 0) return raw
  const generatedRaw = buildGeneratedModuleSummary(changed, false)
  if (!generatedRaw) return raw
  const generatedLocalized = buildGeneratedModuleSummary(changed, true)
  if (raw === generatedRaw) return generatedLocalized
  const suffix = `\n${generatedRaw}`
  if (raw.endsWith(suffix)) {
    return `${raw.slice(0, -generatedRaw.length)}${generatedLocalized}`
  }
  return raw
}

export function auditActionLabel(action: RsiAuditAction): string {
  switch (action) {
    case "evolution_cycle":
      return t("rsi.logs.action.evolution_cycle")
    case "skill_crystallize":
      return t("rsi.logs.action.skill_crystallize")
    case "ablation_prune":
      return t("rsi.logs.action.ablation_prune")
    case "generation_commit":
      return t("rsi.logs.action.generation_commit")
    case "generation_promote":
      return t("rsi.logs.action.generation_promote")
    case "generation_rollback":
      return t("rsi.logs.action.generation_rollback")
    case "circuit_breaker_rollback":
      return t("rsi.logs.action.circuit_breaker_rollback")
    case "policy_update":
      return t("rsi.logs.action.policy_update")
    case "asset_edit":
      return t("rsi.logs.action.asset_edit")
    case "skill_action":
      return t("rsi.logs.action.skill_action")
    case "daemon_maintenance":
      return t("rsi.logs.action.daemon_maintenance")
  }
}

const RAW_OPERATION_ENUM_TITLES = new Set([
  "policy",
  "evolve",
  "promote",
  "rollback",
  "revert",
  "approve",
  "cancel",
  "edit_asset",
  "skill_action",
  "budget_resolve",
  "observe",
  "import",
])

export function auditEntryHeading(entry: Pick<RsiAuditLogItem, "action" | "title">): string {
  const trimmed = entry.title.trim()
  if (
    !trimmed ||
    RAW_OPERATION_ENUM_TITLES.has(trimmed.toLowerCase()) ||
    trimmed === entry.action ||
    entry.action === "daemon_maintenance" ||
    /^gateway window curation:/i.test(trimmed)
  ) {
    return auditActionLabel(entry.action)
  }
  return trimmed
}

export function auditEntrySummary(entry: Pick<RsiAuditLogItem, "action" | "status" | "summary" | "details">): string {
  const direct = reasonLabel(entry.summary)
  if (direct) return direct
  const detailReason =
    typeof entry.details?.reasonCode === "string"
      ? entry.details.reasonCode
      : typeof entry.details?.reason === "string"
        ? entry.details.reason
        : undefined
  if (detailReason) {
    const localized = reasonLabel(detailReason)
    if (localized) return localized
  }
  if (entry.action === "daemon_maintenance" || /^curated\s+\d+\s+runtime occurrences/i.test(entry.summary)) {
    if (/no qualified development evidence|no evolution needed/i.test(entry.summary)) {
      return reasonLabel("curated_no_qualified_evidence") ?? t("rsi.reason.curatedNoEvidence")
    }
    if (/exceeded.*budget|truncated/i.test(entry.summary)) {
      return reasonLabel("curated_evidence_truncated") ?? t("rsi.reason.curatedEvidenceTruncated")
    }
    if (/evolution.*requested|queued.*evolution/i.test(entry.summary)) {
      return reasonLabel("evolution_requested") ?? t("rsi.reason.evolutionRequested")
    }
    if (entry.status === "noop") {
      return reasonLabel("curated_noop") ?? t("rsi.reason.curatedNoop")
    }
  }
  return entry.summary
}

export function auditActorLabel(actor: RsiAuditLogItem["actor"]): string {
  switch (actor) {
    case "user":
      return t("rsi.logs.actor.user")
    case "daemon":
      return t("rsi.logs.actor.daemon")
    case "fast_loop":
      return t("rsi.logs.actor.fast_loop")
    case "circuit_breaker":
      return t("rsi.logs.actor.circuit_breaker")
    case "system":
      return t("rsi.logs.actor.system")
  }
}

export function auditStatusLabel(status: RsiAuditLogItem["status"]): string {
  switch (status) {
    case "ok":
      return t("rsi.logs.status.ok")
    case "staged":
      return t("rsi.logs.status.staged")
    case "noop":
      return t("rsi.logs.status.noop")
    case "rejected":
      return t("rsi.logs.status.rejected")
    case "error":
      return t("rsi.logs.status.error")
  }
}

export function shortSha(value: string): string {
  if (!value || value === "factory") return t("rsi.commit_factory")
  return value.slice(0, 8)
}

export function formatBytes(bytes: number): string {
  const locale = localeTag()
  if (bytes < 1024) return `${bytes.toLocaleString(locale)} B`
  return `${(bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KB`
}

export function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "-"
  return `${(rate * 100).toLocaleString(localeTag(), { maximumFractionDigits: 0 })}%`
}

export function tierLabel(tier: RsiTier): string {
  switch (tier) {
    case 1:
      return t("rsi.tier.t1")
    case 2:
      return t("rsi.tier.t2")
    case 3:
      return t("rsi.tier.t3")
    case 4:
      return t("rsi.tier.t4")
  }
}

export function lifecycleTone(lifecycle: RsiSkillLifecycle): BadgeTone {
  switch (lifecycle) {
    case "active":
      return "ok"
    case "candidate_global":
      return "accent"
    case "experimental":
      return "neutral"
    case "prune_candidate":
      return "warn"
    case "archived":
      return "bad"
  }
}

export function lifecycleLabel(lifecycle: RsiSkillLifecycle): string {
  switch (lifecycle) {
    case "experimental":
      return t("rsi.skill.lifecycle.experimental")
    case "active":
      return t("rsi.skill.lifecycle.active")
    case "candidate_global":
      return t("rsi.skill.lifecycle.candidate_global")
    case "prune_candidate":
      return t("rsi.skill.lifecycle.prune_candidate")
    case "archived":
      return t("rsi.skill.lifecycle.archived")
  }
}

export function originLabel(origin: RsiGenerationItem["origin"]): string {
  switch (origin) {
    case "seed":
      return t("rsi.origin.bootstrap")
    case "fast_compile":
      return t("rsi.origin.skill_crystallizer")
    case "slow_evolve":
      return t("rsi.origin.sleep_time")
    case "ablation_prune":
      return t("rsi.origin.ablation_pruner")
    case "manual":
      return t("rsi.origin.manual")
    case "rollback":
      return t("rsi.origin.rollback")
  }
}

export function generationStatusTone(status: RsiGenerationItem["status"]): BadgeTone {
  switch (status) {
    case "active":
      return "ok"
    case "experimental":
      return "accent"
    case "staged_l2":
      return "warn"
    case "rolled_back":
    case "pruned":
      return "neutral"
    case "rejected":
      return "bad"
  }
}

export function generationStatusLabel(status: RsiGenerationItem["status"]): string {
  switch (status) {
    case "experimental":
      return t("rsi.generation.status.candidate")
    case "staged_l2":
      return t("rsi.generation.status.staged_l2")
    case "active":
      return t("rsi.generation.status.promoted")
    case "rejected":
      return t("rsi.generation.status.rejected")
    case "rolled_back":
      return t("rsi.generation.status.rolled_back")
    case "pruned":
      return t("rsi.generation.status.pruned")
  }
}

export function assetSourceLabel(source: RsiAssetFileEntry["effectiveSource"]): string {
  switch (source) {
    case "factory":
      return t("rsi.source.factory")
    case "global":
      return t("rsi.source.global")
    case "model_slice":
      return t("rsi.source.model_slice")
    case "project":
      return t("rsi.source.project")
  }
}

export function frictionKindLabel(kind: RsiFrictionCluster["kind"]): string {
  return t(`rsi.friction.kind.${kind}`)
}

export function frictionSeverityLabel(severity: RsiFrictionCluster["severity"]): string {
  switch (severity) {
    case "high":
      return t("rsi.friction.severity.high")
    case "medium":
      return t("rsi.friction.severity.medium")
    case "low":
      return t("rsi.friction.severity.low")
  }
}

export function operationBadgeTone(state: RsiEvolveOutcome): BadgeTone {
  switch (state) {
    case "activated":
    case "promoted":
    case "done":
      return "ok"
    case "staged":
    case "conflict":
    case "reconciling":
      return "warn"
    case "failed":
    case "rejected":
      return "bad"
    case "running":
    case "queued":
    case "cancelling":
      return "accent"
    default:
      return "neutral"
  }
}

export function revealSection(heading: HTMLElement) {
  queueMicrotask(() => {
    if (heading.isConnected) heading.scrollIntoView({ block: "start" })
  })
}

export function renderReasonText(reason: RsiEvolutionReason): string {
  const locale = localeTag()
  switch (reason.kind) {
    case "prune_skills":
      return tc("rsi.why.prune_skills", reason.count, {
        count: reason.count.toLocaleString(locale),
        name: reason.sampleName,
      })
    case "friction_clusters":
      return tc("rsi.why.friction_clusters", reason.topOccurrences, {
        kind: frictionKindLabel(reason.topKind),
        occurrences: reason.topOccurrences.toLocaleString(locale),
      })
    case "crystallize_skill":
      return tc("rsi.why.crystallize_skill", reason.signals, {
        signals: reason.signals.toLocaleString(locale),
      })
    case "distill_squad":
      return tc("rsi.why.distill_squad", reason.runs, {
        runs: reason.runs.toLocaleString(locale),
      })
    case "window_ready":
      return tc("rsi.why.window_ready", reason.runs, {
        days: tc("rsi.why.days", reason.days, { count: reason.days.toLocaleString(locale) }),
        runs: reason.runs.toLocaleString(locale),
      })
    case "waiting_window":
      return reason.nextEligibleAt
        ? t("rsi.why.waiting_window_until", { when: formatTimestamp(reason.nextEligibleAt) })
        : t("rsi.why.waiting_window")
    case "need_more_runs":
      return tc("rsi.why.need_more_runs", reason.remaining, {
        remaining: reason.remaining.toLocaleString(locale),
      })
    case "no_recurring_signal":
      return t("rsi.why.no_recurring_signal")
    case "need_more_projects":
      return tc("rsi.why.need_more_projects", reason.remaining, {
        remaining: reason.remaining.toLocaleString(locale),
      })
    case "cooldown":
      return reason.nextEligibleAt
        ? t("rsi.why.cooldown_until", { when: formatTimestamp(reason.nextEligibleAt) })
        : t("rsi.why.cooldown")
  }
}
