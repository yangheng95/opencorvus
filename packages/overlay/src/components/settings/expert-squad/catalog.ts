import {
  expertSquadMarketDetailCandidateIDs,
  squadSelectionKey,
  squadInstallationKey,
  parseSquadInstallationKey,
  type SquadRefreshSelection,
} from "../../../services/expert-squad-selection"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { formatErrorDetails } from "../../../services/diagnostics"
import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { t } from "../../../utils/i18n"
import {
  clearExpertSquadUninstallReceipt,
  repairObsoleteBundledExpertSquads,
  expertSquadUninstallReceipt,
  loadExpertSquadCatalog,
  loadExpertSquadInventoryStatus,
  loadExpertSquadDiagnostics,
  loadExpertSquadMarket,
  loadExpertSquadSettings,
  inspectExpertSquad,
  searchExpertSquads,
  type ExpertSquadCatalog,
  type ExpertSquadConfiguration,
  type ExpertSquadInventoryStatus,
  type ExpertSquadOption,
  type ExpertSquadInstallationScope,
} from "../../../services/expert-squad"
import { expertSquadCatalogRequestKey, expertSquadCatalogScope } from "../../../services/expert-squad-scope"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { showAppDialog } from "../../../services/app-dialog"
import {
  type ExpertSquadSelectionIdentity,
  catalogScopeIdentity,
  type CapturedCatalogActionScope,
  type MarketSnapshot,
  readMarketDetails,
  type BusyAction,
  type CatalogFilter,
  type InstalledSquadSection,
  type CatalogDiagnosticsSnapshot,
  type DiagnosticContinuation,
  type ConfigurationFeedback,
  type InstallationContinuation,
  installationContinuationFailure,
  type InstalledDetailRead,
} from "./model"

