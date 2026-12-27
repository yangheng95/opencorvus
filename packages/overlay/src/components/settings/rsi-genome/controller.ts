import { projectDirectoryKey } from "../../../utils/project-directory"
import { createRevision } from "../../../utils/operation-revision"
import { batch, createEffect, createMemo, onCleanup, untrack } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { openRsiGatewayConversation } from "../../../services/rsi-gateway-conversation"
import { liveProactiveOpportunities } from "../../../services/rsi-proactive-bubbles"
import { rsiDockNavigation, rsiDockOpen } from "../../../store/rsi-dock"
import {
  editRsiAsset, fetchRsiAssetContent, fetchRsiConversations, fetchRsiGenerationDiff, fetchRsiLogs, promoteRsiCommit,
  RSI_CONVERSATION_HISTORY_LIMIT, type RsiAssetContentResponse, type RsiEvolveResponse,
} from "../../../services/rsi-genome"
import { formatErrorDetails } from "../../../services/diagnostics"
import { operationDetail, outcomeTitle, pending } from "../rsi-control"
import { resolveDockTarget, summarizeRsiReadiness } from "../rsi-presentation"
import { type RsiInfoEntry } from "../RsiInfoIcon"
import { matchesSearchTerms } from "../../../services/text-search"
import { formatErrorSummary } from "../../../utils/error-details"
import { localeTag, t } from "../../../utils/i18n"
import { type AssetSubmission, ALL_MODULES } from "./model"
import { shortSha, formatBytes } from "./presentation"
import { createGenomeState } from "./state"

