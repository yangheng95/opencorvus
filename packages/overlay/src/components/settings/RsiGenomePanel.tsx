import { createStore } from "solid-js/store"
import { Key } from "@solid-primitives/keyed"
import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { createTwoFilesPatch } from "diff"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { formatErrorDetails } from "../../services/diagnostics"
import { activeProjectDirectory } from "../../services/project-directory"
import { openConfigDialog } from "../../services/config-dialog-control"
import { liveProactiveOpportunities, syncLiveProactiveOverview } from "../../services/rsi-proactive-bubbles"
import {
  rsiDockNavigation,
  rsiDockOpen,
  rsiProactiveBubblesEnabled,
  setRsiProactiveBubblesEnabled,
} from "../../store/rsi-dock"
import {
  applyRsiSkillAction,
  cancelRsiOperation,
  editRsiAsset,
  fetchRsiAssetContent,
  fetchRsiGenerationDiff,
  fetchRsiLogs,
  promoteRsiCommit,
  rollbackRsiGenome,
  triggerRsiEvolution,
  updateRsiPolicy,
  type RsiAssetContentResponse,
  type RsiAssetFileEntry,
  type RsiAssetKind,
  type RsiAuditAction,
  type RsiAuditLogItem,
  type RsiEvolveOutcome,
  type RsiExpertSquadItem,
  type RsiFrictionCluster,
  type RsiGenerationDiffResponse,
  type RsiGenerationItem,
  type RsiScope,
  type RsiSkillItem,
  type RsiSkillLifecycle,
  type RsiTier,
  type RsiViewIdentity,
} from "../../services/rsi-genome"
import {
  createRsiControl,
  formatTimestamp,
  operationDetail,
  outcomeTitle,
  pending,
  reasonLabel,
} from "./rsi-control"
import {
  resolvePanelTab,
  summarizeRsiReadiness,
  type RsiEvolutionReason,
  type RsiPanelTab,
} from "./rsi-presentation"
import { RsiInfoIcon, type RsiInfoEntry } from "./RsiInfoIcon"
import RsiLineageView from "./RsiLineageView"
import RsiOperationDetails from "./RsiOperationDetails"
import RsiQualification from "./RsiQualification"
import { matchesSearchTerms } from "../../services/text-search"
import { localeTag, t, tc } from "../../utils/i18n"
import { Badge, type BadgeTone } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Feedback } from "../ui/Feedback"
import { Icon } from "../ui/Icon"
import { SearchField } from "../ui/SearchField"
import { Switch } from "../ui/Switch"
import { Tab, TabList, TabPanel, Tabs } from "../ui/Tabs"
import { TextField } from "../ui/TextField"
import { SettingsEmpty, SettingsPanel, SettingsRow, SettingsSurface } from "./layout"

type DiffLoadState =
  | { status: "idle" }
  | { status: "loading"; commitSha: string }
  | { status: "error"; commitSha: string; error: unknown }
  | { status: "ready"; diff: RsiGenerationDiffResponse }

type AssetEditorState =
  | { status: "idle" }
  | { status: "loading"; path: string }
  | { status: "error"; path: string; error: unknown }
  | { status: "ready"; asset: RsiAssetContentResponse }

const ALL_MODULES: readonly RsiAssetKind[] = ["prompt", "skill", "expert_squad", "micro_tool", "hook", "meta"]

const triggerFields = [
  { key: "minOccurrences", label: "rsi.policy.trigger_min_occurrences", control: "rsi-trigger-min-occurrences" },
  { key: "minSignals", label: "rsi.policy.trigger_min_signals", control: "rsi-trigger-min-signals" },
  { key: "cooldownHours", label: "rsi.policy.trigger_cooldown_hours", control: "rsi-trigger-cooldown-hours" },
] as const
type TriggerKey = (typeof triggerFields)[number]["key"]

