import { projectDirectoryKey } from "../../../utils/project-directory"
import { createAssetEditorController } from "./asset-editor-controller"
import { batch, createEffect, createMemo, onCleanup, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { openRsiGatewayConversation } from "../../../services/rsi-gateway-conversation"
import { liveProactiveOpportunities } from "../../../services/rsi-proactive-bubbles"
import { rsiDockNavigation, rsiDockOpen } from "../../../store/rsi-dock"
import {
  fetchRsiConversations, fetchRsiLogs, promoteRsiCommit, RSI_CONVERSATION_HISTORY_LIMIT, type RsiEvolveResponse,
} from "../../../services/rsi-genome"
import { formatErrorDetails } from "../../../services/diagnostics"
import { operationDetail, outcomeTitle, pending } from "../rsi-control"
import { resolveDockTarget, summarizeRsiReadiness } from "../rsi-presentation"
import { type RsiInfoEntry } from "../RsiInfoIcon"
import { matchesSearchTerms } from "../../../services/text-search"
import { formatErrorSummary } from "../../../utils/error-details"
import { localeTag, t } from "../../../utils/i18n"
import { ALL_MODULES } from "./model"
import { shortSha, formatBytes } from "./presentation"
import { createGenomeState } from "./state"

export function createGenomeController() {
  const genome = createGenomeState()
  const {
    refs, projectDirectory, overviewState, readyData, activePointer, effectiveScope, refresh, busyAction,
    actionBanner, setActionBanner, runAction, identity, setLearning, curate, conversations,
    setConversations, historyError, setHistoryError, settingsOpen, setSettingsOpen, devOpen, setDevOpen,
    operationsOpen, setOperationsOpen, logsOpen, setLogsOpen, assetsOpen, setAssetsOpen, maxTier, setMaxTier,
    selectedModules, logActionFilter, setLogActionFilter, filteredLogs, setFilteredLogs, beforeSeq, setBeforeSeq,
    logsBusy, setLogsBusy, logError, setLogError, conflict, saving, earlierSaved, assetFeedback,
    expandedLogIds, setExpandedLogIds, budgets, setBudget, budgetKey, triggerDrafts, setTriggerDrafts, triggerKey,
    usd, diffState, setDiffState, assetFilter, setAssetFilter, assetState, assetDraftContent, assetCommitTitle,
    switchScope, toggleTargetModule, budgetValue, budgetDirty, triggerText, triggerAmount,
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

  let lastRefreshedTerminalOp: string | undefined
  createEffect(() => {
    const key = logWindow()
    const banner = actionBanner()
    const feedback = assetFeedback()
    const bannerTerminal =
      banner?.operation && !pending(banner.operation)
        ? `banner:${banner.operation.operationID}:${banner.operation.state}`
        : undefined
    const assetTerminal = feedback?.operationID ? `asset:${feedback.operationID}:${feedback.reasonCode ?? feedback.tone}` : undefined
    const marker = assetTerminal ?? bannerTerminal
    if (!key || !marker) return
    const scopedMarker = `${key}|${marker}`
    if (scopedMarker === lastRefreshedTerminalOp) return
    lastRefreshedTerminalOp = scopedMarker
    untrack(() => void loadLogs())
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

  const { inspectGenerationDiff, openAssetEditor, closeEditor, editDraft, acceptLatest, saveAsset, closeDiff } =
    createAssetEditorController(genome, resourceKey)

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

  function openConversation(correlationID?: string, opener?: HTMLElement | null) {
    const owner = activePointer()
    if (!owner) return
    openRsiGatewayConversation({
      correlationID,
      scope: owner.scope,
      projectID: owner.projectID,
      projectDirectory: projectDirectory() || undefined,
      opener,
      panelRoot: refs.panelRoot ?? null,
    })
  }

  function openCurrentConversation(trigger?: HTMLElement | { currentTarget?: EventTarget | null } | null) {
    const opener =
      trigger instanceof HTMLElement
        ? trigger
        : trigger && "currentTarget" in trigger && trigger.currentTarget instanceof HTMLElement
          ? trigger.currentTarget
          : undefined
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
      opener,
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
