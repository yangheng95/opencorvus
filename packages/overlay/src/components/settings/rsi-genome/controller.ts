import { projectDirectoryKey } from "../../../utils/project-directory"
import { createRevision } from "../../../utils/operation-revision"
import { createStore } from "solid-js/store"
import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { activeProjectDirectory } from "../../../services/project-directory"
import { openRsiGatewayConversation } from "../../../services/rsi-gateway-conversation"
import { liveProactiveOpportunities } from "../../../services/rsi-proactive-bubbles"
import { rsiDockNavigation, rsiDockOpen } from "../../../store/rsi-dock"
import {
  editRsiAsset,
  fetchRsiAssetContent,
  fetchRsiConversations,
  fetchRsiGenerationDiff,
  fetchRsiLogs,
  promoteRsiCommit,
  RSI_CONVERSATION_HISTORY_LIMIT,
  type RsiAssetContentResponse,
  type RsiAssetKind,
  type RsiAuditAction,
  type RsiAuditLogItem,
  type RsiConversationSummary,
  type RsiEvolveResponse,
  type RsiScope,
  type RsiTier,
  type RsiViewIdentity,
} from "../../../services/rsi-genome"
import { createRsiControl, pending } from "../rsi-control"
import { resolveDockTarget, summarizeRsiReadiness } from "../rsi-presentation"
import { type RsiInfoEntry } from "../RsiInfoIcon"
import { matchesSearchTerms } from "../../../services/text-search"
import { formatErrorSummary } from "../../../utils/error-details"
import { localeTag, t } from "../../../utils/i18n"
import {
  type DiffLoadState,
  type AssetSubmission,
  type AssetEditorState,
  ALL_MODULES,
  type TriggerKey,
  isBudgetDraftDirty,
  isTriggerPolicyDirty,
} from "./model"
import { shortSha, formatBytes } from "./presentation"