function moduleLabel(kind: RsiAssetKind): string {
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

function auditActionLabel(action: RsiAuditAction): string {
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

function auditActorLabel(actor: RsiAuditLogItem["actor"]): string {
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

function auditStatusLabel(status: RsiAuditLogItem["status"]): string {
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

function shortSha(value: string): string {
  if (!value || value === "factory") return t("rsi.commit_factory")
  return value.slice(0, 8)
}

function formatBytes(bytes: number): string {
  const locale = localeTag()
  if (bytes < 1024) return `${bytes.toLocaleString(locale)} B`
  return `${(bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KB`
}

function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "-"
  return `${(rate * 100).toLocaleString(localeTag(), { maximumFractionDigits: 0 })}%`
}

function tierLabel(tier: RsiTier): string {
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

function lifecycleTone(lifecycle: RsiSkillLifecycle): BadgeTone {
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

function lifecycleLabel(lifecycle: RsiSkillLifecycle): string {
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

function originLabel(origin: RsiGenerationItem["origin"]): string {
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

function generationStatusTone(status: RsiGenerationItem["status"]): BadgeTone {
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

function generationStatusLabel(status: RsiGenerationItem["status"]): string {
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

function assetSourceLabel(source: RsiAssetFileEntry["effectiveSource"]): string {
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

function frictionKindLabel(kind: RsiFrictionCluster["kind"]): string {
  return t(`rsi.friction.kind.${kind}`)
}

function frictionSeverityLabel(severity: RsiFrictionCluster["severity"]): string {
  switch (severity) {
    case "high":
      return t("rsi.friction.severity.high")
    case "medium":
      return t("rsi.friction.severity.medium")
    case "low":
      return t("rsi.friction.severity.low")
  }
}

function operationBadgeTone(state: RsiEvolveOutcome): BadgeTone {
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

function revealSection(heading: HTMLDivElement) {
  queueMicrotask(() => {
    if (heading.isConnected) heading.scrollIntoView({ block: "start" })
  })
}

function renderReasonText(reason: RsiEvolutionReason): string {
  const locale = localeTag()
  switch (reason.kind) {
    case "prune_skills":
      return tc("rsi.why.prune_skills", reason.count, {
        count: reason.count.toLocaleString(locale),
        name: reason.sampleName,
      })
    case "friction_clusters":
      return tc("rsi.why.friction_clusters", reason.count, {
        kind: frictionKindLabel(reason.topKind),
        occurrences: reason.topOccurrences.toLocaleString(locale),
        count: reason.count.toLocaleString(locale),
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
      return tc("rsi.why.window_ready", reason.days, {
        days: reason.days.toLocaleString(locale),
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

export default function RsiGenomePanel() {
  const projectDirectory = createMemo(() => activeProjectDirectory().trim())
  const {
    overviewState,
    readyData,
    activePointer,
    effectiveScope,
    setScope,
    refresh,
    busyAction,
    actionBanner,
    setActionBanner,
    runAction,
    identity,
    setLearning,
    curate,
  } = createRsiControl(projectDirectory, rsiDockOpen)

  const [panelTab, setPanelTab] = createSignal<RsiPanelTab>("insights")
  const [explorer, setExplorer] = createSignal<HTMLDivElement>()
  const [operationsOpen, setOperationsOpen] = createSignal(false)
  const [logsOpen, setLogsOpen] = createSignal(false)
  const [assetsOpen, setAssetsOpen] = createSignal(false)
  const [maxTier, setMaxTier] = createSignal<RsiTier>(2)
  const [selectedModules, setSelectedModules] = createSignal<RsiAssetKind[]>([...ALL_MODULES])
  const [logActionFilter, setLogActionFilter] = createSignal<RsiAuditAction | "all">("all")
  const [filteredLogs, setFilteredLogs] = createSignal<RsiAuditLogItem[]>([])
  const [beforeSeq, setBeforeSeq] = createSignal<number | null>(null)
  const [logsBusy, setLogsBusy] = createSignal(false)
  const [logError, setLogError] = createSignal(false)
  const [conflict, setConflict] = createSignal<RsiAssetContentResponse>()
  const [saving, setSaving] = createSignal<string>()
  let editorView: RsiViewIdentity | undefined
  let logsSequence = 0
  let lastHandledNavNonce = 0
  const [expandedLogIds, setExpandedLogIds] = createSignal<Record<string, boolean>>({})
  const [budgets, setBudget] = createStore<Record<string, string | undefined>>({})
  const budgetKey = () => draftKey(view(0), "dailyBudgetUsd")
  const [triggerDrafts, setTriggerDrafts] = createStore<
    Record<string, Partial<Record<TriggerKey, string>> | undefined>
  >({})
  const triggerKey = () => draftKey(view(0), "triggerPolicy")
  const usd = createMemo(
    () => new Intl.NumberFormat(localeTag(), { style: "currency", currency: "USD", maximumFractionDigits: 6 }),
  )
  const [diffState, setDiffState] = createSignal<DiffLoadState>({ status: "idle" })
  const [assetFilter, setAssetFilter] = createSignal("")
  const [assetState, setAssetState] = createSignal<AssetEditorState>({ status: "idle" })
  const [assetDraftContent, setAssetDraftContent] = createSignal("")
  const [assetCommitTitle, setAssetCommitTitle] = createSignal("")
  const drafts = new Map<
    string,
    { asset: RsiAssetContentResponse; content: string; title: string; operationID?: string }
  >()
  function draftKey(owner: RsiViewIdentity, path: string) {
    return JSON.stringify([owner.gatewayInstanceID, owner.authorityRevision, owner.scopeKey, owner.projectID, path])
  }
  function rememberDraft(asset: RsiAssetContentResponse, operationID?: string) {
    if (!editorView) return
    const key = draftKey(editorView, asset.path)
    const content = assetDraftContent()
    const title = assetCommitTitle()
    if (
      !operationID &&
      content === asset.content &&
      title === t("rsi.assets.default_commit_title", { path: asset.path })
    )
      drafts.delete(key)
    else drafts.set(key, { asset, content, title, operationID })
  }
  let diffRequestSeq = 0
  let assetRequestSeq = 0

  function switchScope(next: RsiScope) {
    if (next === effectiveScope()) return
    diffRequestSeq++
    assetRequestSeq++
    batch(() => {
      setScope(next)
      setDiffState({ status: "idle" })
      setAssetState({ status: "idle" })
      setAssetDraftContent("")
      setAssetCommitTitle("")
    })
  }

  const toggleTargetModule = (mod: RsiAssetKind) => {
    setSelectedModules((prev) => {
      if (prev.includes(mod)) {
        return prev.length > 1 ? prev.filter((item) => item !== mod) : prev
      }
      return [...prev, mod]
    })
  }

  onCleanup(() => {
    ++assetRequestSeq
    ++diffRequestSeq
    ++logsSequence
  })

  createEffect(() => {
    projectDirectory()
    effectiveScope()
    captureApiAuthority()
    ++diffRequestSeq
    ++logsSequence
    setDiffState({ status: "idle" })
    setSaving()
    setConflict()
    editorView = undefined
    assetRequestSeq++
    setAssetState({ status: "idle" })
  })

  const budgetValue = createMemo(() => {
    const pointer = activePointer()
    if (!pointer) return
    const raw = (budgets[budgetKey()] ?? String(pointer.dailyBudgetUsd)).trim()
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return
    const amount = Number(raw)
    if (Number.isFinite(amount)) return amount
  })

  function triggerText(key: TriggerKey) {
    return triggerDrafts[triggerKey()]?.[key] ?? String(activePointer()!.triggerPolicy[key])
  }
  function triggerAmount(key: TriggerKey) {
    const bounds = activePointer()!.triggerLimits
    const raw = triggerText(key).trim()
    if (!/^\d+$/.test(raw)) return
    const n = Number(raw)
    if (Number.isSafeInteger(n) && n >= bounds.minimum[key] && n <= bounds.maximum[key]) return n
  }
  const triggerValues = createMemo(() => {
    if (!activePointer()) return
    const minOccurrences = triggerAmount("minOccurrences")
    const minSignals = triggerAmount("minSignals")
    const cooldownHours = triggerAmount("cooldownHours")
    if (minOccurrences === undefined || minSignals === undefined || cooldownHours === undefined) return
    return { minOccurrences, minSignals, cooldownHours }
  })

  function view(requestSequence: number): RsiViewIdentity {
    const pointer = activePointer()!
    return {
      gatewayInstanceID: readyData()!.gatewayInstanceID,
      authorityRevision: captureApiAuthority().revision,
      projectID: pointer.projectID,
      scopeKey: pointer.scopeKey,
      activationID: pointer.deployment.activationID,
      revision: pointer.deployment.revision,
      requestSequence,
    }
  }
  function current(expected: RsiViewIdentity, sequence: number) {
    if (!activePointer()) return false
    const v = view(sequence)
    return (
      v.gatewayInstanceID === expected.gatewayInstanceID &&
      v.authorityRevision === expected.authorityRevision &&
      v.scopeKey === expected.scopeKey &&
      v.projectID === expected.projectID &&
      v.activationID === expected.activationID &&
      v.revision === expected.revision &&
      v.requestSequence === expected.requestSequence
    )
  }

  async function loadLogs(cursor?: number) {
    const pointer = activePointer()
    if (!pointer) return
    const filter = logActionFilter()
    const request = view(++logsSequence)
    setLogsBusy(true)
    setLogError(false)
    try {
      const page = await fetchRsiLogs({
        scope: pointer.scope,
        projectID: request.projectID,
        beforeSeq: cursor,
        action: filter === "all" ? undefined : filter,
        limit: 50,
        authority: { revision: request.authorityRevision },
      })
      if (!current(request, logsSequence)) return
      setFilteredLogs((previous) => (cursor ? [...previous, ...page.logs] : page.logs))
      setBeforeSeq(page.nextBeforeSeq)
    } catch {
      if (current(request, logsSequence)) setLogError(true)
    } finally {
      if (request.requestSequence === logsSequence) setLogsBusy(false)
    }
  }

  createEffect(() => {
    if (!activePointer() || panelTab() !== "history" || !logsOpen()) return
    logActionFilter()
    setFilteredLogs([])
    setBeforeSeq(null)
    void loadLogs()
  })

  const activeInventory = createMemo(() => {
    const data = readyData()
    if (!data) return null
    return effectiveScope() === "project" && data.projectInventory ? data.projectInventory : data.globalInventory
  })

  const filteredAssets = createMemo(() => {
    const data = readyData()
    if (!data) return []
    const query = assetFilter().trim()
    if (!query) return data.assets
    return data.assets.filter((item) => matchesSearchTerms(query, [item.path, item.kind, item.effectiveSource]))
  })

  function inspectGenerationDiff(commitSha: string, baseCommitSha?: string) {
    const activeScope = effectiveScope()
    const authority = captureApiAuthority()
    const request = view(++diffRequestSeq)
    setDiffState({ status: "loading", commitSha })
    void fetchRsiGenerationDiff({
      scope: activeScope,
      commitSha,
      baseCommitSha,
      projectID: request.projectID,
      authority,
    })
      .then((diff) => {
        if (!current(request, diffRequestSeq)) return
        setDiffState({ status: "ready", diff })
      })
      .catch((error) => {
        if (!current(request, diffRequestSeq)) return
        setDiffState({ status: "error", commitSha, error })
      })
  }

  function openAssetEditor(path: string) {
    const activeScope = effectiveScope()
    const authority = captureApiAuthority()
    const request = view(++assetRequestSeq)
    setConflict()
    setSaving()
    setAssetState({ status: "loading", path })
    void fetchRsiAssetContent({
      scope: activeScope,
      path,
      projectID: request.projectID,
      authority,
    })
      .then((asset) => {
        if (!current(request, assetRequestSeq)) return
        batch(() => {
          editorView = request
          const draft = drafts.get(draftKey(request, asset.path))
          const original = draft?.asset ?? asset
          setAssetState({ status: "ready", asset: original })
          setAssetDraftContent(draft?.content ?? asset.content)
          setAssetCommitTitle(draft?.title ?? t("rsi.assets.default_commit_title", { path: asset.path }))
          setSaving(draft?.operationID)
          if (
            original.deployment.activationID !== asset.deployment.activationID ||
            original.deployment.revision !== asset.deployment.revision
          )
            setConflict(asset)
        })
      })
      .catch((error) => {
        if (!current(request, assetRequestSeq)) return
        setAssetState({ status: "error", path, error })
      })
  }

  function closeEditor() {
    assetRequestSeq++
    editorView = undefined
    setSaving()
    setConflict()
    setAssetState({ status: "idle" })
  }

  async function reviewLatest(asset: RsiAssetContentResponse) {
    const request = view(++assetRequestSeq)
    const latest = await fetchRsiAssetContent({
      scope: asset.scope,
      projectID: asset.projectID,
      path: asset.path,
      authority: { revision: request.authorityRevision },
    })
    if (request.requestSequence !== assetRequestSeq || !isApiAuthorityCurrent({ revision: request.authorityRevision }))
      return
    setConflict(latest)
    setSaving()
    refresh()
  }

  async function saveAsset(asset: RsiAssetContentResponse, restore: boolean) {
    const request = editorView
    if (
      !request ||
      request.scopeKey !== activePointer()?.scopeKey ||
      request.authorityRevision !== captureApiAuthority().revision ||
      request.gatewayInstanceID !== readyData()?.gatewayInstanceID
    )
      throw new Error(t("rsi.draft.invalid"))
    if (
      !current(request, assetRequestSeq) ||
      request.activationID !== asset.deployment.activationID ||
      request.revision !== asset.deployment.revision
    )
      return reviewLatest(asset)
    try {
      let extraEdits: Array<{ path: string; content: string | null }> | undefined
      if (restore) {
        if (asset.kind === "micro_tool") {
          const companion = asset.path.endsWith(".json")
            ? asset.path.replace(/\.json$/, ".ts")
            : asset.path.endsWith(".ts")
              ? asset.path.replace(/\.ts$/, ".json")
              : null
          if (companion) extraEdits = [{ path: companion, content: null }]
        } else if (asset.kind === "expert_squad") {
          const parts = asset.path.split("/")
          if (parts[0] === "expert-squads" && parts[1] && parts[2] === "expert-squad.jsonc") {
            const prefix = `expert-squads/${parts[1]}/`
            const siblings = (readyData()?.assets ?? [])
              .filter((entry) => entry.overriddenInScope && entry.path.startsWith(prefix) && entry.path !== asset.path)
              .map((entry) => ({ path: entry.path, content: null as string | null }))
            if (siblings.length > 0) extraEdits = siblings
          }
        }
      }
      const op = await editRsiAsset({
        scope: asset.scope,
        projectID: request.projectID,
        expected: asset.deployment,
        authority: { revision: request.authorityRevision },
        path: asset.path,
        content: restore ? null : assetDraftContent(),
        ...(extraEdits ? { extraEdits } : {}),
        title: restore ? t("rsi.assets.default_restore_title", { path: asset.path }) : assetCommitTitle().trim(),
      })
      if (request.requestSequence === assetRequestSeq) {
        setSaving(op.operationID)
        rememberDraft(asset, op.operationID)
      }
      return op
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && request.requestSequence === assetRequestSeq)
        return reviewLatest(asset)
      throw error
    }
  }

  createEffect(() => {
    const state = assetState()
    const id = saving()
    const op = readyData()?.operations.find((o) => o.operationID === id)
    if (state.status !== "ready" || !id || !op) return
    if (op.state === "conflict") {
      setSaving()
      void reviewLatest(state.asset).catch(() => setActionBanner({ tone: "error", title: t("rsi.action_failed") }))
    } else if (["activated", "staged", "promoted"].includes(op.state)) {
      if (editorView) drafts.delete(draftKey(editorView, state.asset.path))
      closeEditor()
    } else if (!pending(op)) {
      setSaving()
      rememberDraft(state.asset)
    }
  })

  createEffect(() => {
    const data = readyData()
    if (!data) return
    syncLiveProactiveOverview(data, effectiveScope(), projectDirectory())
  })

  createEffect(() => {
    const nav = rsiDockNavigation()
    if (!nav || nav.nonce === lastHandledNavNonce) return
    const currentDir = projectDirectory()
    if (nav.scope === "project" && (!currentDir || (nav.projectDirectory && nav.projectDirectory !== currentDir))) return
    if (nav.scope && nav.scope !== effectiveScope()) {
      switchScope(nav.scope)
      return
    }
    const tabs = explorer()
    if (!activePointer() || !tabs) return
    lastHandledNavNonce = nav.nonce
    const route = resolvePanelTab(nav.subTab, Boolean(nav.assetPath))
    queueMicrotask(() => {
      if (!tabs.isConnected || rsiDockNavigation() !== nav || !activePointer()) return
      batch(() => {
        setPanelTab(route.tab)
        if (route.disclosure === "operations") setOperationsOpen(true)
        if (route.disclosure === "logs") setLogsOpen(true)
        if (route.disclosure === "assets") setAssetsOpen(true)
      })
      revealSection(tabs)
      if (nav.assetPath) openAssetEditor(nav.assetPath)
    })
  })

  const overviewEntries = createMemo<RsiInfoEntry[]>(() => {
    const data = readyData()
    const pointer = activePointer()
    const inventory = activeInventory()
    if (!data || !pointer || !inventory) return []
    const locale = localeTag()
    const tr = pointer.triggerReadiness
    const windowProgress =
      pointer.scope === "global"
        ? t("rsi.trigger.progress_global", {
            winElapsed: tr.windowElapsedHours.toLocaleString(locale),
            winReq: tr.windowRequiredHours.toLocaleString(locale),
            days: tr.activeDays.toLocaleString(locale),
            reqDays: tr.requiredActiveDays.toLocaleString(locale),
            occ: tr.newOccurrences.toLocaleString(locale),
            reqOcc: tr.requiredOccurrences.toLocaleString(locale),
            proj: tr.qualifyingProjects.toLocaleString(locale),
            reqProj: tr.requiredProjects.toLocaleString(locale),
            sig: tr.recurringSignals.toLocaleString(locale),
            reqSig: tr.requiredSignals.toLocaleString(locale),
          })
        : t("rsi.trigger.progress_project", {
            winElapsed: tr.windowElapsedHours.toLocaleString(locale),
            winReq: tr.windowRequiredHours.toLocaleString(locale),
            days: tr.activeDays.toLocaleString(locale),
            reqDays: tr.requiredActiveDays.toLocaleString(locale),
            occ: tr.newOccurrences.toLocaleString(locale),
            reqOcc: tr.requiredOccurrences.toLocaleString(locale),
            sig: tr.recurringSignals.toLocaleString(locale),
            reqSig: tr.requiredSignals.toLocaleString(locale),
          })
    return [
      {
        label: t("rsi.info.version"),
        value: `${shortSha(pointer.activeCommit)} · #${pointer.deployment.revision.toLocaleString(locale)}`,
        mono: true,
      },
      {
        label: t("rsi.info.mode"),
        value: pointer.factoryMode ? t("rsi.pointer.factory_mode") : t("rsi.pointer.git_backed"),
      },
      {
        label: t("rsi.info.lkg"),
        value: shortSha(pointer.lastKnownGoodCommit),
        mono: true,
      },
      {
        label: t("rsi.info.cycles"),
        value: pointer.cycleCounter.toLocaleString(locale),
      },
      {
        label: t("rsi.info.assets"),
        value: `${formatBytes(inventory.totalBytes)} · ${t("rsi.inventory.summary", {
          prompts: inventory.prompts,
          skills: inventory.skills,
          expertSquads: inventory.expertSquads,
          microTools: inventory.microTools,
          hooks: inventory.hooks,
        })}`,
      },
      {
        label: t("rsi.info.samples"),
        value: `${data.evalBank.total.toLocaleString(locale)} (${t("rsi.eval_bank.breakdown", {
          hot: data.evalBank.hot,
          anchor: data.evalBank.anchorHoldout,
          ood: data.evalBank.oodHoldout,
        })})`,
      },
      {
        label: t("rsi.info.window"),
        value: windowProgress,
      },
      {
        label: t("rsi.info.budget"),
        value: `${usd().format(pointer.spentTodayUsd)} / ${usd().format(pointer.dailyBudgetUsd)}`,
      },
    ]
  })

  return (
    <SettingsPanel class="rsi-genome-panel" data-ui="rsi-genome-panel">
      <div class="rsi-topbar" aria-label={t("rsi.header_title")}>
        <div class="rsi-segmented" role="group" aria-label={t("rsi.scope.aria")}>
          <button
            type="button"
            class="rsi-segmented__item"
            data-active={effectiveScope() === "global" ? "true" : "false"}
            aria-pressed={effectiveScope() === "global"}
            data-ui="rsi-scope-global"
            onClick={() => switchScope("global")}
          >
            <span>{t("rsi.scope.global_short")}</span>
          </button>
          <button
            type="button"
            class="rsi-segmented__item"
            data-active={effectiveScope() === "project" ? "true" : "false"}
            aria-pressed={effectiveScope() === "project"}
            disabled={!projectDirectory()}
            data-ui="rsi-scope-project"
            onClick={() => switchScope("project")}
          >
            <span>{t("rsi.scope.project_short")}</span>
          </button>
        </div>

        <div class="rsi-topbar__tools">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            tone="neutral"
            class="rsi-info-icon"
            disabled={Boolean(busyAction())}
            title={t("common.refresh")}
            aria-label={t("common.refresh")}
            data-ui="rsi-refresh"
            onClick={refresh}
          >
            <Icon name="refresh" size="compact" />
          </Button>
          <RsiInfoIcon
            dataUi="rsi-overview-metrics"
            label={t("rsi.info.overview_label")}
            heading={t("rsi.info.overview_heading")}
            entries={overviewEntries()}
            placement="bottom-end"
          />
        </div>
      </div>

      <Show when={overviewState().status === "loading"}>
        <SettingsSurface>
          <Feedback>{t("rsi.loading")}</Feedback>
        </SettingsSurface>
      </Show>

      <Show when={overviewState().status === "error" ? (overviewState() as { status: "error"; error: unknown }) : null}>
        {(failed) => (
          <SettingsSurface>
            <Feedback
              tone="error"
              details={formatErrorDetails(failed().error)}
              actions={
                <Button type="button" size="sm" variant="outline" tone="neutral" onClick={refresh}>
                  {t("common.retry")}
                </Button>
              }
            >
              {t("rsi.load_failed")}
            </Feedback>
          </SettingsSurface>
        )}
      </Show>

      <Show when={Boolean(readyData() && activePointer() && activeInventory())}>
        {(() => {
          const pointer = () => activePointer()!
          const data = () => readyData()!
          const readiness = createMemo(() =>
            summarizeRsiReadiness({
              overview: data(),
              pointer: pointer(),
              scope: effectiveScope(),
              opportunities: liveProactiveOpportunities(),
            }),
          )

          function approveStaged(candidateCommit: string) {
            const stagedOperationID = pointer().stagedOperationID
            if (stagedOperationID)
              void runAction("promote", () => promoteRsiCommit({ ...identity(), stagedOperationID, candidateCommit }))
          }

          const capabilitiesCount = () => data().skills.length + data().expertSquads.length

          return (
            <>
              <section
                class="rsi-status-card"
                data-state={readiness().state}
                data-ui="rsi-status-card"
                aria-label={t(`rsi.status.${readiness().state}_title`)}
              >
                <div class="rsi-status-card__head">
                  <div class="rsi-status-card__title-group">
                    <span class="rsi-status-dot" data-state={readiness().state} aria-hidden="true" />
                    <strong class="rsi-status-card__title">{t(`rsi.status.${readiness().state}_title`)}</strong>
                  </div>
                  <Show when={!pointer().factoryMode}>
                    <label class="rsi-inline-toggle">
                      <span>{t("rsi.policy.auto_evolve_label")}</span>
                      <Switch
                        checked={pointer().autoEvolveEnabled}
                        disabled={Boolean(busyAction())}
                        aria-label={t("rsi.policy.auto_evolve_label")}
                        onChange={(checked) => void setLearning(checked)}
                      />
                    </label>
                  </Show>
                </div>

                <Show
                  when={readiness().state === "staged" && pointer().stagedCommit}
                  fallback={
                    <p class="rsi-status-card__summary">{t(`rsi.status.${readiness().state}_summary`)}</p>
                  }
                >
                  <div class="rsi-status-card__staged">
                    <Show when={readiness().stagedGeneration}>
                      {(gen) => (
                        <>
                          <strong class="rsi-status-card__staged-title">{gen().title}</strong>
                          <Show when={gen().versionNotes || gen().hypothesis}>
                            <p class="rsi-status-card__summary">{gen().versionNotes || gen().hypothesis}</p>
                          </Show>
                        </>
                      )}
                    </Show>
                    <p class="rsi-status-card__summary">{t("rsi.status.staged_summary")}</p>
                  </div>
                </Show>

                <Show when={readiness().reasons.length > 0}>
                  <ul class="rsi-reason-list" data-ui="rsi-reason-list">
                    <For each={readiness().reasons}>
                      {(reason) => <li>{renderReasonText(reason)}</li>}
                    </For>
                  </ul>
                </Show>

                <Show when={readiness().state === "running" && readiness().activeOperation}>
                  {(op) => (
                    <div class="rsi-status-card__running">
                      <span class="rsi-status-card__running-text">
                        {operationDetail(op()) || outcomeTitle(op().state)}
                      </span>
                      <RsiInfoIcon
                        label={t("rsi.info.operation_ids")}
                        heading={t("rsi.info.operation_ids")}
                        entries={[
                          { label: t("rsi.info.operation_id"), value: op().operationID.slice(0, 12), mono: true },
                          { label: t("rsi.info.reason_code"), value: op().reasonCode, mono: true },
                          { label: t("rsi.info.cost"), value: usd().format(op().costMicro / 1e6) },
                        ]}
                      />
                    </div>
                  )}
                </Show>

                <div class="rsi-status-card__actions">
                  <Show when={readiness().state === "staged" && pointer().stagedCommit}>
                    {(stagedSha) => (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="solid"
                          tone="accent"
                          disabled={Boolean(busyAction())}
                          data-ui="rsi-promote-staged"
                          onClick={() => approveStaged(stagedSha())}
                        >
                          {t("rsi.staged.approve_promote")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          onClick={() => {
                            setPanelTab("history")
                            inspectGenerationDiff(stagedSha())
                          }}
                        >
                          {t("rsi.generation.view_diff")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          tone="neutral"
                          disabled={Boolean(busyAction())}
                          onClick={() => {
                            const id = pointer().stagedOperationID
                            if (id) void runAction("reject", () => cancelRsiOperation(id, identity()))
                          }}
                        >
                          {t("rsi.event.reject")}
                        </Button>
                      </>
                    )}
                  </Show>

                  <Show when={readiness().state === "running" && readiness().activeOperation}>
                    {(op) => (
                      <Show when={op().state === "running" || op().state === "queued"}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          disabled={Boolean(busyAction())}
                          onClick={() =>
                            void runAction("cancel", () => cancelRsiOperation(op().operationID, identity()))
                          }
                        >
                          {t("rsi.operation.cancel")}
                        </Button>
                      </Show>
                    )}
                  </Show>

                  <Show when={readiness().canTriggerDirectly}>
                    <Button
                      type="button"
                      size="sm"
                      variant={readiness().state === "ready" ? "solid" : "outline"}
                      tone={readiness().state === "ready" ? "accent" : "neutral"}
                      disabled={Boolean(busyAction())}
                      data-ui="rsi-trigger-curate"
                      onClick={() => {
                        const mods = selectedModules()
                        void curate(maxTier(), mods.length < ALL_MODULES.length ? mods : undefined)
                      }}
                    >
                      {readiness().state === "ready" ? t("rsi.action.optimize_now") : t("rsi.action.check_now")}
                    </Button>

                    <DropdownMenu.Root placement="bottom-start" gutter={6}>
                      <DropdownMenu.Trigger
                        as={Button}
                        type="button"
                        size="sm"
                        variant="ghost"
                        tone="neutral"
                        disabled={Boolean(busyAction())}
                        data-ui="rsi-more-actions"
                      >
                        <span>{t("rsi.action.more")}</span>
                        <Icon name="chevron-down" size="compact" />
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content>
                          <DropdownMenu.Item
                            data-ui="rsi-trigger-evolve"
                            onSelect={() =>
                              void runAction("evolve", async () => {
                                const mods = selectedModules()
                                return await triggerRsiEvolution({
                                  ...identity(effectiveScope()),
                                  mode: "evolve",
                                  maxTier: maxTier(),
                                  targetModules: mods.length < ALL_MODULES.length ? mods : undefined,
                                })
                              })
                            }
                          >
                            {t("rsi.action.more_evolve")}
                          </DropdownMenu.Item>
                          <Show when={effectiveScope() === "project" && projectDirectory()}>
                            <DropdownMenu.Item
                              data-ui="rsi-trigger-crystallize"
                              onSelect={() =>
                                void runAction("crystallize", () =>
                                  triggerRsiEvolution({ ...identity(), mode: "crystallize" }),
                                )
                              }
                            >
                              {t("rsi.action.more_crystallize")}
                            </DropdownMenu.Item>
                          </Show>
                          <DropdownMenu.Item
                            data-ui="rsi-trigger-prune"
                            onSelect={() =>
                              void runAction("prune", () =>
                                triggerRsiEvolution({ ...identity(effectiveScope()), mode: "prune" }),
                              )
                            }
                          >
                            {t("rsi.action.more_prune")}
                          </DropdownMenu.Item>
                          <DropdownMenu.Separator />
                          <DropdownMenu.Item
                            disabled={pointer().activeCommit === pointer().lastKnownGoodCommit}
                            data-ui="rsi-rollback-lkg"
                            onSelect={() =>
                              void runAction("rollback-lkg", () =>
                                rollbackRsiGenome({
                                  ...identity(),
                                  reason: t("rsi.rollback.to_lkg"),
                                  targetActivationID: "last_known_good",
                                }),
                              )
                            }
                          >
                            {t("rsi.rollback.to_lkg")}
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            data-ui="rsi-rollback-factory"
                            onSelect={() =>
                              void runAction("rollback-factory", () =>
                                rollbackRsiGenome({
                                  ...identity(),
                                  reason: t("rsi.rollback.to_factory"),
                                  targetActivationID: "factory",
                                }),
                              )
                            }
                          >
                            {t("rsi.rollback.to_factory")}
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </Show>
                </div>
              </section>

              <Show when={actionBanner()}>
                {(banner) => (
                  <Feedback
                    ref={(node) => {
                      if (busyAction() === "qualify" || busyAction() === "reject") revealSection(node)
                    }}
                    tone={banner().tone}
                    title={banner().message ? banner().title : undefined}
                    details={banner().detail}
                    actions={
                      <Show when={banner().operationID}>
                        <RsiInfoIcon
                          label={t("rsi.info.operation_ids")}
                          heading={t("rsi.info.operation_ids")}
                          entries={[
                            {
                              label: t("rsi.info.operation_id"),
                              value: banner().operationID!.slice(0, 12),
                              mono: true,
                            },
                            ...(banner().reasonCode
                              ? [{ label: t("rsi.info.reason_code"), value: banner().reasonCode!, mono: true }]
                              : []),
                          ]}
                        />
                      </Show>
                    }
                  >
                    {banner().message || banner().title}
                  </Feedback>
                )}
              </Show>

              <section class="rsi-explorer" data-ui="rsi-explorer">
                <Tabs value={panelTab()} onValueChange={(next) => setPanelTab(next as RsiPanelTab)}>
                  <TabList ref={setExplorer} size="md" tone="neutral" class="rsi-main-tabs" data-ui="rsi-explorer-tabs">
                    <Tab value="insights" size="md" tone="neutral" data-ui="rsi-tab-insights">
                      <span>{t("rsi.tabs.insights")}</span>
                      <Show when={data().frictionClusters.length > 0}>
                        <span class="rsi-tab-count">{data().frictionClusters.length.toLocaleString(localeTag())}</span>
                      </Show>
                    </Tab>
                    <Tab value="capabilities" size="md" tone="neutral" data-ui="rsi-tab-capabilities">
                      <span>{t("rsi.tabs.capabilities")}</span>
                      <Show when={capabilitiesCount() > 0}>
                        <span class="rsi-tab-count">{capabilitiesCount().toLocaleString(localeTag())}</span>
                      </Show>
                    </Tab>
                    <Tab value="history" size="md" tone="neutral" data-ui="rsi-tab-history">
                      <span>{t("rsi.tabs.history")}</span>
                      <Show when={data().recentGenerations.length > 0}>
                        <span class="rsi-tab-count">
                          {data().recentGenerations.length.toLocaleString(localeTag())}
                        </span>
                      </Show>
                    </Tab>
                    <Tab value="settings" size="md" tone="neutral" data-ui="rsi-tab-settings">
                      <span>{t("rsi.tabs.settings")}</span>
                    </Tab>
                  </TabList>

                  <TabPanel value="insights" class="rsi-genome-tabpanel">
                    <Show
                      when={data().frictionClusters.length > 0}
                      fallback={<SettingsEmpty>{t("rsi.insights.empty")}</SettingsEmpty>}
                    >
                      <div class="rsi-genome-card-list" data-ui="rsi-friction-list">
                        <For each={data().frictionClusters}>
                          {(cluster: RsiFrictionCluster) => (
                            <article class="rsi-clean-item">
                              <div class="rsi-genome-item-head">
                                <div class="rsi-genome-item-title">
                                  <strong>{frictionKindLabel(cluster.kind)}</strong>
                                  <Show when={cluster.severity === "high"}>
                                    <Badge tone="bad" size="sm">
                                      {frictionSeverityLabel(cluster.severity)}
                                    </Badge>
                                  </Show>
                                </div>
                                <div class="rsi-clean-item__meta">
                                  <span class="rsi-genome-stat-meta">
                                    {tc("rsi.insights.recent_count", cluster.occurrences, {
                                      count: cluster.occurrences.toLocaleString(localeTag()),
                                    })}
                                  </span>
                                  <RsiInfoIcon
                                    label={t("rsi.info.friction_details")}
                                    heading={frictionKindLabel(cluster.kind)}
                                    entries={[
                                      {
                                        label: t("rsi.info.severity"),
                                        value: frictionSeverityLabel(cluster.severity),
                                      },
                                      {
                                        label: t("rsi.gateway.runs"),
                                        value: tc("rsi.friction.occurrences", cluster.occurrences, {
                                          count: cluster.occurrences.toLocaleString(localeTag()),
                                        }),
                                      },
                                      {
                                        label: t("rsi.gateway.projects"),
                                        value: tc("rsi.friction.projects", cluster.projectCount, {
                                          count: cluster.projectCount.toLocaleString(localeTag()),
                                        }),
                                      },
                                      {
                                        label: t("rsi.info.fingerprint"),
                                        value: cluster.fingerprint.slice(0, 12),
                                        mono: true,
                                      },
                                    ]}
                                  />
                                </div>
                              </div>
                              <span class="rsi-genome-stat-meta">
                                {t("rsi.info.latest_seen")} {formatTimestamp(cluster.latestAt)}
                              </span>
                              <Show when={cluster.summary && cluster.summary !== cluster.kind}>
                                <p class="rsi-genome-item-summary">{cluster.summary}</p>
                              </Show>
                            </article>
                          )}
                        </For>
                      </div>
                    </Show>
                  </TabPanel>

                  <TabPanel value="capabilities" class="rsi-genome-tabpanel">
                    <Show
                      when={capabilitiesCount() > 0}
                      fallback={<SettingsEmpty>{t("rsi.capabilities.empty")}</SettingsEmpty>}
                    >
                      <Show when={data().skills.length > 0}>
                        <section class="rsi-subsection">
                          <div class="rsi-subsection-head">
                            <strong>{t("rsi.capabilities.skills_heading")}</strong>
                          </div>
                          <div class="rsi-genome-card-list" data-ui="rsi-skills-list">
                            <For each={data().skills}>
                              {(item: RsiSkillItem) => (
                                <article class="rsi-clean-item" data-skill={item.skillName}>
                                  <div class="rsi-genome-item-head">
                                    <div class="rsi-genome-item-title">
                                      <strong>{item.skillName}</strong>
                                      <Badge tone={lifecycleTone(item.lifecycle)} size="sm">
                                        {lifecycleLabel(item.lifecycle)}
                                      </Badge>
                                    </div>
                                    <div class="rsi-clean-item__meta">
                                      <RsiInfoIcon
                                        label={t("rsi.info.skill_details")}
                                        heading={item.skillName}
                                        entries={[
                                          {
                                            label: t("rsi.info.scope"),
                                            value:
                                              item.scope === "global"
                                                ? t("rsi.scope.global_short")
                                                : t("rsi.scope.project_short"),
                                          },
                                          {
                                            label: t("rsi.skill.invocations"),
                                            value: item.invocations.toLocaleString(localeTag()),
                                          },
                                          {
                                            label: t("rsi.skill.win_rate"),
                                            value: formatPercent(item.winRate),
                                          },
                                          {
                                            label: t("rsi.info.review_status"),
                                            value: t("rsi.skill.outcomes", {
                                              helped: item.helpedCount,
                                              failed: item.failedCount,
                                            }),
                                          },
                                          {
                                            label: t("rsi.info.pairs"),
                                            value: t("rsi.skill.paired", {
                                              count: item.pairedSamples.toLocaleString(localeTag()),
                                              delta:
                                                item.contribution === null
                                                  ? t("rsi.skill.unmeasured")
                                                  : new Intl.NumberFormat(localeTag(), {
                                                      style: "percent",
                                                      signDisplay: "exceptZero",
                                                      maximumFractionDigits: 1,
                                                    }).format(item.contribution),
                                            }),
                                          },
                                          {
                                            label: t("rsi.info.bundle_id"),
                                            value: item.bundleOID.slice(0, 10),
                                            mono: true,
                                          },
                                        ]}
                                      />
                                    </div>
                                  </div>

                                  <Show when={item.description}>
                                    <p class="rsi-genome-item-summary">{item.description}</p>
                                  </Show>

                                  <div class="rsi-genome-item-actions">
                                    <Show when={item.lifecycle !== "active"}>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        tone="neutral"
                                        disabled={Boolean(busyAction())}
                                        onClick={() =>
                                          void runAction(`skill-activate-${item.skillName}`, () =>
                                            applyRsiSkillAction({
                                              ...identity(item.scope),
                                              skillName: item.skillName,
                                              action: "activate",
                                            }),
                                          )
                                        }
                                      >
                                        {t("rsi.skill.activate")}
                                      </Button>
                                    </Show>
                                    <Show when={item.scope === "project" && item.lifecycle === "candidate_global"}>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        tone="accent"
                                        disabled={Boolean(busyAction())}
                                        onClick={() =>
                                          void runAction(`skill-promote-${item.skillName}`, () =>
                                            applyRsiSkillAction({
                                              ...identity("global"),
                                              source: identity("project").expected,
                                              skillName: item.skillName,
                                              action: "promote_global",
                                            }),
                                          )
                                        }
                                      >
                                        {t("rsi.skill.promote_global")}
                                      </Button>
                                    </Show>
                                    <Show when={item.lifecycle !== "archived"}>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        tone="neutral"
                                        disabled={Boolean(busyAction())}
                                        onClick={() =>
                                          void runAction(`skill-archive-${item.skillName}`, () =>
                                            applyRsiSkillAction({
                                              ...identity(item.scope),
                                              skillName: item.skillName,
                                              action: "archive",
                                            }),
                                          )
                                        }
                                      >
                                        {t("rsi.skill.archive")}
                                      </Button>
                                    </Show>
                                  </div>
                                </article>
                              )}
                            </For>
                          </div>
                        </section>
                      </Show>

                      <Show when={data().expertSquads.length > 0}>
                        <section class="rsi-subsection">
                          <div class="rsi-subsection-head">
                            <strong>{t("rsi.capabilities.squads_heading")}</strong>
                          </div>
                          <div class="rsi-genome-card-list" data-ui="rsi-expert-squads-list">
                            <For each={data().expertSquads}>
                              {(squad: RsiExpertSquadItem) => (
                                <article class="rsi-clean-item" data-expert-squad={squad.id}>
                                  <div class="rsi-genome-item-head">
                                    <div class="rsi-genome-item-title">
                                      <strong>{squad.name}</strong>
                                      <span class="rsi-genome-stat-meta">
                                        {t("rsi.capabilities.squad_summary", {
                                          agents: squad.agentCount.toLocaleString(localeTag()),
                                          workflows: squad.workflowCount.toLocaleString(localeTag()),
                                        })}
                                      </span>
                                    </div>
                                    <div class="rsi-clean-item__meta">
                                      <RsiInfoIcon
                                        label={t("rsi.info.squad_details")}
                                        heading={squad.name}
                                        entries={[
                                          {
                                            label: t("rsi.info.identifier"),
                                            value: `${squad.namespace}/${squad.id} · v${squad.version}`,
                                            mono: true,
                                          },
                                          { label: t("rsi.info.tier"), value: tierLabel(squad.tier) },
                                          {
                                            label: t("rsi.info.scope"),
                                            value:
                                              squad.scope === "global"
                                                ? t("rsi.scope.global_short")
                                                : t("rsi.scope.project_short"),
                                          },
                                          ...(squad.productPillars.length > 0
                                            ? [
                                                {
                                                  label: t("rsi.info.pillars"),
                                                  value: squad.productPillars
                                                    .map((p) =>
                                                      p === "code"
                                                        ? t("rsi.expert_squad.pillar_code")
                                                        : t("rsi.expert_squad.pillar_work"),
                                                    )
                                                    .join(" · "),
                                                },
                                              ]
                                            : []),
                                          {
                                            label: t("rsi.info.composition"),
                                            value: t("rsi.expert_squad.metrics", {
                                              agents: squad.agentCount.toLocaleString(localeTag()),
                                              workflows: squad.workflowCount.toLocaleString(localeTag()),
                                              capabilitySets: squad.capabilitySetCount.toLocaleString(localeTag()),
                                              configFields: squad.configurationFieldCount.toLocaleString(localeTag()),
                                              publishers: squad.artifactPublisherCount.toLocaleString(localeTag()),
                                              skills: squad.skillCount.toLocaleString(localeTag()),
                                              tools: squad.toolCount.toLocaleString(localeTag()),
                                              mcp: squad.mcpCount.toLocaleString(localeTag()),
                                            }),
                                          },
                                          { label: t("rsi.info.size"), value: formatBytes(squad.totalBytes) },
                                          {
                                            label: t("rsi.info.digest"),
                                            value: squad.packageDigest.slice(0, 10),
                                            mono: true,
                                          },
                                        ]}
                                      />
                                    </div>
                                  </div>

                                  <Show when={squad.description}>
                                    <p class="rsi-genome-item-summary">{squad.description}</p>
                                  </Show>

                                  <Show when={squad.selectorSummary}>
                                    <p class="rsi-genome-item-summary">{squad.selectorSummary}</p>
                                  </Show>

                                  <div class="rsi-genome-item-actions">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      tone="neutral"
                                      data-ui={`rsi-squad-manifest-${squad.id}`}
                                      onClick={() => {
                                        setPanelTab("settings")
                                        setAssetsOpen(true)
                                        openAssetEditor(`expert-squads/${squad.id}/expert-squad.jsonc`)
                                      }}
                                    >
                                      {t("rsi.expert_squad.inspect_manifest")}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      tone="neutral"
                                      data-ui={`rsi-squad-files-${squad.id}`}
                                      onClick={() => {
                                        setAssetFilter(`expert-squads/${squad.id}/`)
                                        setPanelTab("settings")
                                        setAssetsOpen(true)
                                      }}
                                    >
                                      {t("rsi.expert_squad.browse_files", {
                                        count: squad.fileCount.toLocaleString(localeTag()),
                                      })}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      tone="accent"
                                      data-ui={`rsi-squad-open-catalog-${squad.id}`}
                                      onClick={() => void openConfigDialog("expert-squad")}
                                    >
                                      {t("rsi.expert_squad.open_catalog")}
                                    </Button>
                                  </div>

                                  <Show when={squad.agents.length > 0 || squad.workflows.length > 0}>
                                    <Disclosure.Root variant="plain" size="sm" class="rsi-inline-disclosure">
                                      <Disclosure.Trigger>{t("rsi.capabilities.squad_structure")}</Disclosure.Trigger>
                                      <Disclosure.Content class="rsi-squad-detail-grid">
                                        <div class="rsi-squad-sublist">
                                          <strong>{t("rsi.expert_squad.agents_heading")}</strong>
                                          <div class="rsi-squad-chip-row">
                                            <For each={squad.agents}>
                                              {(agent) => (
                                                <span class="rsi-squad-detail-item" title={agent.description ?? agent.id}>
                                                  <span>{agent.label}</span>
                                                  <span class="rsi-genome-stat-meta">{agent.baseRole}</span>
                                                </span>
                                              )}
                                            </For>
                                          </div>
                                        </div>
                                        <Show when={squad.workflows.length > 0}>
                                          <div class="rsi-squad-sublist">
                                            <strong>{t("rsi.expert_squad.workflows_heading")}</strong>
                                            <div class="rsi-squad-chip-row">
                                              <For each={squad.workflows}>
                                                {(workflow) => (
                                                  <span class="rsi-squad-detail-item" title={workflow.description}>
                                                    <span>{workflow.label}</span>
                                                    <span class="rsi-genome-stat-meta">
                                                      {t("rsi.expert_squad.nodes_count", {
                                                        count: workflow.nodeCount.toLocaleString(localeTag()),
                                                      })}
                                                    </span>
                                                  </span>
                                                )}
                                              </For>
                                            </div>
                                          </div>
                                        </Show>
                                      </Disclosure.Content>
                                    </Disclosure.Root>
                                  </Show>
                                </article>
                              )}
                            </For>
                          </div>
                        </section>
                      </Show>
                    </Show>
                  </TabPanel>

                  <TabPanel value="history" class="rsi-genome-tabpanel">
                    <Show
                      when={data().recentGenerations.length > 0}
                      fallback={<SettingsEmpty>{t("rsi.generation.empty")}</SettingsEmpty>}
                    >
                      <div class="rsi-genome-card-list" data-ui="rsi-generations-list">
                        <For each={data().recentGenerations}>
                          {(gen: RsiGenerationItem) => {
                            const statusBadge = () => {
                              if (gen.isActive) return { tone: "ok" as BadgeTone, text: t("rsi.generation.active") }
                              if (gen.isStaged) return { tone: "warn" as BadgeTone, text: t("rsi.staged.badge") }
                              return { tone: generationStatusTone(gen.status), text: generationStatusLabel(gen.status) }
                            }
                            return (
                              <article class="rsi-clean-item" data-commit={gen.commitSha}>
                                <div class="rsi-genome-item-head">
                                  <div class="rsi-genome-item-title">
                                    <strong>{gen.title}</strong>
                                    <Badge tone={statusBadge().tone} size="sm">
                                      {statusBadge().text}
                                    </Badge>
                                  </div>
                                  <div class="rsi-clean-item__meta">
                                    <span class="rsi-genome-stat-meta">{formatTimestamp(gen.timeCreated)}</span>
                                    <RsiInfoIcon
                                      label={t("rsi.info.version_details")}
                                      heading={gen.title}
                                      entries={[
                                        { label: t("rsi.info.commit"), value: shortSha(gen.commitSha), mono: true },
                                        { label: t("rsi.info.origin"), value: originLabel(gen.origin) },
                                        { label: t("rsi.info.tier"), value: tierLabel(gen.tier) },
                                        ...(gen.modules.length > 0
                                          ? [
                                              {
                                                label: t("rsi.info.modules"),
                                                value: gen.modules.map(moduleLabel).join(" · "),
                                              },
                                            ]
                                          : []),
                                        { label: t("rsi.generation.dev_pass"), value: formatPercent(gen.passRate) },
                                        {
                                          label: t("rsi.generation.holdout_pass"),
                                          value: formatPercent(gen.holdoutPassRate),
                                        },
                                        { label: t("rsi.info.size"), value: formatBytes(gen.genomeBytes) },
                                        ...(gen.evaluationStatus === "unevaluated"
                                          ? [
                                              {
                                                label: t("rsi.info.review_status"),
                                                value: t("rsi.generation.unevaluated"),
                                              },
                                            ]
                                          : gen.criticVerdict === "inconclusive"
                                            ? [
                                                {
                                                  label: t("rsi.info.review_status"),
                                                  value: t("rsi.generation.critic_inconclusive"),
                                                },
                                              ]
                                            : []),
                                      ]}
                                    />
                                  </div>
                                </div>

                                <Show when={gen.versionNotes || gen.hypothesis}>
                                  <p class="rsi-genome-item-summary">{gen.versionNotes || gen.hypothesis}</p>
                                </Show>

                                <div class="rsi-genome-item-actions">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    tone="neutral"
                                    onClick={() => inspectGenerationDiff(gen.commitSha)}
                                  >
                                    {t("rsi.generation.view_diff")}
                                  </Button>

                                  <Show when={gen.isStaged}>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="solid"
                                      tone="accent"
                                      disabled={Boolean(busyAction())}
                                      onClick={() => approveStaged(gen.commitSha)}
                                    >
                                      {t("rsi.staged.approve_promote")}
                                    </Button>
                                  </Show>

                                  <Show when={!gen.isActive && gen.activationID}>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      tone="neutral"
                                      disabled={Boolean(busyAction())}
                                      data-ui={`rsi-rollback-commit-${gen.commitSha.slice(0, 8)}`}
                                      onClick={() =>
                                        void runAction(`switch-${gen.commitSha}`, () =>
                                          rollbackRsiGenome({
                                            ...identity(),
                                            targetActivationID: gen.activationID!,
                                            reason: t("rsi.generation.restore", { version: shortSha(gen.commitSha) }),
                                          }),
                                        )
                                      }
                                    >
                                      {t("rsi.generation.switch_to")}
                                    </Button>
                                  </Show>
                                </div>
                              </article>
                            )
                          }}
                        </For>
                      </div>

                      <Show when={diffState().status !== "idle"}>
                        <div class="rsi-genome-drawer" data-ui="rsi-diff-viewer">
                          <Show when={diffState().status === "loading"}>
                            <Feedback>{t("rsi.generation.diff_loading")}</Feedback>
                          </Show>
                          <Show
                            when={
                              diffState().status === "error"
                                ? (diffState() as { status: "error"; commitSha: string; error: unknown })
                                : null
                            }
                          >
                            {(err) => (
                              <Feedback tone="error" details={formatErrorDetails(err().error)}>
                                {t("rsi.action_failed")}
                              </Feedback>
                            )}
                          </Show>
                          <Show
                            when={
                              diffState().status === "ready"
                                ? (diffState() as { status: "ready"; diff: RsiGenerationDiffResponse }).diff
                                : null
                            }
                          >
                            {(diff) => (
                              <>
                                <div ref={revealSection} class="rsi-genome-drawer-head">
                                  <strong>
                                    {t("rsi.generation.diff_heading", {
                                      base: shortSha(diff().baseCommitSha),
                                      head: shortSha(diff().commitSha),
                                    })}
                                  </strong>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    tone="neutral"
                                    onClick={() => {
                                      diffRequestSeq++
                                      setDiffState({ status: "idle" })
                                    }}
                                  >
                                    {t("common.close")}
                                  </Button>
                                </div>
                                <pre class="rsi-genome-code-block">
                                  {diff().diffText.trim() || t("rsi.generation.diff_empty")}
                                </pre>
                              </>
                            )}
                          </Show>
                        </div>
                      </Show>
                    </Show>

                    <div class="rsi-disclosure-stack">
                      <Show when={data().lineage.length > 0}>
                        <Disclosure.Root variant="surface" size="sm" class="rsi-sub-disclosure">
                          <Disclosure.Trigger indicatorPosition="end">
                            <span>{t("rsi.history.advanced_lineage")}</span>
                          </Disclosure.Trigger>
                          <Disclosure.Content class="rsi-sub-disclosure__body">
                            <RsiLineageView
                              pointer={activePointer()!}
                              lineage={data().lineage}
                              compare={inspectGenerationDiff}
                              refresh={refresh}
                            />
                          </Disclosure.Content>
                        </Disclosure.Root>
                      </Show>

                      <Show when={data().plans.length > 0 || data().operations.length > 0}>
                        <Disclosure.Root
                          variant="surface"
                          size="sm"
                          class="rsi-sub-disclosure"
                          open={operationsOpen()}
                          onOpenChange={setOperationsOpen}
                        >
                          <Disclosure.Trigger indicatorPosition="end">
                            <span>{t("rsi.history.advanced_runs")}</span>
                          </Disclosure.Trigger>
                          <Disclosure.Content class="rsi-sub-disclosure__body">
                            <Show when={data().plans.length > 0}>
                              <div class="rsi-genome-card-list" data-ui="rsi-plans-list">
                                <Key each={data().plans} by="id">
                                  {(plan) => (
                                    <article class="rsi-clean-item">
                                      <div class="rsi-genome-item-head">
                                        <div class="rsi-genome-item-title">
                                          <strong>{t("rsi.plan.label")}</strong>
                                          <Badge tone={plan().state === "passed" ? "ok" : "neutral"} size="sm">
                                            {t(`rsi.plan.${plan().state}`)}
                                          </Badge>
                                        </div>
                                        <RsiInfoIcon
                                          label={t("rsi.info.plan_details")}
                                          heading={t("rsi.plan.label")}
                                          entries={[
                                            { label: t("rsi.info.plan_id"), value: plan().id.slice(0, 12), mono: true },
                                            {
                                              label: t("rsi.info.pairs"),
                                              value: t("rsi.plan.pairs", {
                                                base: plan().base.toLocaleString(localeTag()),
                                                candidate: plan().candidate.toLocaleString(localeTag()),
                                                total: plan().total.toLocaleString(localeTag()),
                                              }),
                                            },
                                            ...(plan().verifiers.length > 0
                                              ? [
                                                  {
                                                    label: t("rsi.info.verifiers"),
                                                    value: plan()
                                                      .verifiers.map((kind) => t(`rsi.verifier.${kind}`))
                                                      .join(" · "),
                                                  },
                                                ]
                                              : []),
                                          ]}
                                        />
                                      </div>
                                      <Show when={plan().reason && plan().reason !== plan().state}>
                                        <p class="rsi-genome-item-summary">
                                          {reasonLabel(plan().reason!) ?? t("rsi.reason.details")}
                                        </p>
                                      </Show>
                                      <RsiOperationDetails id={plan().operationID} planID={plan().id} revision={plan()} />
                                    </article>
                                  )}
                                </Key>
                              </div>
                            </Show>

                            <Show when={data().operations.length > 0}>
                              <div class="rsi-genome-card-list" data-ui="rsi-operations-list">
                                <Key each={data().operations} by="operationID">
                                  {(operation) => (
                                    <article class="rsi-clean-item">
                                      <div class="rsi-genome-item-head">
                                        <div class="rsi-genome-item-title">
                                          <Badge tone={operationBadgeTone(operation().state)} size="sm">
                                            {outcomeTitle(operation().state)}
                                          </Badge>
                                          <span class="rsi-operation-row__detail">
                                            {operationDetail(operation()) || outcomeTitle(operation().state)}
                                          </span>
                                        </div>
                                        <div class="rsi-clean-item__meta">
                                          <RsiInfoIcon
                                            label={t("rsi.info.operation_ids")}
                                            heading={outcomeTitle(operation().state)}
                                            entries={[
                                              {
                                                label: t("rsi.info.operation_id"),
                                                value: operation().operationID.slice(0, 12),
                                                mono: true,
                                              },
                                              {
                                                label: t("rsi.info.reason_code"),
                                                value: operation().reasonCode,
                                                mono: true,
                                              },
                                              {
                                                label: t("rsi.info.cost"),
                                                value: usd().format(operation().costMicro / 1e6),
                                              },
                                            ]}
                                          />
                                          <Show when={operation().state === "running" || operation().state === "queued"}>
                                            <Button
                                              tone="neutral"
                                              size="sm"
                                              variant="outline"
                                              onClick={() =>
                                                void runAction("cancel", () =>
                                                  cancelRsiOperation(operation().operationID, identity()),
                                                )
                                              }
                                            >
                                              {t("rsi.operation.cancel")}
                                            </Button>
                                          </Show>
                                        </div>
                                      </div>
                                      <RsiOperationDetails id={operation().operationID} revision={operation()} />
                                    </article>
                                  )}
                                </Key>
                              </div>
                            </Show>
                          </Disclosure.Content>
                        </Disclosure.Root>
                      </Show>

                      <Disclosure.Root
                        variant="surface"
                        size="sm"
                        class="rsi-sub-disclosure"
                        open={logsOpen()}
                        onOpenChange={setLogsOpen}
                      >
                        <Disclosure.Trigger indicatorPosition="end">
                          <span>{t("rsi.history.advanced_logs")}</span>
                        </Disclosure.Trigger>
                        <Disclosure.Content class="rsi-sub-disclosure__body">
                          <div class="rsi-chip-group" data-ui="rsi-logs-filter">
                            <For
                              each={
                                [
                                  "all",
                                  "evolution_cycle",
                                  "skill_crystallize",
                                  "policy_update",
                                  "asset_edit",
                                  "generation_promote",
                                  "generation_rollback",
                                  "circuit_breaker_rollback",
                                  "skill_action",
                                ] as const
                              }
                            >
                              {(actionOpt) => (
                                <button
                                  type="button"
                                  class="rsi-filter-chip"
                                  data-active={logActionFilter() === actionOpt ? "true" : "false"}
                                  aria-pressed={logActionFilter() === actionOpt}
                                  onClick={() => setLogActionFilter(actionOpt)}
                                >
                                  {actionOpt === "all" ? t("rsi.logs.filter.all") : auditActionLabel(actionOpt)}
                                </button>
                              )}
                            </For>
                          </div>

                          <Show
                            when={filteredLogs().length > 0}
                            fallback={<SettingsEmpty>{t("rsi.logs.empty")}</SettingsEmpty>}
                          >
                            <div class="rsi-genome-card-list" data-ui="rsi-logs-list">
                              <For each={filteredLogs()}>
                                {(entry: RsiAuditLogItem) => {
                                  const detailsOpen = () => Boolean(expandedLogIds()[entry.id])
                                  return (
                                    <article class="rsi-clean-item" data-log-action={entry.action}>
                                      <div class="rsi-genome-item-head">
                                        <div class="rsi-genome-item-title">
                                          <strong>{entry.title}</strong>
                                        </div>
                                        <div class="rsi-clean-item__meta">
                                          <span class="rsi-genome-stat-meta">{formatTimestamp(entry.timeCreated)}</span>
                                          <RsiInfoIcon
                                            label={t("rsi.info.log_details")}
                                            heading={entry.title}
                                            entries={[
                                              {
                                                label: t("rsi.info.sequence"),
                                                value: `#${entry.seq.toLocaleString(localeTag())}`,
                                                mono: true,
                                              },
                                              { label: t("rsi.info.action_type"), value: auditActionLabel(entry.action) },
                                              { label: t("rsi.info.review_status"), value: auditStatusLabel(entry.status) },
                                              { label: t("rsi.info.actor"), value: auditActorLabel(entry.actor) },
                                              ...(entry.modules.length > 0
                                                ? [
                                                    {
                                                      label: t("rsi.info.modules"),
                                                      value: entry.modules.map(moduleLabel).join(" · "),
                                                    },
                                                  ]
                                                : []),
                                              ...(entry.previousCommitSha || entry.commitSha
                                                ? [
                                                    {
                                                      label: t("rsi.info.commit_change"),
                                                      value: entry.previousCommitSha
                                                        ? `${shortSha(entry.previousCommitSha)} → ${shortSha(entry.commitSha ?? "")}`
                                                        : shortSha(entry.commitSha ?? ""),
                                                      mono: true,
                                                    },
                                                  ]
                                                : []),
                                              ...(entry.costUsd > 0
                                                ? [{ label: t("rsi.info.cost"), value: usd().format(entry.costUsd) }]
                                                : []),
                                            ]}
                                          />
                                        </div>
                                      </div>

                                      <p class="rsi-genome-item-summary">
                                        {reasonLabel(entry.summary) ?? entry.summary}
                                      </p>

                                      <div class="rsi-genome-item-actions">
                                        <Show when={entry.operationID}>{(id) => <RsiOperationDetails id={id()} />}</Show>
                                        <Show when={Object.keys(entry.details ?? {}).length > 0}>
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            tone="neutral"
                                            onClick={() =>
                                              setExpandedLogIds((prev) => ({
                                                ...prev,
                                                [entry.id]: !prev[entry.id],
                                              }))
                                            }
                                          >
                                            {detailsOpen() ? t("rsi.logs.hide_details") : t("rsi.logs.show_details")}
                                          </Button>
                                        </Show>
                                      </div>

                                      <Show when={detailsOpen()}>
                                        <pre class="rsi-genome-code-block">{JSON.stringify(entry.details, null, 2)}</pre>
                                      </Show>
                                    </article>
                                  )
                                }}
                              </For>
                            </div>
                          </Show>

                          <Show when={logError()}>
                            <Feedback tone="error">{t("rsi.action_failed")}</Feedback>
                          </Show>

                          <Show when={beforeSeq()}>
                            {(seq) => (
                              <Button
                                size="sm"
                                variant="outline"
                                tone="neutral"
                                disabled={logsBusy()}
                                onClick={() => void loadLogs(seq())}
                              >
                                {t("rsi.logs.older")}
                              </Button>
                            )}
                          </Show>
                        </Disclosure.Content>
                      </Disclosure.Root>
                    </div>
                  </TabPanel>

                  <TabPanel value="settings" class="rsi-genome-tabpanel">
                    <SettingsSurface>
                      <SettingsRow
                        title={t("rsi.settings.proactive_label")}
                        desc={t("rsi.settings.proactive_desc")}
                        align="center"
                        actions={
                          <Switch
                            checked={rsiProactiveBubblesEnabled()}
                            data-ui="rsi-proactive-bubbles-toggle"
                            aria-label={t("rsi.settings.proactive_label")}
                            onChange={setRsiProactiveBubblesEnabled}
                          />
                        }
                      />

                      <Show when={pointer().scope === "project"}>
                        <SettingsRow
                          title={
                            <span class="rsi-row-title-inline">
                              <span>{t("rsi.policy.projectActivation")}</span>
                              <RsiInfoIcon
                                label={t("rsi.info.auto_activation_details")}
                                heading={t("rsi.policy.projectActivation")}
                                entries={[
                                  {
                                    label: t("rsi.info.dev_families"),
                                    value: data().evalBank.automaticDevelopment.toLocaleString(localeTag()),
                                  },
                                  {
                                    label: t("rsi.info.holdout_families"),
                                    value: data().evalBank.automaticHoldout.toLocaleString(localeTag()),
                                  },
                                ]}
                                note={t("rsi.gateway.revoke")}
                              />
                            </span>
                          }
                          desc={t("rsi.settings.auto_activation_desc")}
                          align="center"
                          actions={
                            <Switch
                              checked={pointer().projectAutoActivation}
                              disabled={!!busyAction() || !pointer().autoEvolveEnabled}
                              aria-label={t("rsi.policy.projectActivation")}
                              onChange={(checked) =>
                                void runAction("project-activation", () =>
                                  updateRsiPolicy({ ...identity("project"), projectAutoActivation: checked }),
                                )
                              }
                            />
                          }
                        />
                      </Show>

                      <SettingsRow
                        title={t("rsi.policy.builtin_tools_label")}
                        desc={t("rsi.settings.builtin_desc")}
                        align="center"
                        actions={
                          <Switch
                            checked={pointer().allowBuiltinToolEvolution}
                            disabled={Boolean(busyAction())}
                            data-ui="rsi-toggle-builtin-tools"
                            aria-label={t("rsi.policy.builtin_tools_label")}
                            onChange={(checked) =>
                              void runAction("toggle-builtin-tools", () =>
                                updateRsiPolicy({ ...identity(), allowBuiltinToolEvolution: checked }),
                              )
                            }
                          />
                        }
                      />

                      <SettingsRow
                        data-stack-narrow="true"
                        title={
                          <span class="rsi-row-title-inline">
                            <span>{t("rsi.settings.budget_label")}</span>
                            <RsiInfoIcon
                              label={t("rsi.info.budget_details")}
                              heading={t("rsi.info.budget")}
                              entries={[
                                { label: t("rsi.info.spent"), value: usd().format(pointer().spentTodayUsd) },
                                { label: t("rsi.info.reserved"), value: usd().format(pointer().reservedBudgetUsd) },
                                {
                                  label: t("rsi.info.unconfirmed"),
                                  value: usd().format(pointer().uncertainMicro / 1e6),
                                },
                              ]}
                            />
                          </span>
                        }
                        desc={t("rsi.settings.budget_desc", {
                          spent: usd().format(pointer().spentTodayUsd),
                          limit: usd().format(pointer().dailyBudgetUsd),
                        })}
                        align="center"
                        actions={
                          <div class="rsi-trigger-controls">
                            <div class="rsi-genome-inline-control rsi-budget-control">
                              <TextField.Root size="sm" class="rsi-budget-input" invalid={budgetValue() === undefined}>
                                <TextField.Input
                                  inputMode="decimal"
                                  disabled={busyAction() === "save-budget"}
                                  value={budgets[budgetKey()] ?? String(pointer().dailyBudgetUsd)}
                                  aria-label={t("rsi.settings.budget_label")}
                                  onInput={(e) => setBudget(budgetKey(), e.currentTarget.value)}
                                />
                              </TextField.Root>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                tone="neutral"
                                disabled={Boolean(busyAction()) || budgetValue() === undefined}
                                data-ui="rsi-save-budget"
                                onClick={() =>
                                  void runAction("save-budget", async () => {
                                    const key = budgetKey()
                                    const parsed = budgetValue()
                                    if (parsed === undefined) return
                                    const op = await updateRsiPolicy({
                                      ...identity(effectiveScope()),
                                      dailyBudgetUsd: parsed,
                                    })
                                    if (op.state === "done") setBudget(key, undefined)
                                    return op
                                  })
                                }
                              >
                                {t("common.save")}
                              </Button>
                            </div>
                            <Show when={budgetValue() === undefined}>
                              <span class="rsi-qualify-error" role="alert">
                                {t("rsi.policy.invalid_budget")}
                              </span>
                            </Show>
                          </div>
                        }
                      />
                    </SettingsSurface>

                    <p class="rsi-quiet-note" data-ui="rsi-model-advisory">
                      <Icon name="model-metadata" size="compact" />
                      <span>{t("rsi.settings.model_note")}</span>
                    </p>

                    <div class="rsi-disclosure-stack">
                      <Disclosure.Root variant="surface" size="sm" class="rsi-sub-disclosure">
                        <Disclosure.Trigger indicatorPosition="end">
                          <span>{t("rsi.settings.advanced_tuning")}</span>
                        </Disclosure.Trigger>
                        <Disclosure.Content class="rsi-sub-disclosure__body">
                          <div class="rsi-options-group" data-ui="rsi-module-selector">
                            <span class="rsi-options-label">{t("rsi.action.target_modules")}</span>
                            <div class="rsi-chip-group" role="group" aria-label={t("rsi.action.target_modules")}>
                              <For each={ALL_MODULES}>
                                {(mod) => {
                                  const active = () => selectedModules().includes(mod)
                                  return (
                                    <button
                                      type="button"
                                      class="rsi-filter-chip"
                                      data-active={active() ? "true" : "false"}
                                      data-ui={`rsi-module-${mod}`}
                                      aria-pressed={active()}
                                      onClick={() => toggleTargetModule(mod)}
                                    >
                                      <Show when={active()}>
                                        <Icon name="check" size="compact" />
                                      </Show>
                                      <span>{moduleLabel(mod)}</span>
                                    </button>
                                  )
                                }}
                              </For>
                            </div>
                          </div>

                          <div class="rsi-options-group">
                            <span class="rsi-options-label">{t("rsi.controls.max_tier_label")}</span>
                            <div
                              class="rsi-segmented rsi-segmented--compact"
                              role="group"
                              aria-label={t("rsi.action.max_tier_aria")}
                            >
                              <For each={[1, 2, 3, 4] as const}>
                                {(tierOpt) => (
                                  <button
                                    type="button"
                                    class="rsi-segmented__item"
                                    data-active={maxTier() === tierOpt ? "true" : "false"}
                                    aria-pressed={maxTier() === tierOpt}
                                    title={tierLabel(tierOpt)}
                                    data-ui={`rsi-tier-${tierOpt}`}
                                    onClick={() => setMaxTier(tierOpt)}
                                  >
                                    {`T${tierOpt}`}
                                  </button>
                                )}
                              </For>
                            </div>
                          </div>

                          <div class="rsi-trigger-settings" data-ui="rsi-trigger-cadence-row">
                            <span class="rsi-options-label">{t("rsi.policy.trigger_cadence_label")}</span>
                            <div class="rsi-trigger-fields">
                              <For each={triggerFields}>
                                {(field) => (
                                  <label class="rsi-trigger-field">
                                    <span>{t(field.label)}</span>
                                    <TextField.Root
                                      size="sm"
                                      class="rsi-trigger-input"
                                      invalid={triggerAmount(field.key) === undefined}
                                    >
                                      <TextField.Input
                                        inputMode="numeric"
                                        disabled={busyAction() === "save-trigger-policy"}
                                        value={triggerText(field.key)}
                                        aria-label={t(field.label)}
                                        data-ui={field.control}
                                        onInput={(e) =>
                                          setTriggerDrafts(triggerKey(), { [field.key]: e.currentTarget.value })
                                        }
                                      />
                                    </TextField.Root>
                                  </label>
                                )}
                              </For>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                tone="neutral"
                                disabled={Boolean(busyAction()) || triggerValues() === undefined}
                                data-ui="rsi-save-trigger-policy"
                                onClick={() =>
                                  void runAction("save-trigger-policy", async () => {
                                    const key = triggerKey()
                                    const parsed = triggerValues()
                                    if (!parsed) return
                                    const op = await updateRsiPolicy({
                                      ...identity(effectiveScope()),
                                      minTriggerOccurrences: parsed.minOccurrences,
                                      minTriggerSignals: parsed.minSignals,
                                      cooldownHours: parsed.cooldownHours,
                                    })
                                    if (op.state === "done") setTriggerDrafts(key, undefined)
                                    return op
                                  })
                                }
                              >
                                {t("common.save")}
                              </Button>
                            </div>
                            <For each={triggerFields}>
                              {(field) => (
                                <Show when={triggerAmount(field.key) === undefined}>
                                  <span class="rsi-qualify-error" role="alert">
                                    {t("rsi.policy.trigger_invalid", {
                                      field: t(field.label),
                                      minimum: pointer().triggerLimits.minimum[field.key].toLocaleString(localeTag()),
                                      maximum: pointer().triggerLimits.maximum[field.key].toLocaleString(localeTag()),
                                    })}
                                  </span>
                                </Show>
                              )}
                            </For>
                          </div>
                        </Disclosure.Content>
                      </Disclosure.Root>

                      <Show when={data().project}>
                        <RsiQualification
                          sources={data().replaySources}
                          operations={data().operations}
                          scope={effectiveScope()}
                          busyAction={busyAction()}
                          submit={(qualification) =>
                            runAction("qualify", () =>
                              triggerRsiEvolution({ ...identity(), mode: "qualify", qualification }),
                            )
                          }
                        />
                      </Show>

                      <Disclosure.Root
                        variant="surface"
                        size="sm"
                        class="rsi-sub-disclosure"
                        open={assetsOpen()}
                        onOpenChange={setAssetsOpen}
                        data-ui="rsi-assets-disclosure"
                      >
                        <Disclosure.Trigger indicatorPosition="end">
                          <span>
                            {t("rsi.settings.editable_files", {
                              count: data().assets.length.toLocaleString(localeTag()),
                            })}
                          </span>
                        </Disclosure.Trigger>
                        <Disclosure.Content class="rsi-sub-disclosure__body">
                          <div class="rsi-assets-toolbar">
                            <div class="rsi-genome-filter-bar">
                              <SearchField
                                clearable
                                size="sm"
                                value={assetFilter()}
                                placeholder={t("rsi.assets.search_placeholder")}
                                ariaLabel={t("rsi.assets.search_placeholder")}
                                onValueChange={setAssetFilter}
                              />
                            </div>
                            <Show when={!pointer().allowBuiltinToolEvolution}>
                              <p class="rsi-assets-policy-note" data-ui="rsi-builtin-tools-excluded-note">
                                <Icon name="permission-workspace-auto" size="compact" />
                                <span>{t("rsi.settings.builtin_desc")}</span>
                              </p>
                            </Show>
                          </div>

                          <div class="rsi-genome-asset-list" data-ui="rsi-assets-list">
                            <For each={filteredAssets()}>
                              {(entry: RsiAssetFileEntry) => (
                                <div class="rsi-genome-asset-row" data-asset-path={entry.path}>
                                  <div class="rsi-genome-asset-meta">
                                    <code>{entry.path}</code>
                                    <Show when={entry.effectiveSource !== "factory"}>
                                      <Badge tone="accent" size="sm">
                                        {assetSourceLabel(entry.effectiveSource)}
                                      </Badge>
                                    </Show>
                                  </div>
                                  <div class="rsi-clean-item__meta">
                                    <RsiInfoIcon
                                      label={t("rsi.info.asset_details")}
                                      heading={entry.path}
                                      entries={[
                                        { label: t("rsi.info.scope"), value: assetSourceLabel(entry.effectiveSource) },
                                        { label: t("rsi.info.tier"), value: tierLabel(entry.tier) },
                                        { label: t("rsi.info.size"), value: formatBytes(entry.bytes) },
                                      ]}
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      tone="neutral"
                                      onClick={() => openAssetEditor(entry.path)}
                                    >
                                      {t("rsi.assets.inspect_edit")}
                                    </Button>
                                  </div>
                                </div>
                              )}
                            </For>
                          </div>

                          <Show when={assetState().status !== "idle"}>
                            <div class="rsi-genome-drawer" data-ui="rsi-asset-editor">
                              <Show when={assetState().status === "loading"}>
                                <Feedback>{t("rsi.loading")}</Feedback>
                              </Show>
                              <Show
                                when={
                                  assetState().status === "error"
                                    ? (assetState() as { status: "error"; path: string; error: unknown })
                                    : null
                                }
                              >
                                {(err) => (
                                  <Feedback tone="error" details={formatErrorDetails(err().error)}>
                                    {t("rsi.action_failed")}
                                  </Feedback>
                                )}
                              </Show>
                              <Show
                                when={
                                  assetState().status === "ready"
                                    ? (assetState() as { status: "ready"; asset: RsiAssetContentResponse }).asset
                                    : null
                                }
                              >
                                {(asset) => {
                                  const protectedBuiltinPrompt = () =>
                                    !pointer().allowBuiltinToolEvolution &&
                                    /(?:^|\/)prompts\/tools\/[^/]+\.txt$/.test(asset().path)
                                  return (
                                    <>
                                      <div ref={revealSection} class="rsi-genome-drawer-head">
                                        <div class="rsi-genome-item-title">
                                          <code>{asset().path}</code>
                                          <RsiInfoIcon
                                            label={t("rsi.info.asset_details")}
                                            heading={asset().path}
                                            entries={[
                                              {
                                                label: t("rsi.info.scope"),
                                                value: assetSourceLabel(asset().effectiveSource),
                                              },
                                              { label: t("rsi.info.tier"), value: tierLabel(asset().tier) },
                                            ]}
                                          />
                                        </div>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          tone="neutral"
                                          onClick={closeEditor}
                                        >
                                          {t("common.close")}
                                        </Button>
                                      </div>

                                      <Show when={protectedBuiltinPrompt()}>
                                        <Feedback tone="warning" data-ui="rsi-builtin-editor-protected">
                                          {t("rsi.reason.builtinToolDisabled")}
                                        </Feedback>
                                      </Show>

                                      <TextField.Root size="sm">
                                        <TextField.Input
                                          disabled={!!saving() || protectedBuiltinPrompt()}
                                          value={assetCommitTitle()}
                                          aria-label={t("rsi.assets.commit_title_label")}
                                          placeholder={t("rsi.assets.commit_title_label")}
                                          onInput={(e) => {
                                            setAssetCommitTitle(e.currentTarget.value)
                                            rememberDraft(asset())
                                          }}
                                        />
                                      </TextField.Root>

                                      <textarea
                                        disabled={!!saving()}
                                        readOnly={protectedBuiltinPrompt()}
                                        class="rsi-genome-textarea"
                                        aria-label={asset().path}
                                        value={assetDraftContent()}
                                        onInput={(e) => {
                                          if (protectedBuiltinPrompt()) return
                                          setAssetDraftContent(e.currentTarget.value)
                                          rememberDraft(asset())
                                        }}
                                      />

                                      <Show when={conflict()}>
                                        {(latest) => (
                                          <div class="rsi-genome-drawer">
                                            <Feedback tone="warning">{t("rsi.draft.conflict")}</Feedback>
                                            <strong>
                                              {t("rsi.draft.current")} · {shortSha(latest().baseCommit)}
                                            </strong>
                                            <pre class="rsi-genome-code-block">{latest().content}</pre>
                                            <pre class="rsi-genome-code-block">
                                              {createTwoFilesPatch(
                                                t("rsi.draft.base"),
                                                t("rsi.draft.current"),
                                                asset().content,
                                                latest().content,
                                              )}
                                            </pre>
                                            <pre class="rsi-genome-code-block">
                                              {createTwoFilesPatch(
                                                t("rsi.draft.base"),
                                                t("rsi.draft.mine"),
                                                asset().content,
                                                assetDraftContent(),
                                              )}
                                            </pre>
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              tone="neutral"
                                              onClick={() => {
                                                const latestAsset = latest()
                                                const baseView = view(++assetRequestSeq)
                                                editorView = {
                                                  ...baseView,
                                                  activationID: latestAsset.deployment.activationID,
                                                  revision: latestAsset.deployment.revision,
                                                }
                                                setAssetState({ status: "ready", asset: latestAsset })
                                                setConflict()
                                                rememberDraft(latestAsset)
                                              }}
                                            >
                                              {t("rsi.draft.reviewed")}
                                            </Button>
                                          </div>
                                        )}
                                      </Show>

                                      <div class="rsi-genome-item-actions">
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="solid"
                                          tone="accent"
                                          disabled={
                                            !!busyAction() ||
                                            !!conflict() ||
                                            !!saving() ||
                                            protectedBuiltinPrompt() ||
                                            !assetCommitTitle().trim()
                                          }
                                          data-ui="rsi-commit-asset"
                                          onClick={() => void runAction("commit-asset", () => saveAsset(asset(), false))}
                                        >
                                          {t("rsi.assets.commit_override")}
                                        </Button>

                                        <Show when={asset().overriddenInScope}>
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            tone="neutral"
                                            disabled={!!busyAction() || !!saving() || !!conflict()}
                                            onClick={() =>
                                              void runAction("reset-asset", () => saveAsset(asset(), true))
                                            }
                                          >
                                            {t("rsi.assets.restore_lower")}
                                          </Button>
                                        </Show>
                                      </div>
                                    </>
                                  )
                                }}
                              </Show>
                            </div>
                          </Show>
                        </Disclosure.Content>
                      </Disclosure.Root>
                    </div>
                  </TabPanel>
                </Tabs>
              </section>
            </>
          )
        })()}
      </Show>
    </SettingsPanel>
  )
}