export function createGenomeController() {
  const genome = createGenomeState()
  const {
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
  } = genome

  async function loadLogs(cursor?: number) {
    const pointer = activePointer()
    if (!pointer || (cursor !== undefined && logsBusy())) return
    const filter = logActionFilter()
    genome.logsController?.abort()
    const controller = (genome.logsController = new AbortController())
    const request = view(++genome.logsSequence)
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
      if (!current(request, genome.logsSequence)) return
      setFilteredLogs((previous) => (cursor ? [...previous, ...page.logs] : page.logs))
      setBeforeSeq(page.nextBeforeSeq)
    } catch (cause) {
      if (current(request, genome.logsSequence)) setLogError(cause)
    } finally {
      if (!genome.disposed && request.requestSequence === genome.logsSequence) setLogsBusy(false)
    }
  }

  const resourceKey = createMemo(() => activePointer() && JSON.stringify([projectDirectory(), view(0)]))
  createEffect(() => {
    resourceKey()
    genome.diffRead?.abort()
    ++genome.diffRequestSeq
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
      ++genome.logsSequence
      genome.logsController?.abort()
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

  let diffReturnFocus: HTMLElement | null = null
  let assetReturnFocus: HTMLElement | null = null
  let assetReturnPath: string | null = null
  let assetSubmitHadFocus = false

  function focusAssetFeedbackOrEditor() {
    const shouldFocus = assetSubmitHadFocus
    assetSubmitHadFocus = false
    window.requestAnimationFrame(() => {
      if (genome.disposed || !refs.panelRoot?.isConnected) return
      const editor = refs.panelRoot.querySelector<HTMLElement>('[data-ui="rsi-asset-editor"]')
      if (!editor?.isConnected || editor.closest("[hidden], [inert]")) return
      const feedbackEl = editor.querySelector<HTMLElement>('[data-ui="rsi-asset-feedback"]')
      feedbackEl?.scrollIntoView({ block: "nearest" })
      if (!shouldFocus) return
      const active = document.activeElement
      const lostFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected ||
        active.matches(":disabled")
      if (!lostFocus) return
      const target =
        (feedbackEl?.isConnected ? feedbackEl : null) ??
        editor.querySelector<HTMLTextAreaElement>("textarea.rsi-genome-textarea:not(:disabled)") ??
        editor
      target.focus({ preventScroll: true })
    })
  }

  function restoreTriggerFocus(target: HTMLElement | null, fallbackSelector?: () => HTMLElement | null) {
    queueMicrotask(() => {
      if (genome.disposed) return
      const element = target?.isConnected ? target : fallbackSelector?.()
      if (!element?.isConnected) return
      element.scrollIntoView({ block: "nearest" })
      element.focus({ preventScroll: true })
    })
  }

  function inspectGenerationDiff(commitSha: string, baseCommitSha?: string, trigger?: HTMLElement | null) {
    const activeScope = effectiveScope()
    const authority = captureApiAuthority()
    diffReturnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    genome.diffRead?.abort()
    const controller = (genome.diffRead = new AbortController())
    const request = view(++genome.diffRequestSeq)
    batch(() => {
      setSettingsOpen(false)
      setDiffState({ status: "loading", commitSha })
    })
    queueMicrotask(() => {
      if (!genome.disposed && !controller.signal.aborted && refs.panelRoot?.isConnected && current(request, genome.diffRequestSeq)) {
        const viewer = refs.panelRoot.querySelector<HTMLElement>('[data-ui="rsi-diff-viewer"]')
        if (!viewer) return
        viewer.scrollIntoView({ block: "start" })
        viewer.focus({ preventScroll: true })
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
        if (controller.signal.aborted || request.requestSequence !== genome.diffRequestSeq) return
        if (!current(request, genome.diffRequestSeq)) return setDiffState({ status: "idle" })
        setDiffState({ status: "ready", diff })
      })
      .catch((error) => {
        if (controller.signal.aborted || request.requestSequence !== genome.diffRequestSeq) return
        if (!current(request, genome.diffRequestSeq)) return setDiffState({ status: "idle" })
        setDiffState({ status: "error", commitSha, error })
      })
  }

  createEffect(() => {
    const key = resourceKey()
    untrack(() => {
      const state = assetState()
      if (state.status === "idle") return
      if (!key) {
        genome.assetRead?.abort()
        ++genome.assetRequestSeq
        if (overviewState().status !== "failed") closeEditor({ restoreFocus: false })
        return
      }
      if (state.status === "ready" && saving()) return
      openAssetEditor(state.status === "ready" ? state.asset.path : state.path)
    })
  })

  function openAssetEditor(path: string, options?: { focus?: boolean; trigger?: HTMLElement | null }) {
    if (!activePointer()) return
    if (options?.focus) {
      assetReturnPath = path
      assetReturnFocus =
        options.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    }
    genome.assetRead?.abort()
    const controller = (genome.assetRead = new AbortController())
    const activeScope = effectiveScope()
    const authority = captureApiAuthority()
    const request = view(++genome.assetRequestSeq)
    const origin = options?.focus ? assetReturnFocus : null
    const eligible = () => !document.activeElement || document.activeElement === document.body ||
      document.activeElement === document.documentElement || document.activeElement === origin
    const requestedFocus = options?.focus && eligible()
    const focusEditor = () => {
      if (!requestedFocus || !eligible()) return
      queueMicrotask(() => {
        if (controller.signal.aborted || !current(request, genome.assetRequestSeq) ||
            !refs.panelRoot?.isConnected || !eligible()) return
        const editor = refs.panelRoot.querySelector<HTMLElement>('[data-ui="rsi-asset-editor"]')
        if (!editor?.isConnected || editor.closest("[hidden], [inert]")) return
        editor.scrollIntoView({ block: "start" })
        editor.focus({ preventScroll: true })
      })
    }
    setConflict()
    setSaving()
    setAssetFeedback(null)
    setAssetState({ status: "loading", path })
    void fetchRsiAssetContent({
      scope: activeScope,
      path,
      projectID: request.projectID,
      authority,
      signal: controller.signal,
    })
      .then((asset) => {
        if (controller.signal.aborted || !current(request, genome.assetRequestSeq)) return
        batch(() => {
          genome.editorView = request
          const draft = drafts.get(draftKey(request, asset.path))
          const original = draft?.asset ?? asset
          setAssetState({ status: "ready", asset: original })
          setAssetDraftContent(draft?.content ?? asset.content)
          setAssetCommitTitle(draft?.title)
          genome.edits = draft?.edits ?? createRevision()
          setEarlierSaved(false)
          setSaving(draft?.submission)
          if (
            original.deployment.activationID !== asset.deployment.activationID ||
            original.deployment.revision !== asset.deployment.revision
          )
            setConflict(asset)
        })
        focusEditor()
      })
      .catch((error) => {
        if (controller.signal.aborted || !current(request, genome.assetRequestSeq)) return
        setAssetState({ status: "error", path, error })
        focusEditor()
      })
  }

  function closeDiff() {
    genome.diffRead?.abort()
    ++genome.diffRequestSeq
    setDiffState({ status: "idle" })
    const target = diffReturnFocus
    diffReturnFocus = null
    restoreTriggerFocus(target)
  }

  function editDraft(asset: RsiAssetContentResponse, field: "title" | "content", value: string) {
    genome.edits.advance()
    setAssetFeedback(null)
    if (field === "title") setAssetCommitTitle(value)
    else setAssetDraftContent(value)
    rememberDraft(asset)
  }

  function acceptLatest(latest: RsiAssetContentResponse) {
    genome.assetRead?.abort()
    genome.edits.advance()
    setAssetFeedback(null)
    genome.editorView = {
      ...view(++genome.assetRequestSeq),
      activationID: latest.deployment.activationID,
      revision: latest.deployment.revision,
    }
    setAssetState({ status: "ready", asset: latest })
    setConflict()
    rememberDraft(latest)
  }

  function closeEditor(options?: { restoreFocus?: boolean }) {
    genome.assetRead?.abort()
    genome.assetRequestSeq++
    genome.editorView = undefined
    assetSubmitHadFocus = false
    setSaving()
    setConflict()
    setAssetFeedback(null)
    setAssetState({ status: "idle" })
    const target = assetReturnFocus
    const targetPath = assetReturnPath
    assetReturnFocus = null
    assetReturnPath = null
    if (options?.restoreFocus !== false) {
      restoreTriggerFocus(target, () => {
        if (!targetPath || !refs.panelRoot?.isConnected) return null
        const buttons = refs.panelRoot.querySelectorAll<HTMLElement>('[data-ui="rsi-asset-edit-btn"]')
        for (const button of buttons) {
          if (button.dataset.assetPath === targetPath) return button
        }
        return null
      })
    }
  }

  async function reviewLatest(asset: RsiAssetContentResponse) {
    if (!activePointer()) return
    genome.assetRead?.abort()
    const controller = (genome.assetRead = new AbortController())
    const request = view(++genome.assetRequestSeq)
    const owns = () => !controller.signal.aborted && current(request, genome.assetRequestSeq)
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
    const request = genome.editorView
    if (
      !request ||
      request.scopeKey !== activePointer()?.scopeKey ||
      request.authorityRevision !== captureApiAuthority().revision ||
      request.gatewayInstanceID !== readyData()?.gatewayInstanceID
    )
      throw new Error(t("rsi.draft.invalid"))
    if (
      !current(request, genome.assetRequestSeq) ||
      request.activationID !== asset.deployment.activationID ||
      request.revision !== asset.deployment.revision
    )
      return reviewLatest(asset)
    if (saving()) return
    const key = draftKey(request, asset.path)
    const submission: AssetSubmission = genome.edits.snapshot({
      title: restore ? t("rsi.assets.default_restore_title", { path: asset.path }) : assetCommitTitle().trim(),
      content: restore ? null : assetDraftContent(),
    })
    assetSubmitHadFocus = Boolean(
      refs.panelRoot?.querySelector<HTMLElement>('[data-ui="rsi-asset-editor"]')?.contains(document.activeElement),
    )
    setEarlierSaved(false)
    setAssetFeedback(null)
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
      if (error instanceof ApiError && error.status === 409 && request.requestSequence === genome.assetRequestSeq)
        return reviewLatest(asset)
      setAssetFeedback({
        tone: "error",
        title: t("rsi.action_failed"),
        detail: formatErrorDetails(error),
      })
      focusAssetFeedbackOrEditor()
      throw error
    }
  }

  watchOperation(() => saving()?.operationID, op => {
    const state = assetState()
    const submission = saving()
    if (state.status !== "ready" || !submission || submission.operationID !== op.operationID) return
    if (op.state === "conflict") {
      assetSubmitHadFocus = false
      setSaving()
      rememberDraft(state.asset)
      void reviewLatest(state.asset)
    } else if (["activated", "staged", "promoted"].includes(op.state)) {
      assetSubmitHadFocus = false
      if (genome.edits.current(submission.revision)) {
        if (genome.editorView) drafts.delete(draftKey(genome.editorView, state.asset.path))
        closeEditor()
      } else {
        setSaving()
        setEarlierSaved(true)
        rememberDraft(state.asset)
      }
    } else if (!pending(op)) {
      setSaving()
      rememberDraft(state.asset)
      setAssetFeedback({
        tone: "error",
        title: outcomeTitle(op.state),
        message: operationDetail(op) || undefined,
        detail: op.reasonCode,
        operationID: op.operationID,
        reasonCode: op.reasonCode,
        costMicro: op.costMicro,
      })
      focusAssetFeedbackOrEditor()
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
    if (!nav || nav.nonce === genome.lastHandledNavNonce) return
    const currentDir = projectDirectory()
    if (nav.scope === "project" && (!currentDir ||
        (nav.projectDirectory && projectDirectoryKey(nav.projectDirectory) !== projectDirectoryKey(currentDir)))) {
      genome.lastHandledNavNonce = nav.nonce
      setActionBanner({ tone: "error", titleKey: "rsi.project_unavailable", detail: nav.projectID ?? nav.projectDirectory })
      return
    }
    if (nav.scope && nav.scope !== effectiveScope()) {
      switchScope(nav.scope)
      return
    }
    if (!activePointer()) return
    genome.lastHandledNavNonce = nav.nonce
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
      if (genome.disposed || !refs.panelRoot?.isConnected || rsiDockNavigation() !== nav || !activePointer()) return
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
    assetFeedback,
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
