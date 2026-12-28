import {
  expertSquadMarketDetailCandidateIDs, squadSelectionKey, squadInstallationKey, parseSquadInstallationKey,
  type SquadRefreshSelection,
} from "../../../services/expert-squad-selection"
import { ApiError, ApiAuthorityChangedError, isApiAuthorityCurrent } from "../../../services/api"
import { t } from "../../../utils/i18n"
import {
  repairObsoleteBundledExpertSquads, loadExpertSquadCatalog, loadExpertSquadInventoryStatus,
  loadExpertSquadDiagnostics, loadExpertSquadMarket, inspectExpertSquad, searchExpertSquads,
} from "../../../services/expert-squad"
import { expertSquadCatalogScope } from "../../../services/expert-squad-scope"
import { showAppDialog } from "../../../services/app-dialog"
import { catalogScopeIdentity, readMarketDetails } from "./model"
import { createCatalogState } from "./catalog-state"

export function createCatalogReads() {
  const state = createCatalogState()
  const {
    catalogState, sequences, selectedSquadID, setSelectedSquadID, setCatalog, setCatalogEntries,
    setCatalogNextCursor, setInstallationContinuation, setInventoryStatus, setCatalogDiagnostics,
    setDiagnosticContinuation, setLoading, setMarket, setMarketError, setMarketLoading,
    setCatalogError, setCatalogIdentity, currentSquadIndex,
  } = state
  const { currentScopeIdentity, effectiveActiveID, squads, scopedCatalog } = catalogState

  async function refreshCatalog(
    selection?: SquadRefreshSelection,
    scope = expertSquadCatalogScope(),
    expectedScopeIdentity = catalogScopeIdentity(scope),
  ): Promise<void> {
    if (currentScopeIdentity() !== expectedScopeIdentity) return
    setInstallationContinuation(undefined)
    if (scope.kind === "unavailable" || scope.kind === "pending") {
      sequences.catalog++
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
    const sequence = ++sequences.catalog
    try {
      const repair = await repairObsoleteBundledExpertSquads(scope.directory, scope.authority)
      const ownsCatalogRequest = () =>
        !catalogState.isDisposed() &&
        sequence === sequences.catalog &&
        currentScopeIdentity() === expectedScopeIdentity &&
        selectedSquadID() === selectionAtEntry &&
        isApiAuthorityCurrent(scope.authority)
      if (!ownsCatalogRequest()) return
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
          openingGuard: ownsCatalogRequest,
        })
        if (repair.repaired.length) void refreshMarket(undefined, scope, expectedScopeIdentity)
      }
      if (!ownsCatalogRequest()) return
      const [catalogResult, entriesResult, statusResult, diagnosticsResult] = await Promise.allSettled([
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
      if (!ownsCatalogRequest()) return
      if (entriesResult.status === "rejected") {
        throw entriesResult.reason
      }
      const entries = entriesResult.value
      const next = catalogResult.status === "fulfilled" ? catalogResult.value : null
      const status = statusResult.status === "fulfilled" ? statusResult.value : null
      const diagnostics = diagnosticsResult.status === "fulfilled" ? diagnosticsResult.value : null
      const installations = [...entries.entries]
      const activeKey = next
        ? squadInstallationKey(
            next.active.package_revision.scope === "built_in"
              ? { installationScope: "built_in", id: next.active.package_revision.id }
              : {
                  installationScope: next.active.package_revision.scope,
                  namespace: next.active.package_revision.namespace,
                  id: next.active.package_revision.id,
                },
          )
        : ""
      const desired = selection?.kind === "effective" ? activeKey : (selection?.key ?? selectedSquadID())
      const exactRequests: Array<{ request: ReturnType<typeof parseSquadInstallationKey>; required: boolean }> = []
      if (activeKey) {
        exactRequests.push({ request: parseSquadInstallationKey(activeKey), required: true })
      }
      if (desired && desired !== activeKey) {
        exactRequests.push({ request: parseSquadInstallationKey(desired), required: false })
      }
      for (const { request, required } of exactRequests) {
        const present = installations.some((entry) => squadSelectionKey(entry) === squadInstallationKey(request))
        if (present) continue
        try {
          const exact = await inspectExpertSquad({ directory: scope.directory, ...request, authority: scope.authority })
          installations.unshift(exact)
        } catch (error) {
          if (!required && error instanceof ApiError && error.status === 404) continue
          throw error
        }
      }
      if (!ownsCatalogRequest()) return
      setCatalog(next)
      setCatalogEntries(installations)
      setCatalogNextCursor(entries.next_cursor)
      setInventoryStatus(status)
      setCatalogDiagnostics(diagnostics)
      setCatalogIdentity(expectedScopeIdentity)
      setCatalogError(catalogResult.status === "rejected" ? { error: catalogResult.reason } : null)
      const selected =
        installations.find((squad) => squadSelectionKey(squad) === desired) ??
        (activeKey ? installations.find((squad) => squadSelectionKey(squad) === activeKey) : undefined) ??
        installations[0]
      setSelectedSquadID(selected ? squadSelectionKey(selected) : "")
    } catch (error) {
      if (
        !(error instanceof ApiAuthorityChangedError) &&
        !catalogState.isDisposed() &&
        sequence === sequences.catalog &&
        currentScopeIdentity() === expectedScopeIdentity &&
        selectedSquadID() === selectionAtEntry &&
        isApiAuthorityCurrent(scope.authority)
      ) {
        setCatalogError({ error })
      }
      throw error
    } finally {
      if (!catalogState.isDisposed() && sequence === sequences.catalog && currentScopeIdentity() === expectedScopeIdentity) {
        setLoading(false)
      }
    }
  }

  async function refreshMarket(
    nextSelectedID?: string,
    scope = expertSquadCatalogScope(),
    expectedScopeIdentity = catalogScopeIdentity(scope),
  ): Promise<void> {
    if (currentScopeIdentity() !== expectedScopeIdentity) return
    sequences.marketDetail++
    if (scope.kind === "unavailable" || scope.kind === "pending") {
      sequences.market++
      setMarket(undefined)
      setMarketError(undefined)
      setMarketLoading(false)
      return
    }
    setMarketLoading(true)
    const sequence = ++sequences.market
    try {
      const next = await loadExpertSquadMarket(scope.directory, {
        authority: scope.authority,
        availability: "all",
        limit: 20,
      })
      if (
        catalogState.isDisposed() ||
        sequence !== sequences.market ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        !isApiAuthorityCurrent(scope.authority)
      )
        return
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
      if (
        catalogState.isDisposed() ||
        sequence !== sequences.market ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        !isApiAuthorityCurrent(scope.authority)
      )
        return
      setMarketError(undefined)
      setMarket({ index: next.entries, details, complete: indexComplete, identity: expectedScopeIdentity })
    } catch (error) {
      if (
        catalogState.isDisposed() ||
        error instanceof ApiAuthorityChangedError ||
        sequence !== sequences.market ||
        currentScopeIdentity() !== expectedScopeIdentity ||
        !isApiAuthorityCurrent(scope.authority)
      )
        return
      setMarket(undefined)
      setMarketError({ identity: expectedScopeIdentity, error })
    } finally {
      if (!catalogState.isDisposed() && sequence === sequences.market && currentScopeIdentity() === expectedScopeIdentity) {
        setMarketLoading(false)
      }
    }
  }

  return { ...state, catalogState: { ...catalogState, refreshCatalog, refreshMarket } }
}
