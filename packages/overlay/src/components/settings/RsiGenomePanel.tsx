import { createStore } from "solid-js/store"
import { Key } from "@solid-primitives/keyed"
import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { formatErrorDetails } from "../../services/diagnostics"
import { activeProjectDirectory } from "../../services/project-directory"
import { openConfigDialog } from "../../services/config-dialog-control"
import {
  liveProactiveOpportunities,
  RSI_PROACTIVE_SCENARIOS,
  syncLiveProactiveOverview,
  triggerProactivePreview,
} from "../../services/rsi-proactive-bubbles"
import {
  rsiDockNavigation,
  rsiDockOpen,
  rsiProactiveBubblesEnabled,
  setRsiProactiveBubblesEnabled,
  type RsiDockSubTab,
} from "../../store/rsi-dock"
import {
  applyRsiSkillAction,
  editRsiAsset,
  cancelRsiOperation,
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
  triggerReadinessLabel,
  windowTiming,
} from "./rsi-control"
import { createTwoFilesPatch } from "diff"
import RsiQualification from "./RsiQualification"
import RsiLineageView from "./RsiLineageView"
import RsiOperationDetails from "./RsiOperationDetails"
import { matchesSearchTerms } from "../../services/text-search"
import { localeTag, t, tc } from "../../utils/i18n"
import { Badge, type BadgeTone } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { Icon } from "../ui/Icon"
import { SearchField } from "../ui/SearchField"
import { Switch } from "../ui/Switch"
import { Tab, TabList, TabPanel, Tabs } from "../ui/Tabs"
import { TextField } from "../ui/TextField"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "./layout"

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

function auditStatusTone(status: RsiAuditLogItem["status"]): BadgeTone {
  switch (status) {
    case "ok":
      return "ok"
    case "staged":
      return "warn"
    case "noop":
      return "neutral"
    case "rejected":
    case "error":
      return "bad"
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
  if (bytes < 1024) {
    return `${bytes.toLocaleString(locale)} B`
  }
  const kb = bytes / 1024
  return `${kb.toLocaleString(locale, { maximumFractionDigits: 1 })} KB`
}

function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "-"
  return `${(rate * 100).toLocaleString(localeTag(), { maximumFractionDigits: 0 })}%`
}

