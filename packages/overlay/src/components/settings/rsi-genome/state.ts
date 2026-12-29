import { createRevision } from "../../../utils/operation-revision"
import { createStore } from "solid-js/store"
import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { captureApiAuthority } from "../../../services/api"
import { activeProjectDirectory } from "../../../services/project-directory"
import { rsiDockOpen } from "../../../store/rsi-dock"
import {
  type RsiAssetContentResponse, type RsiAssetKind, type RsiAuditAction, type RsiAuditLogItem,
  type RsiConversationSummary, type RsiScope, type RsiTier, type RsiViewIdentity,
} from "../../../services/rsi-genome"
import { createRsiControl } from "../rsi-control"
import { localeTag, t } from "../../../utils/i18n"
import {
  type DiffLoadState, type AssetSubmission, type AssetEditorState, ALL_MODULES, type TriggerKey,
  MAX_RSI_DAILY_BUDGET_USD, isBudgetDraftDirty, isTriggerPolicyDirty,
} from "./model"

export function createGenomeState() {
  const refs: { panelRoot?: HTMLDivElement } = {}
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
    watchOperation,
    runAction,
    identity,
    setLearning,
    curate,
  } = createRsiControl(projectDirectory, rsiDockOpen)

  const [conversations, setConversations] = createSignal<RsiConversationSummary[]>([])
  const [historyError, setHistoryError] = createSignal<unknown>(null)
  const [settingsOpen, setSettingsOpen] = createSignal(false)
  const [devOpen, setDevOpen] = createSignal(false)
  const [operationsOpen, setOperationsOpen] = createSignal(false)
  const [logsOpen, setLogsOpen] = createSignal(false)
  const [assetsOpen, setAssetsOpen] = createSignal(false)
  const [maxTier, setMaxTier] = createSignal<RsiTier>(2)
  const [selectedModules, setSelectedModules] = createSignal<RsiAssetKind[]>([...ALL_MODULES])
  const [logActionFilter, setLogActionFilter] = createSignal<RsiAuditAction | "all">("all")
  const [filteredLogs, setFilteredLogs] = createSignal<RsiAuditLogItem[]>([])
  const [beforeSeq, setBeforeSeq] = createSignal<number | null>(null)
  const [logsBusy, setLogsBusy] = createSignal(false)
  const [logError, setLogError] = createSignal<unknown>(null)
  const [conflict, setConflict] = createSignal<RsiAssetContentResponse>()
  const [saving, setSaving] = createSignal<AssetSubmission>()
  const [earlierSaved, setEarlierSaved] = createSignal(false)
  const [assetFeedback, setAssetFeedback] = createSignal<{
    tone: "error" | "warning" | "info"
    title: string
    message?: string
    detail?: string
    operationID?: string
    reasonCode?: string
    costMicro?: number
  } | null>(null)
  let edits = createRevision()
  let editorView: RsiViewIdentity | undefined
  let logsSequence = 0
  let logsController: AbortController | undefined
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
  const [authoredTitle, setAssetCommitTitle] = createSignal<string>()
  const assetCommitTitle = () => {
    const state = assetState()
    return authoredTitle() ?? (state.status === "ready" ? t("rsi.assets.default_commit_title", { path: state.asset.path }) : "")
  }
  const drafts = new Map<
    string,
    {
      asset: RsiAssetContentResponse
      content: string
      title?: string
      edits: ReturnType<typeof createRevision>
      submission?: AssetSubmission
    }
  >()
  function draftKey(owner: RsiViewIdentity, path: string) {
    return JSON.stringify([owner.gatewayInstanceID, owner.authorityRevision, owner.scopeKey, owner.projectID, path])
  }
  function rememberDraft(asset: RsiAssetContentResponse, submission = saving()) {
    if (!editorView) return
    const key = draftKey(editorView, asset.path)
    const content = assetDraftContent()
    const title = authoredTitle()
    if (
      !submission &&
      !earlierSaved() &&
      content === asset.content &&
      title === undefined
    )
      drafts.delete(key)
    else drafts.set(key, { asset, content, title, edits, submission })
  }
  let diffRequestSeq = 0
  let assetRequestSeq = 0
  let assetRead: AbortController | undefined
  let diffRead: AbortController | undefined
  let disposed = false

  function switchScope(next: RsiScope) {
    if (next === effectiveScope()) return
    diffRead?.abort()
    diffRequestSeq++
    assetRead?.abort()
    assetRequestSeq++
    batch(() => {
      setScope(next)
      setDiffState({ status: "idle" })
      setAssetState({ status: "idle" })
      setAssetDraftContent("")
      setAssetCommitTitle(undefined)
      setAssetFeedback(null)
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
    disposed = true
    assetRead?.abort()
    ++assetRequestSeq
    diffRead?.abort()
    ++diffRequestSeq
    logsController?.abort()
    ++logsSequence
  })

  createEffect(() => {
    projectDirectory()
    effectiveScope()
    const revision = captureApiAuthority().revision
    untrack(() => {
      const retired = (key: string) => JSON.parse(key)[1] !== revision
      for (const key of drafts.keys()) if (retired(key)) drafts.delete(key)
      for (const key of Object.keys(budgets)) if (retired(key)) setBudget(key, undefined)
      for (const key of Object.keys(triggerDrafts)) if (retired(key)) setTriggerDrafts(key, undefined)
    })
    setAssetCommitTitle(undefined)
    setConversations([])
    setHistoryError(null)
    setLogError(null)
    diffRead?.abort()
    ++diffRequestSeq
    ++logsSequence
    setDiffState({ status: "idle" })
    setSaving()
    setConflict()
    setAssetFeedback(null)
    editorView = undefined
    assetRead?.abort()
    assetRequestSeq++
    setAssetState({ status: "idle" })
  })

  const budgetValue = createMemo(() => {
    const pointer = activePointer()
    if (!pointer) return
    const raw = (budgets[budgetKey()] ?? String(pointer.dailyBudgetUsd)).trim()
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return
    const frac = raw.includes(".") ? raw.slice(raw.indexOf(".") + 1).replace(/0+$/, "") : ""
    if (frac.length > 6) return
    const amount = Number(raw)
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_RSI_DAILY_BUDGET_USD) return
    if (Math.abs(amount * 1_000_000 - Math.round(amount * 1_000_000)) > 1e-6) return
    return amount
  })
  const budgetDirty = createMemo(() => isBudgetDraftDirty(budgetValue(), activePointer()?.dailyBudgetUsd))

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
  const triggerDirty = createMemo(() => isTriggerPolicyDirty(triggerValues(), activePointer()?.triggerPolicy))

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
    if (disposed || !activePointer()) return false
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

  return {
    refs, projectDirectory, overviewState, readyData, activePointer, effectiveScope, refresh, busyAction,
    actionBanner, setActionBanner, watchOperation, runAction, identity, setLearning, curate, conversations,
    setConversations, historyError, setHistoryError, settingsOpen, setSettingsOpen, devOpen, setDevOpen,
    operationsOpen, setOperationsOpen, logsOpen, setLogsOpen, assetsOpen, setAssetsOpen, maxTier, setMaxTier,
    selectedModules, logActionFilter, setLogActionFilter, filteredLogs, setFilteredLogs, beforeSeq, setBeforeSeq,
    logsBusy, setLogsBusy, logError, setLogError, conflict, setConflict, saving, setSaving, earlierSaved,
    setEarlierSaved, assetFeedback, setAssetFeedback, expandedLogIds, setExpandedLogIds, budgets, setBudget, budgetKey, triggerDrafts,
    setTriggerDrafts, triggerKey, usd, diffState, setDiffState, assetFilter, setAssetFilter, assetState,
    setAssetState, assetDraftContent, setAssetDraftContent, setAssetCommitTitle, assetCommitTitle, drafts, draftKey,
    rememberDraft, switchScope, toggleTargetModule, budgetValue, budgetDirty, triggerText, triggerAmount,
    triggerValues, triggerDirty, view, current,
    get edits() { return edits },
    set edits(value: typeof edits) { edits = value },
    get editorView() { return editorView },
    set editorView(value: typeof editorView) { editorView = value },
    get logsSequence() { return logsSequence },
    set logsSequence(value: typeof logsSequence) { logsSequence = value },
    get logsController() { return logsController },
    set logsController(value: typeof logsController) { logsController = value },
    get lastHandledNavNonce() { return lastHandledNavNonce },
    set lastHandledNavNonce(value: typeof lastHandledNavNonce) { lastHandledNavNonce = value },
    get diffRequestSeq() { return diffRequestSeq },
    set diffRequestSeq(value: typeof diffRequestSeq) { diffRequestSeq = value },
    get assetRequestSeq() { return assetRequestSeq },
    set assetRequestSeq(value: typeof assetRequestSeq) { assetRequestSeq = value },
    get assetRead() { return assetRead },
    set assetRead(value: typeof assetRead) { assetRead = value },
    get diffRead() { return diffRead },
    set diffRead(value: typeof diffRead) { diffRead = value },
    get disposed() { return disposed },
    set disposed(value: typeof disposed) { disposed = value },
  }
}