export function createSquadCatalog() {
  const refs: {
    installedLayout?: HTMLDivElement
    installedBackButton?: HTMLButtonElement
    installedDetailHeading?: HTMLHeadingElement
    installationsMoreButton?: HTMLButtonElement
    installationsFooter?: HTMLDivElement
    diagnosticDisclosure?: HTMLDetailsElement
    diagnosticsMoreButton?: HTMLButtonElement
  } = {}
  const [selectedSquadID, setSelectedSquadID] = createSignal("")
  const [detailOpen, setDetailOpen] = createSignal(false)
  const [catalog, setCatalog] = createSignal<ExpertSquadCatalog | null>(null)
  const [catalogEntries, setCatalogEntries] = createSignal<ExpertSquadOption[]>([])
  const [catalogNextCursor, setCatalogNextCursor] = createSignal<string | null>(null)
  const [installationContinuation, setInstallationContinuation] = createSignal<InstallationContinuation>()
  const installationPageBusy = () => installationContinuation()?.kind === "loading"
  const installationPageFailure = () => installationContinuation()?.failure
  const installationPageActionLabel = () => {
    const failure = installationPageFailure()
    if (installationPageBusy()) return t(failure ? "common.retrying" : "common.loading")
    if (failure?.action === "refresh") return t("expert_squad.refresh_catalog")
    return t(failure ? "common.retry" : "expert_squad.load_more")
  }
  const [inventoryStatus, setInventoryStatus] = createSignal<ExpertSquadInventoryStatus | null>(null)
  const [catalogDiagnostics, setCatalogDiagnostics] = createSignal<CatalogDiagnosticsSnapshot | null>(null)
  const [catalogDiagnosticsOpen, setCatalogDiagnosticsOpen] = createSignal(false)
  const [diagnosticContinuation, setDiagnosticContinuation] = createSignal<DiagnosticContinuation | null>(null)
  const [installedDetailRead, setInstalledDetailRead] = createSignal<InstalledDetailRead>()
  const [notice, setNotice] = createSignal("")
  const [noticeTone, setNoticeTone] = createSignal("")
  const [busy, setBusy] = createSignal<BusyAction | null>(null)
  const [marketBusy, setMarketBusy] = createSignal<BusyAction[]>([])
  const [loading, setLoading] = createSignal(false)
  const diagnosticActionBusy = () => loading() || diagnosticContinuation()?.kind === "loading"
  const diagnosticContinuationFailure = () => {
    const state = diagnosticContinuation()
    return state?.kind === "failed" ? state : undefined
  }
  const [market, setMarket] = createSignal<MarketSnapshot>()
  const [marketError, setMarketError] = createSignal<{ error: unknown; identity: string }>()
  const [marketLoading, setMarketLoading] = createSignal(false)
  const [catalogFilter, setCatalogFilter] = createSignal<CatalogFilter>("all")
  const [catalogError, setCatalogError] = createSignal<{ error: unknown } | null>(null)
  const [catalogIdentity, setCatalogIdentity] = createSignal("")
  const [actionError, setActionError] = createSignal("")
  const [configuration, setConfiguration] = createSignal<ExpertSquadConfiguration | null>(null)
  const [configurationValues, setConfigurationValues] = createSignal<Record<string, string | boolean>>({})
  const [configurationClears, setConfigurationClears] = createSignal<Record<string, boolean>>({})
  const [configurationLoading, setConfigurationLoading] = createSignal(false)
  const [configurationSaving, setConfigurationSaving] = createSignal(false)
  const [configurationFeedback, setConfigurationFeedback] = createSignal<ConfigurationFeedback>()
  const configurationBusy = () => configurationLoading() || configurationSaving()
  const [expandedAgentIDs, setExpandedAgentIDs] = createSignal<ReadonlySet<string>>(new Set())
  const [installedSquadSection, setInstalledSquadSection] = createSignal<InstalledSquadSection>("overview")

  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let loadSequence = 0
  let detailLoadSequence = 0
  let marketLoadSequence = 0
  let marketDetailLoadSequence = 0
  const configurationRequests = { load: 0, save: 0 }
  let installedFocusSequence = 0
  let installedOpenerKey = ""

  const installedNavigation = createSearchResultNavigation(
    () =>
      Array.from(
        refs.installedLayout?.querySelectorAll<HTMLButtonElement>('[data-ui="expert-squad-select"]:enabled') ?? [],
      ),
    { pageViewport: (action) => action.closest<HTMLElement>(".config-content") },
  )
  const currentScope = createMemo(() => expertSquadCatalogScope())
  const currentScopeIdentity = createMemo(() => catalogScopeIdentity(currentScope()))
  let disposed = false
  const scopeOccurrence = createMemo(() => ({ identity: currentScopeIdentity() }))
  function captureCatalogActionScope(): CapturedCatalogActionScope | null {
    const scope = currentScope()
    if (scope.kind !== "project" && scope.kind !== "session") return null
    const owner = scopeOccurrence()
    const current = () => !disposed && owner === scopeOccurrence() && isApiAuthorityCurrent(scope.authority)
    return { scope, identity: owner.identity, current }
  }
  onCleanup(() => {
    disposed = true
    marketLoadSequence++
    marketDetailLoadSequence++
    loadSequence++
    installedFocusSequence++
  })
  createEffect(() => {
    currentScopeIdentity()
    installedFocusSequence++
    installedOpenerKey = ""
    setDetailOpen(false)
    setCatalogDiagnosticsOpen(false)
  })

  function changeInstalledView(change: () => void, target: () => HTMLElement | null | undefined) {
    const authority = captureApiAuthority()
    const scope = currentScopeIdentity()
    const origin = document.activeElement
    const sequence = ++installedFocusSequence
    change()
    queueMicrotask(() => {
      if (sequence !== installedFocusSequence || currentScopeIdentity() !== scope || !isApiAuthorityCurrent(authority))
        return
      if (
        !refs.installedLayout?.isConnected ||
        (document.activeElement !== origin && document.activeElement !== document.body)
      )
        return
      const element = target()
      if (element?.isConnected) element.focus()
    })
  }

  function openInstalledDetail(key: string) {
    changeInstalledView(
      () => {
        installedOpenerKey = key
        setSelectedSquadID(key)
        setDetailOpen(true)
      },
      () => {
        const back = refs.installedBackButton
        if (!detailOpen() || !back?.isConnected) return
        back.closest(".config-content")?.scrollTo({ top: 0 })
        return back
      },
    )
  }

  function installedRow(key: string) {
    return refs.installedLayout?.querySelector<HTMLButtonElement>(`[data-squad-selection-key="${CSS.escape(key)}"]`)
  }

  function selectedInstalledFilter() {
    return refs.installedLayout?.querySelector<HTMLButtonElement>(
      '[data-ui="expert-squad-catalog-filter"][aria-pressed="true"]',
    )
  }

  function returnToInstalledCatalog() {
    const key = installedOpenerKey
    changeInstalledView(
      () => {
        installedOpenerKey = ""
        setDetailOpen(false)
      },
      () => (!detailOpen() ? (installedRow(key) ?? selectedInstalledFilter()) : undefined),
    )
  }

  const writableScopeAvailable = createMemo(() => {
    const scope = currentScope()
    return scope.kind === "project" || scope.kind === "session"
  })
  const activeBusy = createMemo(() => {
    const action = busy()
    return action?.scopeIdentity === currentScopeIdentity() ? action.key : ""
  })
  const activeMarketBusyKeys = createMemo(() => {
    const scopeIdentity = currentScopeIdentity()
    return new Set(
      marketBusy()
        .filter((action) => action.scopeIdentity === scopeIdentity)
        .map((action) => action.key),
    )
  })
  const activeMarketActions = createMemo(() => {
    const scopeIdentity = currentScopeIdentity()
    return marketBusy().filter((action) => action.scopeIdentity === scopeIdentity)
  })
  const isMarketInstallationBusy = (itemID: string, installationScope: ExpertSquadInstallationScope) =>
    activeMarketActions().some((action) => action.itemID === itemID && action.installationScope === installationScope)
  const isMarketActionBusy = (key: string) => activeMarketBusyKeys().has(key)
  const requestKey = createMemo(() => expertSquadCatalogRequestKey())
  const currentScopeSessionID = createMemo(() => {
    const scope = currentScope()
    return scope.kind === "session" ? scope.sessionID : ""
  })
  const scopedCatalog = createMemo(() => (catalogIdentity() === currentScopeIdentity() ? catalog() : null))
  const squads = createMemo(() => (catalogIdentity() === currentScopeIdentity() ? catalogEntries() : []))
  const diagnosticCount = createMemo(() =>
    catalogIdentity() === currentScopeIdentity() ? (catalogDiagnostics()?.total_count ?? 0) : 0,
  )
  const marketSnapshot = createMemo(() => (market()?.identity === currentScopeIdentity() ? market() : undefined))
  const scopedMarket = createMemo(() =>
    Array.from(marketSnapshot()?.details.values() ?? []).flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    ),
  )
  const marketFailures = createMemo(() => {
    const issue = marketError()
    if (issue?.identity === currentScopeIdentity())
      return { key: "expert_squad.market_search_failed", details: formatErrorDetails(issue.error) }
    const failed = Array.from(marketSnapshot()?.details ?? []).flatMap(([id, result]) =>
      result.status === "rejected" ? [`${id}: ${formatErrorDetails(result.reason)}`] : [],
    )
    if (failed.length) return { key: "expert_squad.market_preview_failed", details: failed.join("\n") }
  })
  const recoveryUpdates = createMemo(() =>
    scopedMarket().flatMap((item) =>
      item.installations
        .filter((installation) => installation.update_available)
        .map((installation) => ({
          item,
          installation,
        })),
    ),
  )
  const projectActiveID = createMemo(() => scopedCatalog()?.active.project ?? "")
  const sessionOverrideID = createMemo(() => scopedCatalog()?.active.session_override ?? "")
  const effectiveActiveID = createMemo(() => scopedCatalog()?.active.effective ?? "")
  const effectiveInstallationKey = (id: string) => {
    const revision = scopedCatalog()?.active.package_revision
    if (!revision || revision.id !== id) return ""
    return squadInstallationKey(
      revision.scope === "built_in"
        ? { installationScope: "built_in", id }
        : { installationScope: revision.scope, namespace: revision.namespace, id },
    )
  }
  const isEffectiveInstallation = (squad: ExpertSquadSelectionIdentity) =>
    effectiveInstallationKey(squad.id) === squadSelectionKey(squad)
  const isProjectActiveInstallation = (squad: ExpertSquadSelectionIdentity) =>
    projectActiveID() === squad.id && isSelectableInstallation(squad)
  const isSessionOverrideInstallation = (squad: ExpertSquadSelectionIdentity) =>
    sessionOverrideID() === squad.id && isEffectiveInstallation(squad)
  const activeAgentProjection = createMemo(() => scopedCatalog()?.active_agent_projection ?? null)
  const filteredSquads = createMemo(() => {
    const filter = catalogFilter()
    return squads().filter((squad) => {
      if (filter === "active") return effectiveActiveID() === squad.id && isEffectiveInstallation(squad)
      if (filter === "package") return !squad.built_in
      if (filter === "built_in") return squad.built_in
      return true
    })
  })
  const canContinueInstallations = () => {
    const filter = catalogFilter()
    if (!catalogNextCursor() || filter === "active") return false
    if (filter !== "built_in") return true
    const inventory = inventoryStatus()
    return Boolean(inventory && filteredSquads().length < inventory.built_in_count)
  }
  const filteredCatalogEmptyMessage = () => {
    if (canContinueInstallations()) return t("expert_squad.no_loaded_matches")
    if (catalogFilter() === "package") return t("expert_squad.no_installed_packages")
    return t("expert_squad.no_filter_matches")
  }
  const currentSquadIndex = createMemo(() => {
    const list = filteredSquads()
    return list.find((squad) => squadSelectionKey(squad) === selectedSquadID()) ?? list[0]
  })
  const selectedDetailKey = createMemo(() => {
    const squad = currentSquadIndex()
    return squad ? `${currentScopeIdentity()}\n${squadSelectionKey(squad)}` : ""
  })
  const currentDetailRead = createMemo(() => {
    const read = installedDetailRead()
    return read?.identity === selectedDetailKey() ? read : undefined
  })
  const selectedDetailFailure = createMemo(() => {
    const read = currentDetailRead()
    return read?.kind === "failed" || read?.kind === "retrying" ? read : undefined
  })
  const selectedDetailRetrying = () => currentDetailRead()?.kind === "retrying"
  const currentSelectedSurface = createMemo(() => {
    const read = currentDetailRead()
    return read?.kind === "ready" ? read.surface : null
  })
  const currentSquad = createMemo(() => currentSelectedSurface()?.selected ?? null)
  const isSelectableInstallation = (squad: ExpertSquadSelectionIdentity) => {
    const surface = currentSelectedSurface()
    const winner = surface?.selection.effective_identity
    return (
      !!surface &&
      squadSelectionKey(surface.selected) === squadSelectionKey(squad) &&
      !!winner &&
      squadSelectionKey(winner) === squadSelectionKey(squad)
    )
  }
  const fixedTaskID = createMemo(() => {
    const scope = currentScope()
    return scope.kind === "session" ? (scope.taskID ?? "") : ""
  })
  const canActivateProject = () => {
    const squad = currentSquad()
    return (
      !!squad &&
      !!scopedCatalog() &&
      writableScopeAvailable() &&
      !activeBusy() &&
      isSelectableInstallation(squad) &&
      projectActiveID() !== squad.id
    )
  }
  const canActivateSession = () => {
    const squad = currentSquad()
    return (
      !!squad &&
      !!scopedCatalog() &&
      !!currentScopeSessionID() &&
      !fixedTaskID() &&
      writableScopeAvailable() &&
      !activeBusy() &&
      isSelectableInstallation(squad) &&
      sessionOverrideID() !== squad.id
    )
  }
  const canClearSessionOverride = () =>
    !!currentScopeSessionID() && !fixedTaskID() && writableScopeAvailable() && !activeBusy() && !!sessionOverrideID()
  createEffect<string>((previousSelectionIdentity) => {
    const squad = currentSquadIndex()
    const selectionIdentity = `${currentScopeIdentity()}\n${squad ? squadSelectionKey(squad) : ""}`
    if (selectionIdentity !== previousSelectionIdentity) {
      configurationRequests.load++
      configurationRequests.save++
      setExpandedAgentIDs(new Set<string>())
      setInstalledSquadSection("overview")
      setConfiguration(null)
      setConfigurationValues({})
      setConfigurationClears({})
      setConfigurationLoading(false)
      setConfigurationSaving(false)
      setConfigurationFeedback(undefined)
    }
    return selectionIdentity
  }, "")

  function loadSelectedDetail(retryButton?: HTMLButtonElement): void {
    const failure = retryButton ? selectedDetailFailure() : undefined
    if (retryButton && failure?.kind !== "failed") return
    const squad = currentSquadIndex()
    const scope = currentScope()
    const identity = selectedDetailKey()
    const sequence = ++detailLoadSequence
    if (!squad || (scope.kind !== "project" && scope.kind !== "session")) {
      setInstalledDetailRead(undefined)
      return
    }
    setInstalledDetailRead(
      failure ? { kind: "retrying", identity, error: failure.error } : { kind: "loading", identity },
    )
    const authority = captureApiAuthority()
    const navigation = installedFocusSequence
    const owns = () => sequence === detailLoadSequence && selectedDetailKey() === identity
    const installationScope = squad.source.kind === "built_in" ? "built_in" : squad.source.installation_scope
    const namespace = squad.source.kind === "installed_package" ? squad.source.namespace : undefined
    void loadExpertSquadSettings(scope.directory, squad.id, installationScope, namespace, authority)
      .then((surface) => {
        if (!owns()) return
        const restoreFocus = retryButton && document.activeElement === retryButton
        setInstalledDetailRead({ kind: "ready", identity, surface })
        if (!restoreFocus) return
        queueMicrotask(() => {
          if (!owns() || !isApiAuthorityCurrent(authority) || navigation !== installedFocusSequence || !detailOpen())
            return
          if (
            !refs.installedLayout?.isConnected ||
            !refs.installedDetailHeading?.isConnected ||
            document.activeElement !== document.body
          )
            return
          refs.installedDetailHeading.focus()
        })
      })
      .catch((error) => {
        if (!owns()) return
        setInstalledDetailRead(
          error instanceof ApiAuthorityChangedError ? undefined : { kind: "failed", identity, error },
        )
      })
  }
  createEffect(() => loadSelectedDetail())

  function setAgentExpanded(agentID: string, open: boolean): void {
    setExpandedAgentIDs((current) => {
      const next = new Set(current)
      if (open) next.add(agentID)
      else next.delete(agentID)
      return next
    })
  }
  const scopeStatus = createMemo(() => {
    const scope = currentScope()
    if (scope.kind === "pending") {
      return {
        status: "pending",
        title: t("expert_squad.scope_pending_title"),
        body: t("expert_squad.scope_pending_body"),
      }
    }
    if (scope.kind === "unavailable") {
      return {
        status: "unavailable",
        title: t("expert_squad.scope_unavailable_title"),
        body: t("expert_squad.scope_unavailable_body"),
      }
    }
    return null
  })

  async function refreshCatalog(
    selection?: SquadRefreshSelection,
    scope = expertSquadCatalogScope(),
    expectedScopeIdentity = catalogScopeIdentity(scope),
  ): Promise<void> {
    if (currentScopeIdentity() !== expectedScopeIdentity) return
    setInstallationContinuation(undefined)
    if (scope.kind === "unavailable" || scope.kind === "pending") {
      loadSequence++
      setDiagnosticContinuation(null)
      setCatalog(null)
      setCatalogEntries([])
      setCatalogNextCursor(null)
      setInventoryStatus(null)
      setCatalogDiagnostics(null)
      setCatalogIdentity("")
      setCatalogError(null)
      setLoading(false)
      return
    }
    const selectionAtEntry = selectedSquadID()
    setLoading(true)
    setDiagnosticContinuation(null)
    if (currentScopeIdentity() === expectedScopeIdentity) setCatalogError(null)
    const sequence = ++loadSequence
    try {
      const repair = await repairObsoleteBundledExpertSquads(scope.directory, scope.authority)
      if (
        sequence !== loadSequence ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        selectedSquadID() !== selectionAtEntry
      )
        return
      if (repair.repaired.length || repair.failures.length) {
        const packages = repair.repaired
          .map(
            ({ before, after }) =>
              `${after.id} (${t(after.installationScope === "project" ? "expert_squad.package_project" : "expert_squad.package_global")}): ${before?.version ?? t("expert_squad.version_unknown")} → ${after.version}`,
          )
          .join("\n")
        const failures = repair.failures
          .map((item) => `${item.id} (${item.installationScope}): ${item.message}`)
          .join("\n")
        void showAppDialog({
          title: t("expert_squad.obsolete_replaced_title"),
          message: [packages && t("expert_squad.obsolete_replaced_body", { packages }), failures]
            .filter(Boolean)
            .join("\n\n"),
          cancel: false,
        })
        if (repair.repaired.length) void refreshMarket(undefined, scope, expectedScopeIdentity)
      }
      if (
        sequence !== loadSequence ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        selectedSquadID() !== selectionAtEntry
      )
        return
      const [next, entries, status, diagnostics] = await Promise.all([
        loadExpertSquadCatalog(scope),
        searchExpertSquads({
          directory: scope.directory,
          authority: scope.authority,
          view: "installations",
          limit: 20,
        }),
        loadExpertSquadInventoryStatus(scope.directory, scope.authority),
        loadExpertSquadDiagnostics(scope.directory, { authority: scope.authority, limit: 20 }),
      ])
      if (
        sequence !== loadSequence ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        selectedSquadID() !== selectionAtEntry
      )
        return
      const installations = [...entries.entries]
      const revision = next.active.package_revision
      const activeKey = squadInstallationKey(
        revision.scope === "built_in"
          ? { installationScope: "built_in", id: revision.id }
          : { installationScope: revision.scope, namespace: revision.namespace, id: revision.id },
      )
      const desired = selection?.kind === "effective" ? activeKey : (selection?.key ?? selectedSquadID())
      const exactRequests = [parseSquadInstallationKey(activeKey)]
      if (desired && desired !== activeKey) exactRequests.push(parseSquadInstallationKey(desired))
      for (const request of exactRequests) {
        const present = installations.some((entry) => squadSelectionKey(entry) === squadInstallationKey(request))
        if (present) continue
        const exact = await inspectExpertSquad({ directory: scope.directory, ...request, authority: scope.authority })
        installations.unshift(exact)
      }
      if (
        sequence !== loadSequence ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        selectedSquadID() !== selectionAtEntry
      )
        return
      setCatalog(next)
      setCatalogEntries(installations)
      setCatalogNextCursor(entries.next_cursor)
      setInventoryStatus(status)
      setCatalogDiagnostics(diagnostics)
      setCatalogIdentity(expectedScopeIdentity)
      setCatalogError(null)
      const selected =
        installations.find((squad) => squadSelectionKey(squad) === desired) ??
        installations.find((squad) => squadSelectionKey(squad) === activeKey) ??
        installations[0]
      setSelectedSquadID(selected ? squadSelectionKey(selected) : "")
    } catch (error) {
      if (
        !(error instanceof ApiAuthorityChangedError) &&
        sequence === loadSequence &&
        currentScopeIdentity() === expectedScopeIdentity &&
        selectedSquadID() === selectionAtEntry
      ) {
        setCatalogError({ error })
      }
      throw error
    } finally {
      if (sequence === loadSequence && currentScopeIdentity() === expectedScopeIdentity) setLoading(false)
    }
  }

  async function refreshMarket(
    nextSelectedID?: string,
    scope = expertSquadCatalogScope(),
    expectedScopeIdentity = catalogScopeIdentity(scope),
  ): Promise<void> {
    if (currentScopeIdentity() !== expectedScopeIdentity) return
    marketDetailLoadSequence++
    if (scope.kind === "unavailable" || scope.kind === "pending") {
      marketLoadSequence++
      setMarket(undefined)
      setMarketError(undefined)
      setMarketLoading(false)
      return
    }
    setMarketLoading(true)
    const sequence = ++marketLoadSequence
    try {
      const next = await loadExpertSquadMarket(scope.directory, {
        authority: scope.authority,
        availability: "all",
        limit: 20,
      })
      if (sequence !== marketLoadSequence || currentScopeIdentity() !== expectedScopeIdentity) return
      const marketIndexIDs = new Set(next.entries.map((item) => item.id))
      const indexComplete = next.next_cursor === null
      const exactIDs = expertSquadMarketDetailCandidateIDs({
        candidateIDs: [nextSelectedID, currentSquadIndex()?.id, effectiveActiveID()],
        squads: squads(),
        activePackageScope: scopedCatalog()?.active.package_revision?.scope ?? null,
        activeSquadID: effectiveActiveID(),
        marketIndexIDs,
        marketIndexComplete: indexComplete,
      })
      const details = await readMarketDetails(exactIDs, scope)
      if (sequence !== marketLoadSequence || currentScopeIdentity() !== expectedScopeIdentity) return
      setMarketError(undefined)
      setMarket({ index: next.entries, details, complete: indexComplete, identity: expectedScopeIdentity })
    } catch (error) {
      if (sequence !== marketLoadSequence || currentScopeIdentity() !== expectedScopeIdentity) return
      setMarket(undefined)
      setMarketError({ identity: expectedScopeIdentity, error })
    } finally {
      if (sequence === marketLoadSequence && currentScopeIdentity() === expectedScopeIdentity) setMarketLoading(false)
    }
  }

  async function loadMoreCatalog(): Promise<void> {
    const scope = currentScope()
    const cursor = catalogNextCursor()
    if (!cursor || (scope.kind !== "project" && scope.kind !== "session") || loading() || installationPageBusy()) return
    const sequence = loadSequence
    const expectedScopeIdentity = currentScopeIdentity()
    const authority = captureApiAuthority()
    const origin = document.activeElement === refs.installationsMoreButton ? refs.installationsMoreButton : undefined
    const owns = () =>
      sequence === loadSequence && currentScopeIdentity() === expectedScopeIdentity && catalogNextCursor() === cursor
    setInstallationContinuation({ kind: "loading", failure: installationPageFailure() })
    try {
      const page = await searchExpertSquads({
        directory: scope.directory,
        view: "installations",
        cursor,
        limit: 20,
        authority,
      })
      if (!owns()) return
      if (!isApiAuthorityCurrent(authority)) {
        setInstallationContinuation(undefined)
        return
      }
      const existing = new Set(squads().map(squadSelectionKey))
      const additions = page.entries.filter((entry) => !existing.has(squadSelectionKey(entry)))
      const accept = () =>
        batch(() => {
          setCatalogEntries((current) => [...current, ...additions])
          setCatalogNextCursor(page.next_cursor)
          setInstallationContinuation(undefined)
        })
      if (origin && document.activeElement === origin) {
        const addedKeys = new Set(additions.map(squadSelectionKey))
        changeInstalledView(accept, () => {
          if (detailOpen()) return
          const firstVisible = filteredSquads().find((entry) => addedKeys.has(squadSelectionKey(entry)))
          return (
            (firstVisible ? installedRow(squadSelectionKey(firstVisible)) : undefined) ??
            (refs.installationsMoreButton?.isConnected ? refs.installationsMoreButton : selectedInstalledFilter())
          )
        })
      } else {
        accept()
      }
    } catch (error) {
      if (owns()) {
        const failure =
          error instanceof ApiAuthorityChangedError || !isApiAuthorityCurrent(authority)
            ? undefined
            : installationContinuationFailure(error)
        setInstallationContinuation(failure ? { kind: "failed", failure } : undefined)
        if (failure && refs.installationsFooter?.contains(document.activeElement)) {
          refs.installationsFooter.scrollIntoView({ block: "nearest" })
        }
      }
    }
  }

  async function runInstallationContinuationAction(): Promise<void> {
    if (loading() || installationPageBusy()) return
    if (installationPageFailure()?.action !== "refresh") return loadMoreCatalog()

    const origin = document.activeElement === refs.installationsMoreButton ? refs.installationsMoreButton : undefined
    const scope = currentScopeIdentity()
    const authority = captureApiAuthority()
    const navigation = installedFocusSequence
    const refresh = refreshCatalog()
    const sequence = loadSequence
    try {
      await refresh
    } catch {
      return // The full refresh owns its error feedback.
    }
    if (!origin || origin.isConnected || document.activeElement !== document.body || detailOpen()) return
    if (
      sequence !== loadSequence ||
      currentScopeIdentity() !== scope ||
      navigation !== installedFocusSequence ||
      !isApiAuthorityCurrent(authority)
    )
      return
    if (!refs.installedLayout?.isConnected) return
    const target = refs.installationsMoreButton?.isConnected ? refs.installationsMoreButton : selectedInstalledFilter()
    target?.focus()
  }

  async function loadMoreDiagnostics(): Promise<void> {
    const scope = currentScope()
    const diagnostics = catalogDiagnostics()
    if (!diagnostics?.next_cursor || (scope.kind !== "project" && scope.kind !== "session")) return
    const sequence = loadSequence
    const expectedScopeIdentity = currentScopeIdentity()
    const authority = captureApiAuthority()
    const firstNewIndex = diagnostics.entries.length
    const origin = document.activeElement === refs.diagnosticsMoreButton ? refs.diagnosticsMoreButton : undefined
    setDiagnosticContinuation({ kind: "loading" })
    try {
      const page = await loadExpertSquadDiagnostics(scope.directory, {
        cursor: diagnostics.next_cursor,
        limit: 20,
        authority,
      })
      if (sequence !== loadSequence || currentScopeIdentity() !== expectedScopeIdentity) return
      const ownsFocus = origin && document.activeElement === origin
      setCatalogDiagnostics({
        entries: [...diagnostics.entries, ...page.entries],
        next_cursor: page.next_cursor,
        total_count: page.total_count,
      })
      if (ownsFocus && page.entries.length) {
        queueMicrotask(() => {
          if (
            sequence !== loadSequence ||
            currentScopeIdentity() !== expectedScopeIdentity ||
            !isApiAuthorityCurrent(authority)
          )
            return
          if (!refs.diagnosticDisclosure?.isConnected || !refs.diagnosticDisclosure.open) return
          if (document.activeElement !== origin && document.activeElement !== document.body) return
          const row = refs.diagnosticDisclosure.querySelector<HTMLElement>(`[data-diagnostic-index="${firstNewIndex}"]`)
          const target = row?.querySelector<HTMLElement>("summary") ?? row
          target?.focus()
        })
      }
    } catch (error) {
      if (
        !(error instanceof ApiAuthorityChangedError) &&
        sequence === loadSequence &&
        currentScopeIdentity() === expectedScopeIdentity
      ) {
        setDiagnosticContinuation({ kind: "failed", error })
      }
    } finally {
      if (sequence === loadSequence && currentScopeIdentity() === expectedScopeIdentity) {
        setDiagnosticContinuation((state) => (state?.kind === "loading" ? null : state))
      }
    }
  }

  async function runDiagnosticAction(): Promise<void> {
    if (diagnosticActionBusy()) return
    if (!diagnosticContinuationFailure()) return loadMoreDiagnostics()

    const origin = document.activeElement === refs.diagnosticsMoreButton ? refs.diagnosticsMoreButton : undefined
    const expectedScopeIdentity = currentScopeIdentity()
    const authority = captureApiAuthority()
    const refresh = refreshCatalog()
    const sequence = loadSequence
    try {
      await refresh
    } catch {
      return // The full refresh owns its error feedback.
    }
    if (!origin || origin.isConnected || document.activeElement !== document.body) return
    if (
      sequence !== loadSequence ||
      currentScopeIdentity() !== expectedScopeIdentity ||
      !isApiAuthorityCurrent(authority)
    )
      return
    const target = refs.diagnosticDisclosure?.isConnected
      ? refs.diagnosticDisclosure.querySelector<HTMLElement>("summary")
      : selectedInstalledFilter()
    target?.focus()
  }

  async function reloadCatalog() {
    try {
      await refreshCatalog()
    } catch {
      // refreshCatalog publishes the failure only for its own request and selection.
      return
    }
  }

  createEffect<string>((previousKey) => {
    const key = requestKey()
    if (key === previousKey) return previousKey
    setActionError("")
    clearNotice()
    const scope = currentScope()
    if (scope.kind === "unavailable" || scope.kind === "pending") {
      loadSequence++
      marketLoadSequence++
      setInstallationContinuation(undefined)
      setDiagnosticContinuation(null)
      setCatalog(null)
      setCatalogEntries([])
      setCatalogNextCursor(null)
      setInventoryStatus(null)
      setCatalogDiagnostics(null)
      setCatalogIdentity("")
      setCatalogError(null)
      setLoading(false)
      setMarket(undefined)
      setMarketError(undefined)
      setMarketLoading(false)
      return key
    }
    void reloadCatalog()
    void refreshMarket()
    return key
  }, "")

  createEffect(() => {
    const scope = currentScope()
    const identity = currentScopeIdentity()
    const snapshot = marketSnapshot()
    if (!snapshot || marketLoading() || (scope.kind !== "project" && scope.kind !== "session")) {
      return
    }
    const ids = expertSquadMarketDetailCandidateIDs({
      candidateIDs: [currentSquadIndex()?.id, effectiveActiveID()],
      squads: squads(),
      activePackageScope: scopedCatalog()?.active.package_revision?.scope ?? null,
      activeSquadID: effectiveActiveID(),
      marketIndexIDs: new Set(snapshot.index.map((item) => item.id)),
      marketIndexComplete: snapshot.complete,
      loadedDetailIDs: new Set(snapshot.details.keys()),
    })
    const sequence = ++marketDetailLoadSequence
    if (ids.length === 0) return
    void readMarketDetails(ids, scope).then((results) => {
      if (sequence !== marketDetailLoadSequence || currentScopeIdentity() !== identity || marketSnapshot() !== snapshot)
        return
      setMarket({ ...snapshot, details: new Map([...snapshot.details, ...results]) })
    })
  })

  createEffect(() => {
    const list = squads()
    if (list.length === 0) {
      if (selectedSquadID()) setSelectedSquadID("")
      return
    }
    if (list.some((squad) => squadSelectionKey(squad) === selectedSquadID())) return
    const active = list.find((squad) => isEffectiveInstallation(squad)) ?? list[0]!
    setSelectedSquadID(squadSelectionKey(active))
  })

  createEffect(() => {
    const receipt = expertSquadUninstallReceipt()
    const scope = currentScope()
    if (!receipt || (scope.kind !== "project" && scope.kind !== "session")) return
    if (receipt.directory !== scope.directory.trim()) return
    clearExpertSquadUninstallReceipt(receipt)
    showNotice(
      t("expert_squad.uninstalled_references", {
        id: receipt.id,
        count:
          receipt.replacedReferences.global + receipt.replacedReferences.projects + receipt.replacedReferences.sessions,
      }),
      "active",
    )
  })

  function clearNotice() {
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = undefined
    setNotice("")
    setNoticeTone("")
  }

  function showNotice(message: string, tone = "") {
    clearNotice()
    setNotice(message)
    setNoticeTone(tone)
    if (message) noticeTimer = setTimeout(() => setNotice(""), 3200)
  }

  return {
    refs,
    detailOpen,
    catalog,
    installationPageBusy,
    installationPageFailure,
    installationPageActionLabel,
    catalogDiagnostics,
    catalogDiagnosticsOpen,
    setCatalogDiagnosticsOpen,
    notice,
    noticeTone,
    setBusy,
    setMarketBusy,
    loading,
    diagnosticActionBusy,
    diagnosticContinuationFailure,
    marketLoading,
    catalogFilter,
    setCatalogFilter,
    catalogError,
    actionError,
    setActionError,
    configuration,
    setConfiguration,
    configurationValues,
    setConfigurationValues,
    configurationClears,
    setConfigurationClears,
    configurationLoading,
    setConfigurationLoading,
    configurationSaving,
    setConfigurationSaving,
    configurationFeedback,
    setConfigurationFeedback,
    configurationBusy,
    expandedAgentIDs,
    installedSquadSection,
    setInstalledSquadSection,
    configurationRequests,
    installedNavigation,
    currentScopeIdentity,
    captureCatalogActionScope,
    openInstalledDetail,
    returnToInstalledCatalog,
    writableScopeAvailable,
    activeBusy,
    isMarketInstallationBusy,
    isMarketActionBusy,
    currentScopeSessionID,
    scopedCatalog,
    squads,
    diagnosticCount,
    scopedMarket,
    marketFailures,
    recoveryUpdates,
    projectActiveID,
    sessionOverrideID,
    effectiveActiveID,
    isEffectiveInstallation,
    isProjectActiveInstallation,
    isSessionOverrideInstallation,
    activeAgentProjection,
    filteredSquads,
    canContinueInstallations,
    filteredCatalogEmptyMessage,
    selectedDetailKey,
    currentDetailRead,
    selectedDetailFailure,
    selectedDetailRetrying,
    currentSelectedSurface,
    currentSquad,
    isSelectableInstallation,
    fixedTaskID,
    canActivateProject,
    canActivateSession,
    canClearSessionOverride,
    loadSelectedDetail,
    setAgentExpanded,
    scopeStatus,
    refreshCatalog,
    refreshMarket,
    runInstallationContinuationAction,
    runDiagnosticAction,
    reloadCatalog,
    showNotice,
  }
}

export type SquadCatalog = ReturnType<typeof createSquadCatalog>