function tierTone(tier: RsiTier): BadgeTone {
  switch (tier) {
    case 1:
      return "ok"
    case 2:
      return "accent"
    case 3:
      return "warn"
    case 4:
      return "bad"
  }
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

const triggerFields = [
  { key: "minOccurrences", label: "rsi.policy.trigger_min_occurrences", control: "rsi-trigger-min-occurrences" },
  { key: "minSignals", label: "rsi.policy.trigger_min_signals", control: "rsi-trigger-min-signals" },
  { key: "cooldownHours", label: "rsi.policy.trigger_cooldown_hours", control: "rsi-trigger-cooldown-hours" },
] as const
type TriggerKey = (typeof triggerFields)[number]["key"]

function triggerReadinessTone(reason: string): BadgeTone {
  switch (reason) {
    case "ready":
      return "ok"
    case "operation_in_flight":
      return "accent"
    case "staged_approval_pending":
    case "cooldown_active":
      return "warn"
    default:
      return "neutral"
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

export default function RsiGenomePanel() {
  const projectDirectory = createMemo(() => activeProjectDirectory().trim())
  const {
    overviewState, readyData, activePointer, effectiveScope, setScope, refresh,
    busyAction, actionBanner, setActionBanner, runAction, identity, setLearning, curate,
  } = createRsiControl(projectDirectory, rsiDockOpen)
  const [subTab, setSubTab] = createSignal<RsiDockSubTab>("skills")
  const [explorer, setExplorer] = createSignal<HTMLDivElement>()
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
    const content = assetDraftContent(),
      title = assetCommitTitle()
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
    if (!activePointer() || subTab() !== "logs") return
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
    const state = assetState(),
      id = saving(),
      op = readyData()?.operations.find((o) => o.operationID === id)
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
    const target = nav.assetPath ? "assets" : nav.subTab
    if (!target) return
    queueMicrotask(() => {
      if (!tabs.isConnected || rsiDockNavigation() !== nav || !activePointer()) return
      setSubTab(target)
      revealSection(tabs)
      if (nav.assetPath) openAssetEditor(nav.assetPath)
    })
  })

  const liveScenarioIDs = createMemo(() => new Set(liveProactiveOpportunities().map((item) => item.id)))

  return (
    <SettingsPanel class="rsi-genome-panel" data-ui="rsi-genome-panel">
      <section class="rsi-command" aria-label={t("rsi.header_title")}>
        <div class="rsi-command__bar">
          <div class="rsi-segmented" role="group" aria-label={t("rsi.scope.aria")}>
            <button
              type="button"
              class="rsi-segmented__item"
              data-active={effectiveScope() === "global" ? "true" : "false"}
              aria-pressed={effectiveScope() === "global"}
              data-ui="rsi-scope-global"
              onClick={() => switchScope("global")}
            >
              <Icon name="web-search" size="compact" />
              <span>{t("rsi.scope.global")}</span>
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
              <Icon name="folder-open" size="compact" />
              <span>{t("rsi.scope.project")}</span>
            </button>
          </div>

          <div class="rsi-command__actions">
            <Show when={effectiveScope() === "project"}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                tone="neutral"
                disabled={Boolean(busyAction()) || !projectDirectory()}
                data-ui="rsi-trigger-crystallize"
                onClick={() =>
                  void runAction("crystallize", async () => {
                    const res = await triggerRsiEvolution({
                      ...identity(),
                      mode: "crystallize",
                    })
                    return res
                  })
                }
              >
                <Icon name="mission" size="compact" />
                <span>{t("rsi.action.crystallize")}</span>
              </Button>
            </Show>

            <Button
              type="button"
              size="sm"
              variant="outline"
              tone="neutral"
              disabled={Boolean(busyAction())}
              data-ui="rsi-trigger-prune"
              onClick={() =>
                void runAction("prune", async () => {
                  const res = await triggerRsiEvolution({
                    ...identity(effectiveScope()),
                    mode: "prune",
                  })
                  return res
                })
              }
            >
              <Icon name="rewind" size="compact" />
              <span>{t("rsi.action.prune")}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              tone="neutral"
              disabled={Boolean(busyAction())}
              data-ui="rsi-trigger-curate"
              onClick={() => {
                const mods = selectedModules()
                void curate(maxTier(), mods.length < ALL_MODULES.length ? mods : undefined)
              }}
            >
              <Icon name="check" size="compact" />
              <span>{t("rsi.action.curate")}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              tone="neutral"
              disabled={Boolean(busyAction())}
              data-ui="rsi-refresh"
              onClick={refresh}
            >
              <Icon name="refresh" size="compact" />
              <span>{t("common.refresh")}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="solid"
              tone="accent"
              disabled={Boolean(busyAction())}
              data-ui="rsi-trigger-evolve"
              onClick={() =>
                void runAction("evolve", async () => {
                  const mods = selectedModules()
                  const res = await triggerRsiEvolution({
                    ...identity(effectiveScope()),
                    mode: "evolve",
                    maxTier: maxTier(),
                    targetModules: mods.length < ALL_MODULES.length ? mods : undefined,
                  })
                  return res
                })
              }
            >
              <Icon name="git-fork" size="compact" />
              <span>{t("rsi.action.evolve")}</span>
            </Button>
          </div>
        </div>

        <p class="rsi-command__desc">{t("rsi.header_description")}</p>

        <div class="rsi-options-bar">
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
            <div class="rsi-segmented rsi-segmented--compact" role="group" aria-label={t("rsi.action.max_tier_aria")}>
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
        </div>

        <Show when={actionBanner()}>
          {(banner) => (
            <Feedback
              ref={(node) => {
                if (busyAction() === "qualify" || busyAction() === "reject") revealSection(node)
              }}
              tone={banner().tone}
              title={banner().message ? banner().title : undefined}
              details={banner().detail}
            >
              {banner().message || banner().title}
            </Feedback>
          )}
        </Show>
      </section>

      <aside class="rsi-advisory-card" data-ui="rsi-model-advisory" aria-label={t("rsi.advisory.model_title")}>
        <span class="rsi-advisory-card__icon" aria-hidden="true">
          <Icon name="model-metadata" size="medium" />
        </span>
        <div class="rsi-advisory-card__copy">
          <strong class="rsi-advisory-card__title">{t("rsi.advisory.model_title")}</strong>
          <p class="rsi-advisory-card__body">{t("rsi.advisory.model_body")}</p>
        </div>
      </aside>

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
          const inventory = () => activeInventory()!
          const data = () => readyData()!
          const activeOperations = createMemo(() => data().operations.filter(pending))
          function approveStaged(candidateCommit: string) {
            const stagedOperationID = pointer().stagedOperationID
            if (stagedOperationID)
              void runAction("promote", () => promoteRsiCommit({ ...identity(), stagedOperationID, candidateCommit }))
          }

          return (
            <>
              <Show when={activeOperations().length > 0}>
                <section class="rsi-live-operations" aria-label={t("rsi.operations.active_label")}>
                  <div class="rsi-live-operations__head">
                    <Badge tone="accent">{t("rsi.operations.active_label")}</Badge>
                  </div>
                  <Key each={activeOperations()} by="operationID">
                    {(operation) => (
                      <div class="rsi-operation-row">
                        <div class="rsi-operation-row__main">
                          <Badge tone={operationBadgeTone(operation().state)}>{outcomeTitle(operation().state)}</Badge>
                          <span class="rsi-operation-row__detail" title={operation().reasonCode}>
                            {operationDetail(operation()) || outcomeTitle(operation().state)}
                          </span>
                          <code class="rsi-mono-pill">{operation().operationID.slice(0, 8)}</code>
                          <span class="rsi-genome-stat-meta">{usd().format(operation().costMicro / 1e6)}</span>
                        </div>
                        <Show when={operation().state === "running" || operation().state === "queued"}>
                          <Button
                            tone="neutral"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void runAction("cancel", async () => {
                                return await cancelRsiOperation(operation().operationID, identity())
                              })
                            }
                          >
                            {t("rsi.operation.cancel")}
                          </Button>
                        </Show>
                      </div>
                    )}
                  </Key>
                </section>
              </Show>

              <Show when={pointer().stagedCommit}>
                {(stagedSha) => (
                  <section class="rsi-genome-staged-banner" data-ui="rsi-staged-banner">
                    <div class="rsi-genome-staged-copy">
                      <div class="rsi-genome-item-title">
                        <Badge tone="warn">{t("rsi.staged.badge")}</Badge>
                        <strong>
                          {t("rsi.staged.title")} ({shortSha(stagedSha())})
                        </strong>
                      </div>
                      <span>{t("rsi.staged.description")}</span>
                    </div>
                    <div class="rsi-genome-staged-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        onClick={() => {
                          setSubTab("generations")
                          inspectGenerationDiff(stagedSha())
                        }}
                      >
                        {t("rsi.generation.view_diff")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        disabled={Boolean(busyAction())}
                        onClick={() => {
                          const id = pointer().stagedOperationID
                          if (id) void runAction("reject", () => cancelRsiOperation(id, identity()))
                        }}
                      >
                        {t("rsi.event.reject")}
                      </Button>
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
                    </div>
                  </section>
                )}
              </Show>

              <div class="rsi-kpi-grid" data-ui="rsi-stat-grid">
                <article class="rsi-kpi-card">
                  <div class="rsi-kpi-card__head">
                    <span class="rsi-genome-stat-label">{t("rsi.pointer.active_commit")}</span>
                    <Badge tone={pointer().factoryMode ? "warn" : "ok"}>
                      {pointer().factoryMode ? t("rsi.pointer.factory_mode") : t("rsi.pointer.git_backed")}
                    </Badge>
                  </div>
                  <div class="rsi-kpi-card__value" title={pointer().deployment.activationID}>
                    <strong>{shortSha(pointer().activeCommit)}</strong>
                    <span class="rsi-kpi-card__rev">#{pointer().deployment.revision.toLocaleString(localeTag())}</span>
                  </div>
                  <span class="rsi-genome-stat-meta">
                    {t("rsi.pointer.last_known_good")}: <code>{shortSha(pointer().lastKnownGoodCommit)}</code> ·{" "}
                    {t("rsi.pointer.elite_count", { count: data().eliteCommits.length.toLocaleString(localeTag()) })}
                  </span>
                </article>

                <article class="rsi-kpi-card">
                  <div class="rsi-kpi-card__head">
                    <span class="rsi-genome-stat-label">{t("rsi.inventory.title")}</span>
                    <Badge tone="neutral">
                      {t("rsi.pointer.cycles", { count: pointer().cycleCounter.toLocaleString(localeTag()) })}
                    </Badge>
                  </div>
                  <div class="rsi-kpi-card__value">
                    <strong>{formatBytes(inventory().totalBytes)}</strong>
                  </div>
                  <span class="rsi-genome-stat-meta">
                    {t("rsi.inventory.summary", {
                      prompts: inventory().prompts,
                      skills: inventory().skills,
                      expertSquads: inventory().expertSquads,
                      microTools: inventory().microTools,
                      hooks: inventory().hooks,
                    })}
                  </span>
                </article>

                <article class="rsi-kpi-card">
                  <div class="rsi-kpi-card__head">
                    <span class="rsi-genome-stat-label">{t("rsi.eval_bank.title")}</span>
                    <Badge tone={data().evalBank.anchorHoldout + data().evalBank.oodHoldout > 0 ? "accent" : "neutral"}>
                      {data().evalBank.anchorHoldout + data().evalBank.oodHoldout > 0
                        ? t("rsi.eval_bank.holdout_shielded")
                        : t("rsi.eval_bank.holdout_empty")}
                    </Badge>
                  </div>
                  <div class="rsi-kpi-card__value">
                    <strong>{data().evalBank.total.toLocaleString(localeTag())}</strong>
                    <Show when={pointer().uncertainMicro > 0}>
                      <Badge tone="warn">
                        {t("rsi.operation.pending")} {usd().format(pointer().uncertainMicro / 1e6)}
                      </Badge>
                    </Show>
                  </div>
                  <span class="rsi-genome-stat-meta">
                    {t("rsi.eval_bank.breakdown", {
                      hot: data().evalBank.hot,
                      anchor: data().evalBank.anchorHoldout,
                      ood: data().evalBank.oodHoldout,
                    })}
                  </span>
                </article>
              </div>

              <SettingsGroup title={t("rsi.governance.title")} description={t("rsi.governance.description")}>
                <SettingsSurface>
                  <SettingsRow
                    title={t("rsi.policy.auto_evolve_label")}
                    desc={t("rsi.policy.auto_evolve_description", {
                      count: data().evalBank.assistedPerGroup.toLocaleString(localeTag()),
                    })}
                    meta={
                      <span class="rsi-inline-hint">
                        <Icon name="model-metadata" size="compact" />
                        <span>{t("rsi.advisory.model_inline_hint")}</span>
                      </span>
                    }
                    align="center"
                    actions={
                      <Switch
                        checked={pointer().autoEvolveEnabled}
                        disabled={Boolean(busyAction())}
                        aria-label={t("rsi.policy.auto_evolve_label")}
                        onChange={(checked) => void setLearning(checked)}
                      />
                    }
                  />

                  <SettingsRow
                    data-ui="rsi-trigger-cadence-row"
                    title={
                      <span class="rsi-row-title-inline">
                        <span>{t("rsi.policy.trigger_cadence_label")}</span>
                        <Badge tone={triggerReadinessTone(pointer().triggerReadiness.reason)}>
                          {triggerReadinessLabel(pointer().triggerReadiness.reason)}
                        </Badge>
                      </span>
                    }
                    desc={t("rsi.policy.trigger_cadence_description")}
                    meta={
                      <span class="rsi-trigger-progress" data-ui="rsi-trigger-progress">
                        <span>
                          {pointer().scope === "global"
                            ? t("rsi.trigger.progress_global", {
                                winElapsed: pointer().triggerReadiness.windowElapsedHours.toLocaleString(localeTag()),
                                winReq: pointer().triggerReadiness.windowRequiredHours.toLocaleString(localeTag()),
                                days: pointer().triggerReadiness.activeDays.toLocaleString(localeTag()),
                                reqDays: pointer().triggerReadiness.requiredActiveDays.toLocaleString(localeTag()),
                                occ: pointer().triggerReadiness.newOccurrences.toLocaleString(localeTag()),
                                reqOcc: pointer().triggerReadiness.requiredOccurrences.toLocaleString(localeTag()),
                                proj: pointer().triggerReadiness.qualifyingProjects.toLocaleString(localeTag()),
                                reqProj: pointer().triggerReadiness.requiredProjects.toLocaleString(localeTag()),
                                sig: pointer().triggerReadiness.recurringSignals.toLocaleString(localeTag()),
                                reqSig: pointer().triggerReadiness.requiredSignals.toLocaleString(localeTag()),
                              })
                            : t("rsi.trigger.progress_project", {
                                winElapsed: pointer().triggerReadiness.windowElapsedHours.toLocaleString(localeTag()),
                                winReq: pointer().triggerReadiness.windowRequiredHours.toLocaleString(localeTag()),
                                days: pointer().triggerReadiness.activeDays.toLocaleString(localeTag()),
                                reqDays: pointer().triggerReadiness.requiredActiveDays.toLocaleString(localeTag()),
                                occ: pointer().triggerReadiness.newOccurrences.toLocaleString(localeTag()),
                                reqOcc: pointer().triggerReadiness.requiredOccurrences.toLocaleString(localeTag()),
                                sig: pointer().triggerReadiness.recurringSignals.toLocaleString(localeTag()),
                                reqSig: pointer().triggerReadiness.requiredSignals.toLocaleString(localeTag()),
                              })}
                        </span>
                        <Show when={windowTiming(pointer().triggerReadiness)}>
                          {(timing) => <span> · {timing()}</span>}
                        </Show>
                      </span>
                    }
                    align="center"
                    actions={
                      <div class="rsi-trigger-controls">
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
                    }
                  />

                  <Show when={pointer().scope === "project"}>
                    <SettingsRow
                      title={t("rsi.policy.projectActivation")}
                      desc={t("rsi.policy.requirements", {
                        development: data().evalBank.automaticDevelopment.toLocaleString(localeTag()),
                        holdout: data().evalBank.automaticHoldout.toLocaleString(localeTag()),
                      })}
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
                    title={
                      <span class="rsi-row-title-inline">
                        <span>{t("rsi.policy.builtin_tools_label")}</span>
                        <Show when={!pointer().allowBuiltinToolEvolution}>
                          <Badge tone="neutral">{t("rsi.policy.builtin_tools_protected_badge")}</Badge>
                        </Show>
                      </span>
                    }
                    desc={t("rsi.policy.builtin_tools_description")}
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
                    title={t("rsi.policy.daily_budget_label")}
                    desc={t("rsi.policy.daily_budget_description", {
                      spent: usd().format(pointer().spentTodayUsd),
                      limit: usd().format(pointer().dailyBudgetUsd),
                    })}
                    meta={t("rsi.budget.summary_detail", {
                      reserved: usd().format(pointer().reservedBudgetUsd),
                      pending: usd().format(pointer().uncertainMicro / 1e6),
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
                              aria-label={t("rsi.policy.daily_budget_label")}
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

                  <SettingsRow
                    title={t("rsi.rollback.label")}
                    desc={t("rsi.rollback.description")}
                    align="center"
                    actions={
                      <div class="rsi-genome-inline-control">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          disabled={Boolean(busyAction()) || pointer().activeCommit === pointer().lastKnownGoodCommit}
                          data-ui="rsi-rollback-lkg"
                          onClick={() =>
                            void runAction("rollback-lkg", () =>
                              rollbackRsiGenome({
                                ...identity(),
                                reason: t("rsi.rollback.to_lkg"),
                                targetActivationID: "last_known_good",
                              }),
                            )
                          }
                        >
                          <Icon name="rotate-left" size="compact" />
                          <span>{t("rsi.rollback.to_lkg")}</span>
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          disabled={Boolean(busyAction())}
                          data-ui="rsi-rollback-factory"
                          onClick={() =>
                            void runAction("rollback-factory", () =>
                              rollbackRsiGenome({
                                ...identity(),
                                reason: t("rsi.rollback.to_factory"),
                                targetActivationID: "factory",
                              }),
                            )
                          }
                        >
                          <Icon name="permission-workspace-auto" size="compact" />
                          <span>{t("rsi.rollback.to_factory")}</span>
                        </Button>
                      </div>
                    }
                  />
                </SettingsSurface>
              </SettingsGroup>

              <Disclosure.Root
                class="rsi-qualification-disclosure rsi-proactive-cues-disclosure"
                variant="surface"
                size="md"
                data-ui="rsi-proactive-cues"
              >
                <Disclosure.Trigger indicatorPosition="end" class="rsi-qualification-trigger">
                  <span class="rsi-qualification-trigger__title">
                    <Icon name="mission" size="standard" />
                    <span>{t("rsi.proactive.panel_title")}</span>
                    <Show when={liveScenarioIDs().size > 0}>
                      <Badge tone="accent" size="sm">
                        {liveScenarioIDs().size.toLocaleString(localeTag())}
                      </Badge>
                    </Show>
                  </span>
                </Disclosure.Trigger>
                <Disclosure.Content class="rsi-qualification-body">
                  <div class="rsi-proactive-cues-head">
                    <div class="rsi-proactive-cues-copy">
                      <strong>{t("rsi.proactive.enable_label")}</strong>
                      <span class="rsi-genome-stat-meta">{t("rsi.proactive.enable_description")}</span>
                    </div>
                    <Switch
                      checked={rsiProactiveBubblesEnabled()}
                      data-ui="rsi-proactive-bubbles-toggle"
                      aria-label={t("rsi.proactive.enable_label")}
                      onChange={setRsiProactiveBubblesEnabled}
                    />
                  </div>
                  <div class="rsi-proactive-scenario-grid">
                    <For each={RSI_PROACTIVE_SCENARIOS}>
                      {(scenario) => {
                        const detected = () => liveScenarioIDs().has(scenario.id)
                        return (
                          <div
                            class="rsi-proactive-scenario-card"
                            data-scenario={scenario.id}
                            data-detected={String(detected())}
                          >
                            <div class="rsi-proactive-scenario-card__head">
                              <span class="rsi-proactive-scenario-card__badge-group">
                                <Badge tone={detected() ? scenario.tone : "neutral"} size="sm">
                                  {t(scenario.badgeKey)}
                                </Badge>
                                <Show when={detected()}>
                                  <Badge tone="ok" size="sm">
                                    {t("rsi.proactive.live_detected")}
                                  </Badge>
                                </Show>
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                tone="neutral"
                                data-ui={`rsi-preview-scenario-${scenario.id}`}
                                onClick={() =>
                                  triggerProactivePreview(scenario.id, {
                                    scope: effectiveScope(),
                                    projectDirectory: projectDirectory(),
                                  })
                                }
                              >
                                <Icon name="run" size="compact" />
                                <span>{t("rsi.proactive.preview_animation")}</span>
                              </Button>
                            </div>
                            <strong class="rsi-proactive-scenario-card__title">{t(scenario.titleKey)}</strong>
                            <p class="rsi-genome-item-summary">{t(scenario.bodyKey)}</p>
                          </div>
                        )
                      }}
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
                    runAction("qualify", () => triggerRsiEvolution({ ...identity(), mode: "qualify", qualification }))
                  }
                />
              </Show>

              <SettingsGroup
                class="rsi-explorer-group"
                title={t("rsi.explorer.title")}
                description={t("rsi.explorer.description")}
              >
                <SettingsSurface>
                  <Tabs value={subTab()} onValueChange={(next) => setSubTab(next as RsiDockSubTab)}>
                    <TabList ref={setExplorer} size="md" tone="neutral" data-ui="rsi-explorer-tabs">
                      <Tab value="skills" size="md" tone="neutral" data-ui="rsi-tab-skills">
                        {t("rsi.tabs.skills")} ({data().skills.length.toLocaleString(localeTag())})
                      </Tab>
                      <Tab value="expert_squads" size="md" tone="neutral" data-ui="rsi-tab-expert-squads">
                        {t("rsi.tabs.expert_squads")} ({data().expertSquads.length.toLocaleString(localeTag())})
                      </Tab>
                      <Tab value="generations" size="md" tone="neutral" data-ui="rsi-tab-generations">
                        {t("rsi.tabs.generations")} ({data().recentGenerations.length.toLocaleString(localeTag())})
                      </Tab>
                      <Tab value="assets" size="md" tone="neutral" data-ui="rsi-tab-assets">
                        {t("rsi.tabs.assets")} ({data().assets.length.toLocaleString(localeTag())})
                      </Tab>
                      <Tab value="operations" size="md" tone="neutral" data-ui="rsi-tab-operations">
                        {t("rsi.tabs.operations")} ({data().operations.length.toLocaleString(localeTag())})
                      </Tab>
                      <Tab value="friction" size="md" tone="neutral" data-ui="rsi-tab-friction">
                        {t("rsi.tabs.friction")} ({data().frictionClusters.length.toLocaleString(localeTag())})
                      </Tab>
                      <Tab value="logs" size="md" tone="neutral" data-ui="rsi-tab-logs">
                        {t("rsi.tabs.logs")} ({data().recentLogs.length.toLocaleString(localeTag())})
                      </Tab>
                    </TabList>

                    <TabPanel value="skills" class="rsi-genome-tabpanel">
                      <Show
                        when={data().skills.length > 0}
                        fallback={
                          <SettingsEmpty>
                            {t("rsi.skill.empty")}{" "}
                            {effectiveScope() === "global" ? t("rsi.reason.projectOnly") : t("rsi.reason.sourceHelp")}
                          </SettingsEmpty>
                        }
                      >
                        <div class="rsi-genome-card-list" data-ui="rsi-skills-list">
                          <For each={data().skills}>
                            {(item: RsiSkillItem) => (
                              <article class="rsi-genome-item-card" data-skill={item.skillName}>
                                <div class="rsi-genome-item-head">
                                  <div class="rsi-genome-item-title">
                                    <strong>{item.skillName}</strong>
                                    <Badge tone={lifecycleTone(item.lifecycle)}>{lifecycleLabel(item.lifecycle)}</Badge>
                                    <Badge tone={item.scope === "global" ? "accent" : "neutral"}>
                                      {item.scope === "global" ? t("rsi.scope.global") : t("rsi.scope.project")}
                                    </Badge>
                                  </div>
                                  <div class="rsi-genome-item-actions">
                                    <Show when={item.lifecycle !== "active"}>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        tone="neutral"
                                        disabled={Boolean(busyAction())}
                                        onClick={() =>
                                          void runAction(`skill-activate-${item.skillName}`, async () => {
                                            const operation = await applyRsiSkillAction({
                                              ...identity(item.scope),
                                              skillName: item.skillName,
                                              action: "activate",
                                            })
                                            return operation
                                          })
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
                                          void runAction(`skill-promote-${item.skillName}`, async () => {
                                            const operation = await applyRsiSkillAction({
                                              ...identity("global"),
                                              source: identity("project").expected,
                                              skillName: item.skillName,
                                              action: "promote_global",
                                            })
                                            return operation
                                          })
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
                                          void runAction(`skill-archive-${item.skillName}`, async () => {
                                            const operation = await applyRsiSkillAction({
                                              ...identity(item.scope),
                                              skillName: item.skillName,
                                              action: "archive",
                                            })
                                            return operation
                                          })
                                        }
                                      >
                                        {t("rsi.skill.archive")}
                                      </Button>
                                    </Show>
                                  </div>
                                </div>

                                <Show when={item.description}>
                                  <p class="rsi-genome-item-summary">{item.description}</p>
                                </Show>

                                <div class="rsi-genome-metrics-row">
                                  <span>
                                    {t("rsi.skill.invocations")}:{" "}
                                    <strong>{item.invocations.toLocaleString(localeTag())}</strong>
                                  </span>
                                  <span>
                                    {t("rsi.skill.win_rate")}: <strong>{formatPercent(item.winRate)}</strong>
                                  </span>
                                  <span>
                                    {t("rsi.skill.outcomes", {
                                      helped: item.helpedCount,
                                      failed: item.failedCount,
                                    })}
                                  </span>
                                  <span>
                                    {t("rsi.skill.associations", {
                                      count: item.associations.toLocaleString(localeTag()),
                                    })}
                                  </span>
                                  <span>
                                    {t("rsi.skill.paired", {
                                      count: item.pairedSamples.toLocaleString(localeTag()),
                                      delta:
                                        item.contribution === null
                                          ? t("rsi.skill.unmeasured")
                                          : new Intl.NumberFormat(localeTag(), {
                                              style: "percent",
                                              signDisplay: "exceptZero",
                                              maximumFractionDigits: 1,
                                            }).format(item.contribution),
                                    })}
                                  </span>
                                  <code title={item.bundleOID}>{item.bundleOID.slice(0, 10)}</code>
                                </div>
                              </article>
                            )}
                          </For>
                        </div>
                      </Show>
                    </TabPanel>

                    <TabPanel value="expert_squads" class="rsi-genome-tabpanel">
                      <Show
                        when={data().expertSquads.length > 0}
                        fallback={<SettingsEmpty>{t("rsi.expert_squad.empty")}</SettingsEmpty>}
                      >
                        <div class="rsi-genome-card-list" data-ui="rsi-expert-squads-list">
                          <For each={data().expertSquads}>
                            {(squad: RsiExpertSquadItem) => (
                              <article class="rsi-genome-item-card" data-expert-squad={squad.id}>
                                <div class="rsi-genome-item-head">
                                  <div class="rsi-genome-item-title">
                                    <strong>{squad.name}</strong>
                                    <code>{`${squad.namespace}/${squad.id}`}</code>
                                    <Badge tone="neutral">{`v${squad.version}`}</Badge>
                                    <Badge tone={tierTone(squad.tier)}>{tierLabel(squad.tier)}</Badge>
                                    <Badge tone={squad.scope === "global" ? "accent" : "neutral"}>
                                      {squad.scope === "global" ? t("rsi.scope.global") : t("rsi.scope.project")}
                                    </Badge>
                                    <For each={squad.productPillars}>
                                      {(pillar) => (
                                        <Badge tone="ok">
                                          {pillar === "code"
                                            ? t("rsi.expert_squad.pillar_code")
                                            : t("rsi.expert_squad.pillar_work")}
                                        </Badge>
                                      )}
                                    </For>
                                  </div>
                                  <div class="rsi-genome-item-actions">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      tone="neutral"
                                      data-ui={`rsi-squad-manifest-${squad.id}`}
                                      onClick={() => {
                                        setSubTab("assets")
                                        openAssetEditor(`expert-squads/${squad.id}/expert-squad.jsonc`)
                                      }}
                                    >
                                      {t("rsi.expert_squad.inspect_manifest")}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      tone="neutral"
                                      data-ui={`rsi-squad-files-${squad.id}`}
                                      onClick={() => {
                                        setAssetFilter(`expert-squads/${squad.id}/`)
                                        setSubTab("assets")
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
                                </div>

                                <Show when={squad.description}>
                                  <p class="rsi-genome-item-summary">{squad.description}</p>
                                </Show>

                                <p class="rsi-genome-item-summary">
                                  <strong>{t("rsi.expert_squad.selector_label")}: </strong>
                                  {squad.selectorSummary}
                                </p>

                                <div class="rsi-genome-metrics-row">
                                  <span>
                                    {t("rsi.expert_squad.metrics", {
                                      agents: squad.agentCount.toLocaleString(localeTag()),
                                      workflows: squad.workflowCount.toLocaleString(localeTag()),
                                      capabilitySets: squad.capabilitySetCount.toLocaleString(localeTag()),
                                      configFields: squad.configurationFieldCount.toLocaleString(localeTag()),
                                      publishers: squad.artifactPublisherCount.toLocaleString(localeTag()),
                                      skills: squad.skillCount.toLocaleString(localeTag()),
                                      tools: squad.toolCount.toLocaleString(localeTag()),
                                      mcp: squad.mcpCount.toLocaleString(localeTag()),
                                    })}
                                  </span>
                                  <span>{formatBytes(squad.totalBytes)}</span>
                                  <code title={squad.packageDigest}>{squad.packageDigest.slice(0, 10)}</code>
                                </div>

                                <div class="rsi-squad-detail-grid">
                                  <div class="rsi-squad-sublist">
                                    <strong>
                                      {t("rsi.expert_squad.agents_heading")} ({squad.agentCount.toLocaleString(localeTag())})
                                    </strong>
                                    <div class="rsi-squad-chip-row">
                                      <For each={squad.agents}>
                                        {(agent) => (
                                          <span class="rsi-squad-detail-item" title={agent.description ?? agent.id}>
                                            <code>{agent.id}</code>
                                            <span>{agent.label}</span>
                                            <Badge tone="neutral">{agent.baseRole}</Badge>
                                            <span class="rsi-genome-stat-meta">
                                              {t("rsi.expert_squad.caps_count", {
                                                count: agent.capabilityRefCount.toLocaleString(localeTag()),
                                              })}
                                              <Show when={agent.hasPrompt}>
                                                {" · "}
                                                {t("rsi.expert_squad.prompt_bound")}
                                              </Show>
                                            </span>
                                          </span>
                                        )}
                                      </For>
                                    </div>
                                  </div>

                                  <Show when={squad.workflows.length > 0}>
                                    <div class="rsi-squad-sublist">
                                      <strong>
                                        {t("rsi.expert_squad.workflows_heading")} (
                                        {squad.workflowCount.toLocaleString(localeTag())})
                                      </strong>
                                      <div class="rsi-squad-chip-row">
                                        <For each={squad.workflows}>
                                          {(workflow) => (
                                            <span class="rsi-squad-detail-item" title={workflow.description}>
                                              <code>{workflow.id}</code>
                                              <span>{workflow.label}</span>
                                              <Show when={workflow.strategy}>
                                                {(strategy) => <Badge tone="accent">{strategy()}</Badge>}
                                              </Show>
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
                                </div>
                              </article>
                            )}
                          </For>
                        </div>
                      </Show>
                    </TabPanel>

                    <TabPanel value="generations" class="rsi-genome-tabpanel">
                      <RsiLineageView
                        pointer={activePointer()!}
                        lineage={data().lineage}
                        compare={inspectGenerationDiff}
                        refresh={refresh}
                      />
                      <Show
                        when={data().recentGenerations.length > 0}
                        fallback={<SettingsEmpty>{t("rsi.generation.empty")}</SettingsEmpty>}
                      >
                        <div class="rsi-genome-card-list" data-ui="rsi-generations-list">
                          <For each={data().recentGenerations}>
                            {(gen: RsiGenerationItem) => (
                              <article class="rsi-genome-item-card" data-commit={gen.commitSha}>
                                <div class="rsi-genome-item-head">
                                  <div class="rsi-genome-item-title">
                                    <code>{shortSha(gen.commitSha)}</code>
                                    <strong>{gen.title}</strong>
                                    <Badge tone={tierTone(gen.tier)}>{tierLabel(gen.tier)}</Badge>
                                    <Badge tone={generationStatusTone(gen.status)}>
                                      {generationStatusLabel(gen.status)}
                                    </Badge>
                                    <Show when={gen.isActive}>
                                      <Badge tone="ok">{t("rsi.generation.active")}</Badge>
                                    </Show>
                                    <Show when={data().eliteCommits.includes(gen.commitSha)}>
                                      <Badge tone="accent">{t("rsi.generation.elite")}</Badge>
                                    </Show>
                                    <Show when={gen.evaluationStatus === "unevaluated"}>
                                      <Badge tone="neutral">{t("rsi.generation.unevaluated")}</Badge>
                                    </Show>
                                    <Show when={gen.criticVerdict === "inconclusive"}>
                                      <Badge tone="warn">{t("rsi.generation.critic_inconclusive")}</Badge>
                                    </Show>
                                  </div>

                                  <div class="rsi-genome-item-actions">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      tone="neutral"
                                      onClick={() => inspectGenerationDiff(gen.commitSha)}
                                    >
                                      <Icon name="git-compare" size="compact" />
                                      <span>{t("rsi.generation.view_diff")}</span>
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
                                        variant="outline"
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
                                        <Icon name="rotate-left" size="compact" />
                                        <span>{t("rsi.generation.switch_to")}</span>
                                      </Button>
                                    </Show>
                                  </div>
                                </div>

                                <Show when={gen.modules.length > 0}>
                                  <div class="rsi-genome-scope-pills">
                                    <For each={gen.modules}>
                                      {(mod) => <Badge tone="neutral">{moduleLabel(mod)}</Badge>}
                                    </For>
                                  </div>
                                </Show>

                                <div class="rsi-genome-version-notes">
                                  <span class="rsi-genome-stat-label">{t("rsi.version_notes.label")}</span>
                                  <p class="rsi-genome-item-summary">{gen.versionNotes || gen.hypothesis}</p>
                                </div>

                                <div class="rsi-genome-metrics-row">
                                  <span>{originLabel(gen.origin)}</span>
                                  <span>
                                    {t("rsi.generation.dev_pass")}: <strong>{formatPercent(gen.passRate)}</strong>
                                  </span>
                                  <span>
                                    {t("rsi.generation.holdout_pass")}:{" "}
                                    <strong>{formatPercent(gen.holdoutPassRate)}</strong>
                                  </span>
                                  <span>{formatBytes(gen.genomeBytes)}</span>
                                  <span>{formatTimestamp(gen.timeCreated)}</span>
                                </div>
                              </article>
                            )}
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
                    </TabPanel>

                    <TabPanel value="assets" class="rsi-genome-tabpanel">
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
                            <span>{t("rsi.assets.builtin_excluded_note")}</span>
                          </p>
                        </Show>
                      </div>

                      <div class="rsi-genome-asset-list" data-ui="rsi-assets-list">
                        <For each={filteredAssets()}>
                          {(entry: RsiAssetFileEntry) => (
                            <div class="rsi-genome-asset-row" data-asset-path={entry.path}>
                              <div class="rsi-genome-asset-meta">
                                <code>{entry.path}</code>
                                <Badge tone={tierTone(entry.tier)}>{tierLabel(entry.tier)}</Badge>
                                <Badge tone={entry.effectiveSource === "factory" ? "neutral" : "accent"}>
                                  {assetSourceLabel(entry.effectiveSource)}
                                </Badge>
                                <span class="rsi-genome-stat-meta">{formatBytes(entry.bytes)}</span>
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                tone="neutral"
                                onClick={() => openAssetEditor(entry.path)}
                              >
                                <Icon name="inspect" size="compact" />
                                <span>{t("rsi.assets.inspect_edit")}</span>
                              </Button>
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
                                      <Badge tone={tierTone(asset().tier)}>{tierLabel(asset().tier)}</Badge>
                                      <Badge tone={asset().effectiveSource === "factory" ? "neutral" : "accent"}>
                                        {assetSourceLabel(asset().effectiveSource)}
                                      </Badge>
                                    </div>
                                    <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={closeEditor}>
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
                                        onClick={() => void runAction("reset-asset", () => saveAsset(asset(), true))}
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
                    </TabPanel>

                    <TabPanel value="operations" class="rsi-genome-tabpanel">
                      <Show
                        when={data().plans.length > 0 || data().operations.length > 0}
                        fallback={<SettingsEmpty>{t("rsi.operations.empty")}</SettingsEmpty>}
                      >
                        <Show when={data().plans.length > 0}>
                          <section class="rsi-subsection">
                            <div class="rsi-subsection-head">
                              <strong>{t("rsi.operations.plans_heading")}</strong>
                            </div>
                            <div class="rsi-genome-card-list" data-ui="rsi-plans-list">
                              <Key each={data().plans} by="id">
                                {(plan) => (
                                  <article class="rsi-genome-item-card">
                                    <div class="rsi-genome-item-head">
                                      <div class="rsi-genome-item-title">
                                        <strong>{t("rsi.plan.label")}</strong>
                                        <code class="rsi-mono-pill" title={plan().id}>
                                          {plan().id.slice(0, 8)}
                                        </code>
                                        <Badge tone={plan().state === "passed" ? "ok" : "neutral"}>
                                          {t(`rsi.plan.${plan().state}`)}
                                        </Badge>
                                      </div>
                                      <span class="rsi-genome-stat-meta">
                                        {t("rsi.plan.pairs", {
                                          base: plan().base.toLocaleString(localeTag()),
                                          candidate: plan().candidate.toLocaleString(localeTag()),
                                          total: plan().total.toLocaleString(localeTag()),
                                        })}
                                      </span>
                                    </div>
                                    <div class="rsi-genome-metrics-row">
                                      <For each={plan().verifiers}>
                                        {(kind) => <Badge tone="neutral">{t(`rsi.verifier.${kind}`)}</Badge>}
                                      </For>
                                      <Show when={plan().reason && plan().reason !== plan().state}>
                                        <span title={plan().reason ?? undefined}>
                                          {reasonLabel(plan().reason!) ?? t("rsi.reason.details")}
                                        </span>
                                      </Show>
                                    </div>
                                    <RsiOperationDetails id={plan().operationID} planID={plan().id} revision={plan()} />
                                  </article>
                                )}
                              </Key>
                            </div>
                          </section>
                        </Show>

                        <Show when={data().operations.length > 0}>
                          <section class="rsi-subsection">
                            <div class="rsi-subsection-head">
                              <strong>{t("rsi.operations.recent_heading")}</strong>
                            </div>
                            <div class="rsi-genome-card-list" data-ui="rsi-operations-list">
                              <Key each={data().operations} by="operationID">
                                {(operation) => (
                                  <article class="rsi-genome-item-card">
                                    <div class="rsi-genome-item-head">
                                      <div class="rsi-genome-item-title">
                                        <Badge tone={operationBadgeTone(operation().state)}>
                                          {outcomeTitle(operation().state)}
                                        </Badge>
                                        <span class="rsi-operation-row__detail" title={operation().reasonCode}>
                                          {operationDetail(operation()) || outcomeTitle(operation().state)}
                                        </span>
                                        <code class="rsi-mono-pill">{operation().operationID.slice(0, 8)}</code>
                                      </div>
                                      <div class="rsi-genome-item-actions">
                                        <span class="rsi-genome-stat-meta">
                                          {usd().format(operation().costMicro / 1e6)}
                                        </span>
                                        <Show when={operation().state === "running" || operation().state === "queued"}>
                                          <Button
                                            tone="neutral"
                                            size="sm"
                                            variant="outline"
                                            onClick={() =>
                                              void runAction("cancel", async () => {
                                                return await cancelRsiOperation(operation().operationID, identity())
                                              })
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
                          </section>
                        </Show>
                      </Show>
                    </TabPanel>

                    <TabPanel value="friction" class="rsi-genome-tabpanel">
                      <Show
                        when={data().frictionClusters.length > 0}
                        fallback={<SettingsEmpty>{t("rsi.friction.empty")}</SettingsEmpty>}
                      >
                        <div class="rsi-genome-card-list" data-ui="rsi-friction-list">
                          <For each={data().frictionClusters}>
                            {(cluster: RsiFrictionCluster) => (
                              <article class="rsi-genome-item-card">
                                <div class="rsi-genome-item-head">
                                  <div class="rsi-genome-item-title">
                                    <strong>{frictionKindLabel(cluster.kind)}</strong>
                                    <Badge
                                      tone={
                                        cluster.severity === "high"
                                          ? "bad"
                                          : cluster.severity === "medium"
                                            ? "warn"
                                            : "neutral"
                                      }
                                    >
                                      {frictionSeverityLabel(cluster.severity)}
                                    </Badge>
                                  </div>
                                  <span class="rsi-genome-stat-meta">{formatTimestamp(cluster.latestAt)}</span>
                                </div>
                                <p class="rsi-genome-item-summary">{cluster.summary}</p>
                                <div class="rsi-genome-metrics-row">
                                  <span>
                                    {tc("rsi.friction.occurrences", cluster.occurrences, {
                                      count: cluster.occurrences.toLocaleString(localeTag()),
                                    })}
                                  </span>
                                  <span>
                                    {tc("rsi.friction.projects", cluster.projectCount, {
                                      count: cluster.projectCount.toLocaleString(localeTag()),
                                    })}
                                  </span>
                                  <code>{cluster.fingerprint.slice(0, 12)}</code>
                                </div>
                              </article>
                            )}
                          </For>
                        </div>
                      </Show>
                    </TabPanel>

                    <TabPanel value="logs" class="rsi-genome-tabpanel">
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
                                <article class="rsi-genome-item-card" data-log-action={entry.action}>
                                  <div class="rsi-genome-item-head">
                                    <div class="rsi-genome-item-title">
                                      <Badge tone={auditStatusTone(entry.status)}>
                                        {auditStatusLabel(entry.status)}
                                      </Badge>
                                      <Badge tone="accent">{auditActionLabel(entry.action)}</Badge>
                                      <Badge tone="neutral">{auditActorLabel(entry.actor)}</Badge>
                                      <strong>{entry.title}</strong>
                                    </div>
                                    <span class="rsi-genome-stat-meta">{formatTimestamp(entry.timeCreated)}</span>
                                  </div>

                                  <p class="rsi-genome-item-summary">
                                    #{entry.seq.toLocaleString(localeTag())} ·{" "}
                                    {reasonLabel(entry.summary) ?? entry.summary}
                                  </p>
                                  <Show when={entry.operationID}>{(id) => <RsiOperationDetails id={id()} />}</Show>

                                  <div class="rsi-genome-metrics-row">
                                    <Show when={entry.modules.length > 0}>
                                      <span class="rsi-genome-scope-pills">
                                        <For each={entry.modules}>
                                          {(mod) => <Badge tone="neutral">{moduleLabel(mod)}</Badge>}
                                        </For>
                                      </span>
                                    </Show>
                                    <Show when={entry.previousCommitSha || entry.commitSha}>
                                      <code>
                                        {entry.previousCommitSha
                                          ? `${shortSha(entry.previousCommitSha)} → ${shortSha(entry.commitSha ?? "")}`
                                          : shortSha(entry.commitSha ?? "")}
                                      </code>
                                    </Show>
                                    <Show when={entry.costUsd > 0}>
                                      <span>{usd().format(entry.costUsd)}</span>
                                    </Show>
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
                    </TabPanel>
                  </Tabs>
                </SettingsSurface>
              </SettingsGroup>
            </>
          )
        })()}
      </Show>
    </SettingsPanel>
  )
}