export function createGenomeController() {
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
    const amount = Number(raw)
    if (Number.isFinite(amount)) return amount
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

  async function loadLogs(cursor?: number) {
    const pointer = activePointer()
    if (!pointer || (cursor !== undefined && logsBusy())) return
    const filter = logActionFilter()
    logsController?.abort()
    const controller = (logsController = new AbortController())
    const request = view(++logsSequence)
    setLogsBusy(true)
    setLogError(null)
    try {
      const page = await fetchRsiLogs({
        scope: pointer.scope,
        projectID: request.projectID,
        signal: controller.signal,
        beforeSeq: cursor,
        action: filter === "all" ? undefined : filter,
        limit: 50,
        authority: { revision: request.authorityRevision },
      })
      if (!current(request, logsSequence)) return
      setFilteredLogs((previous) => (cursor ? [...previous, ...page.logs] : page.logs))
      setBeforeSeq(page.nextBeforeSeq)
    } catch (cause) {
      if (current(request, logsSequence)) setLogError(cause)
    } finally {
      if (!disposed && request.requestSequence === logsSequence) setLogsBusy(false)
    }
  }

  const resourceKey = createMemo(() => activePointer() && JSON.stringify([projectDirectory(), view(0)]))
  createEffect(() => {
    resourceKey()
    diffRead?.abort()
    ++diffRequestSeq
    setDiffState({ status: "idle" })
  })
  const logWindow = createMemo(() =>
    settingsOpen() && devOpen() && logsOpen() && resourceKey()
      ? JSON.stringify([resourceKey(), logActionFilter()])
      : undefined,
  )
  createEffect(() => {
    const key = logWindow()
    onCleanup(() => {
      ++logsSequence
      logsController?.abort()
    })
    setLogsBusy(false)
    setLogError(null)
    setFilteredLogs([])
    setBeforeSeq(null)
    setExpandedLogIds({})
    if (key) untrack(() => void loadLogs())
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
    diffRead?.abort()
    const controller = (diffRead = new AbortController())
    const request = view(++diffRequestSeq)
    batch(() => {
      setSettingsOpen(false)
      setDiffState({ status: "loading", commitSha })
    })
    queueMicrotask(() => {
      if (!disposed && !controller.signal.aborted && refs.panelRoot?.isConnected && current(request, diffRequestSeq)) {
        refs.panelRoot.querySelector('[data-ui="rsi-diff-viewer"]')?.scrollIntoView({ block: "start" })
      }
    })
    void fetchRsiGenerationDiff({
      scope: activeScope,
      commitSha,
      baseCommitSha,
      signal: controller.signal,
      projectID: request.projectID,
      authority,
    })
      .then((diff) => {
        if (controller.signal.aborted || request.requestSequence !== diffRequestSeq) return
        if (!current(request, diffRequestSeq)) return setDiffState({ status: "idle" })
        setDiffState({ status: "ready", diff })
      })
      .catch((error) => {
        if (controller.signal.aborted || request.requestSequence !== diffRequestSeq) return
        if (!current(request, diffRequestSeq)) return setDiffState({ status: "idle" })
        setDiffState({ status: "error", commitSha, error })
      })
  }

  createEffect(() => {
    const key = resourceKey()
    untrack(() => {
      const state = assetState()
      if (state.status === "idle") return
      if (!key) {
        assetRead?.abort()
        ++assetRequestSeq
        if (overviewState().status !== "failed") closeEditor()
        return
      }
      if (state.status === "ready" && saving()) return
      openAssetEditor(state.status === "ready" ? state.asset.path : state.path)
    })
  })

  function openAssetEditor(path: string) {
    if (!activePointer()) return
    assetRead?.abort()
    const controller = (assetRead = new AbortController())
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
      signal: controller.signal,
    })
      .then((asset) => {
        if (controller.signal.aborted || !current(request, assetRequestSeq)) return
        batch(() => {
          editorView = request
          const draft = drafts.get(draftKey(request, asset.path))
          const original = draft?.asset ?? asset
          setAssetState({ status: "ready", asset: original })
          setAssetDraftContent(draft?.content ?? asset.content)
          setAssetCommitTitle(draft?.title)
          edits = draft?.edits ?? createRevision()
          setEarlierSaved(false)
          setSaving(draft?.submission)
          if (
            original.deployment.activationID !== asset.deployment.activationID ||
            original.deployment.revision !== asset.deployment.revision
          )
            setConflict(asset)
        })
      })
      .catch((error) => {
        if (controller.signal.aborted || !current(request, assetRequestSeq)) return
        setAssetState({ status: "error", path, error })
      })
  }

  function closeDiff() {
    diffRead?.abort()
    ++diffRequestSeq
    setDiffState({ status: "idle" })
  }

  function editDraft(asset: RsiAssetContentResponse, field: "title" | "content", value: string) {
    edits.advance()
    if (field === "title") setAssetCommitTitle(value)
    else setAssetDraftContent(value)
    rememberDraft(asset)
  }

  function acceptLatest(latest: RsiAssetContentResponse) {
    assetRead?.abort()
    edits.advance()
    editorView = {
      ...view(++assetRequestSeq),
      activationID: latest.deployment.activationID,
      revision: latest.deployment.revision,
    }
    setAssetState({ status: "ready", asset: latest })
    setConflict()
    rememberDraft(latest)
  }

  function closeEditor() {
    assetRead?.abort()
    assetRequestSeq++
    editorView = undefined
    setSaving()
    setConflict()
    setAssetState({ status: "idle" })
  }

  async function reviewLatest(asset: RsiAssetContentResponse) {
    if (!activePointer()) return
    assetRead?.abort()
    const controller = (assetRead = new AbortController())
    const request = view(++assetRequestSeq)
    const owns = () => !controller.signal.aborted && current(request, assetRequestSeq)
    try {
      const latest = await fetchRsiAssetContent({
        scope: asset.scope, projectID: asset.projectID, path: asset.path,
        authority: { revision: request.authorityRevision }, signal: controller.signal,
      })
      if (!owns()) return
      setConflict(latest)
      setSaving()
      refresh()
    } catch (cause) {
      if (owns()) setActionBanner({ tone: "error", titleKey: "rsi.action_failed", detail: formatErrorSummary(cause) })
    }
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
    if (saving()) return
    const key = draftKey(request, asset.path)
    const submission: AssetSubmission = edits.snapshot({
      title: restore ? t("rsi.assets.default_restore_title", { path: asset.path }) : assetCommitTitle().trim(),
      content: restore ? null : assetDraftContent(),
    })
    setEarlierSaved(false)
    setSaving(submission)
    rememberDraft(asset, submission)
    const settleDispatch = (receipt?: AssetSubmission) => {
      const draft = drafts.get(key)
      if (draft?.submission === submission) draft.submission = receipt
      if (saving() === submission) setSaving(receipt)
    }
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
        content: submission.content,
        ...(extraEdits ? { extraEdits } : {}),
        title: submission.title,
      })
      settleDispatch({ ...submission, operationID: op.operationID })
      return op
    } catch (error) {
      settleDispatch()
      if (error instanceof ApiError && error.status === 409 && request.requestSequence === assetRequestSeq)
        return reviewLatest(asset)
      throw error
    }
  }

  watchOperation(() => saving()?.operationID, op => {
    const state = assetState()
    const submission = saving()
    if (state.status !== "ready" || !submission || submission.operationID !== op.operationID) return
    if (op.state === "conflict") {
      setSaving()
      rememberDraft(state.asset)
      void reviewLatest(state.asset)
    } else if (["activated", "staged", "promoted"].includes(op.state)) {
      if (edits.current(submission.revision)) {
        if (editorView) drafts.delete(draftKey(editorView, state.asset.path))
        closeEditor()
      } else {
        setSaving()
        setEarlierSaved(true)
        rememberDraft(state.asset)
      }
    } else if (!pending(op)) {
      setSaving()
      rememberDraft(state.asset)
    }
  })

  createEffect(() => {
    const owner = activePointer()
    if (!owner || !rsiDockOpen()) return
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    void fetchRsiConversations({
      scope: owner.scope,
      projectID: owner.projectID,
      limit: RSI_CONVERSATION_HISTORY_LIMIT,
      authority,
      signal: controller.signal,
    }).then(
      (page) => {
        if (!current()) return
        setConversations(page.conversations)
        setHistoryError(null)
      },
      (cause) => {
        if (current()) setHistoryError(cause)
      },
    )
  })

  createEffect(() => {
    const nav = rsiDockNavigation()
    if (!nav || nav.nonce === lastHandledNavNonce) return
    const currentDir = projectDirectory()
    if (nav.scope === "project" && (!currentDir ||
        (nav.projectDirectory && projectDirectoryKey(nav.projectDirectory) !== projectDirectoryKey(currentDir)))) {
      lastHandledNavNonce = nav.nonce
      setActionBanner({ tone: "error", titleKey: "rsi.project_unavailable", detail: nav.projectID ?? nav.projectDirectory })
      return
    }
    if (nav.scope && nav.scope !== effectiveScope()) {
      switchScope(nav.scope)
      return
    }
    if (!activePointer()) return
    lastHandledNavNonce = nav.nonce
    if (nav.scope === "project" && nav.projectID && activePointer()?.projectID !== nav.projectID) {
      setActionBanner({ tone: "error", titleKey: "rsi.project_unavailable", detail: nav.projectID })
      return
    }
    const route = resolveDockTarget(nav.subTab, Boolean(nav.assetPath))
    batch(() => {
      setSettingsOpen(route.view === "settings")
      if (route.view === "settings") {
        setDevOpen(true)
        setAssetsOpen(route.devTool === "assets")
        setOperationsOpen(route.devTool === "operations")
        setLogsOpen(route.devTool === "logs")
        if (nav.assetPath) openAssetEditor(nav.assetPath)
      }
    })
    const section = route.view === "main" ? route.section : route.devTool
    queueMicrotask(() => {
      if (disposed || !refs.panelRoot?.isConnected || rsiDockNavigation() !== nav || !activePointer()) return
      const destination = section ? refs.panelRoot.querySelector(`#rsi-section-${section}`) : null
      const target = destination ?? refs.panelRoot
      target.scrollIntoView({ block: "start" })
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
        label: t("rsi.info.activation_id"),
        value: pointer.deployment.activationID,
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
          prompts: inventory.prompts.toLocaleString(locale),
          skills: inventory.skills.toLocaleString(locale),
          expertSquads: inventory.expertSquads.toLocaleString(locale),
          microTools: inventory.microTools.toLocaleString(locale),
          hooks: inventory.hooks.toLocaleString(locale),
          meta: inventory.meta.toLocaleString(locale),
        })}`,
      },
      {
        label: t("rsi.info.samples"),
        value: `${data.evalBank.total.toLocaleString(locale)} (${t("rsi.eval_bank.breakdown", {
          hot: data.evalBank.hot.toLocaleString(locale),
          anchor: data.evalBank.anchorHoldout.toLocaleString(locale),
          ood: data.evalBank.oodHoldout.toLocaleString(locale),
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
      { label: t("rsi.info.reserved"), value: usd().format(pointer.reservedBudgetUsd) },
      { label: t("rsi.info.unconfirmed"), value: usd().format(pointer.uncertainMicro / 1e6) },
    ]
  })

  const currentReadiness = createMemo(() => {
    const overview = readyData()
    const pointer = activePointer()
    if (!overview || !pointer) return
    return summarizeRsiReadiness({
      overview,
      pointer,
      scope: pointer.scope,
      opportunities: liveProactiveOpportunities(),
    })
  })

  const pointer = () => activePointer()!
  const data = () => readyData()!
  const targetModules = () => (selectedModules().length < ALL_MODULES.length ? selectedModules() : undefined)

  function openConversation(correlationID?: string) {
    const owner = activePointer()
    if (!owner) return
    openRsiGatewayConversation({
      correlationID,
      scope: owner.scope,
      projectID: owner.projectID,
      projectDirectory: projectDirectory() || undefined,
    })
  }

  function openCurrentConversation() {
    const stagedID = activePointer()?.stagedOperationID
    const staged =
      stagedID &&
      (data().operations.find((op) => op.operationID === stagedID)?.correlationID ??
        conversations().find((item) => item.stagedOperationID === stagedID)?.correlationID)
    openConversation(
      staged ||
        currentReadiness()?.activeOperation?.correlationID ||
        conversations().find((item) => item.status === "running" || item.status === "staged")?.correlationID ||
        conversations()[0]?.correlationID,
    )
  }

  async function confirmEvolution() {
    const op = await curate(maxTier(), targetModules())
    if (op && activePointer()?.scopeKey === op.scopeKey) openConversation(op.correlationID)
  }

  function approveStaged(candidateCommit: string) {
    const { stagedOperationID, stagedCommit } = pointer()
    if (stagedOperationID && candidateCommit === stagedCommit) {
      void runAction("promote", () => promoteRsiCommit({ ...identity(), stagedOperationID, candidateCommit }))
    }
  }

  function operationEntries(
    op: Partial<Pick<RsiEvolveResponse, "operationID" | "reasonCode" | "costMicro">>,
  ): RsiInfoEntry[] {
    return [
      { label: t("rsi.info.operation_id"), value: op.operationID ?? "", mono: true },
      { label: t("rsi.info.reason_code"), value: op.reasonCode ?? "", mono: true },
      { label: t("rsi.info.cost"), value: op.costMicro === undefined ? "" : usd().format(op.costMicro / 1e6) },
    ]
  }

  return {
    refs,
    projectDirectory,
    overviewState,
    readyData,
    activePointer,
    effectiveScope,
    refresh,
    busyAction,
    actionBanner,
    runAction,
    identity,
    setLearning,
    conversations,
    historyError,
    settingsOpen,
    setSettingsOpen,
    devOpen,
    setDevOpen,
    operationsOpen,
    setOperationsOpen,
    logsOpen,
    setLogsOpen,
    assetsOpen,
    setAssetsOpen,
    maxTier,
    setMaxTier,
    selectedModules,
    logActionFilter,
    setLogActionFilter,
    filteredLogs,
    beforeSeq,
    logsBusy,
    logError,
    conflict,
    saving,
    earlierSaved,
    editDraft,
    acceptLatest,
    expandedLogIds,
    setExpandedLogIds,
    budgets,
    setBudget,
    budgetKey,
    triggerDrafts,
    setTriggerDrafts,
    triggerKey,
    usd,
    diffState,
    assetFilter,
    setAssetFilter,
    assetState,
    assetDraftContent,
    assetCommitTitle,
    closeDiff,
    switchScope,
    toggleTargetModule,
    budgetValue,
    budgetDirty,
    triggerText,
    triggerAmount,
    triggerValues,
    triggerDirty,
    loadLogs,
    activeInventory,
    filteredAssets,
    inspectGenerationDiff,
    openAssetEditor,
    closeEditor,
    saveAsset,
    overviewEntries,
    currentReadiness,
    pointer,
    data,
    targetModules,
    openConversation,
    openCurrentConversation,
    confirmEvolution,
    approveStaged,
    operationEntries,
  }
}

export type GenomeModel = ReturnType<typeof createGenomeController>
