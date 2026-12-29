import { expertSquadMarketDetailCandidateIDs, squadSelectionKey } from "../../../services/expert-squad-selection"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { batch, createEffect, onCleanup } from "solid-js"
import { t } from "../../../utils/i18n"
import {
  clearExpertSquadUninstallReceipt, expertSquadUninstallReceipt, loadExpertSquadDiagnostics, searchExpertSquads,
} from "../../../services/expert-squad"
import { readMarketDetails, installationContinuationFailure } from "./model"
import { createCatalogReads } from "./catalog-reads"

export function createSquadCatalog() {
  const {
    catalogState, sequences, selectedSquadID, setSelectedSquadID, setCatalog, setCatalogEntries, catalogNextCursor,
    setCatalogNextCursor, setInstallationContinuation, setInventoryStatus, setCatalogDiagnostics,
    setDiagnosticContinuation, setNotice, setNoticeTone, setLoading, setMarket, setMarketError, setMarketLoading,
    setCatalogError, setCatalogIdentity, currentScope, changeInstalledView, installedRow, selectedInstalledFilter,
    requestKey, marketSnapshot, currentSquadIndex,
  } = createCatalogReads()
  const {
    refs, detailOpen, installationPageBusy, installationPageFailure, catalogDiagnostics, loading,
    diagnosticActionBusy, diagnosticContinuationFailure, marketLoading, setActionError, currentScopeIdentity,
    scopedCatalog, squads, effectiveActiveID, isEffectiveInstallation, filteredSquads, refreshCatalog, refreshMarket,
    isDisposed,
  } = catalogState
  let noticeTimer: ReturnType<typeof setTimeout> | undefined

  async function loadMoreCatalog(): Promise<void> {
    const scope = currentScope()
    const cursor = catalogNextCursor()
    if (!cursor || (scope.kind !== "project" && scope.kind !== "session") || loading() || installationPageBusy()) return
    const sequence = sequences.catalog
    const expectedScopeIdentity = currentScopeIdentity()
    const authority = captureApiAuthority()
    const origin = document.activeElement === refs.installationsMoreButton ? refs.installationsMoreButton : undefined
    const owns = () =>
      !isDisposed() &&
      sequence === sequences.catalog &&
      currentScopeIdentity() === expectedScopeIdentity &&
      catalogNextCursor() === cursor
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
    const navigation = sequences.installedFocus
    const refresh = refreshCatalog()
    const sequence = sequences.catalog
    try {
      await refresh
    } catch {
      return // The full refresh owns its error feedback.
    }
    if (!origin || origin.isConnected || document.activeElement !== document.body || detailOpen()) return
    if (
      isDisposed() ||
      sequence !== sequences.catalog ||
      currentScopeIdentity() !== scope ||
      navigation !== sequences.installedFocus ||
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
    if (!diagnostics?.next_cursor || (scope.kind !== "project" && scope.kind !== "session") || diagnosticActionBusy()) return
    const sequence = sequences.catalog
    const expectedScopeIdentity = currentScopeIdentity()
    const authority = captureApiAuthority()
    const firstNewIndex = diagnostics.entries.length
    const origin = document.activeElement === refs.diagnosticsMoreButton ? refs.diagnosticsMoreButton : undefined
    const owns = () =>
      !isDisposed() &&
      sequence === sequences.catalog &&
      currentScopeIdentity() === expectedScopeIdentity &&
      isApiAuthorityCurrent(authority)
    setDiagnosticContinuation({ kind: "loading" })
    try {
      const page = await loadExpertSquadDiagnostics(scope.directory, {
        cursor: diagnostics.next_cursor,
        limit: 20,
        authority,
      })
      if (!owns()) return
      const ownsFocus = origin && document.activeElement === origin
      setCatalogDiagnostics({
        entries: [...diagnostics.entries, ...page.entries],
        next_cursor: page.next_cursor,
        total_count: page.total_count,
      })
      if (ownsFocus && page.entries.length) {
        queueMicrotask(() => {
          if (!owns()) return
          if (!refs.diagnosticDisclosure?.isConnected || !refs.diagnosticDisclosure.open) return
          if (document.activeElement !== origin && document.activeElement !== document.body) return
          const row = refs.diagnosticDisclosure.querySelector<HTMLElement>(`[data-diagnostic-index="${firstNewIndex}"]`)
          const target = row?.querySelector<HTMLElement>("summary") ?? row
          if (target?.isConnected) target.focus()
        })
      }
    } catch (error) {
      if (!(error instanceof ApiAuthorityChangedError) && owns()) {
        setDiagnosticContinuation({ kind: "failed", error })
      }
    } finally {
      if (!isDisposed() && sequence === sequences.catalog && currentScopeIdentity() === expectedScopeIdentity) {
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
    const sequence = sequences.catalog
    try {
      await refresh
    } catch {
      return // The full refresh owns its error feedback.
    }
    if (!origin || origin.isConnected || document.activeElement !== document.body) return
    if (
      isDisposed() ||
      sequence !== sequences.catalog ||
      currentScopeIdentity() !== expectedScopeIdentity ||
      !isApiAuthorityCurrent(authority)
    )
      return
    const target = refs.diagnosticDisclosure?.isConnected
      ? refs.diagnosticDisclosure.querySelector<HTMLElement>("summary")
      : selectedInstalledFilter()
    if (target?.isConnected) target.focus()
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
      sequences.catalog++
      sequences.market++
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
    const sequence = ++sequences.marketDetail
    if (ids.length === 0) return
    void readMarketDetails(ids, scope).then((results) => {
      if (
        isDisposed() ||
        sequence !== sequences.marketDetail ||
        currentScopeIdentity() !== identity ||
        marketSnapshot() !== snapshot ||
        !isApiAuthorityCurrent(scope.authority)
      )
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
  onCleanup(clearNotice)

  function showNotice(message: string, tone = "") {
    if (isDisposed()) return
    clearNotice()
    setNotice(message)
    setNoticeTone(tone)
    if (message) {
      noticeTimer = setTimeout(() => {
        noticeTimer = undefined
        if (!isDisposed()) setNotice("")
      }, 3200)
    }
  }

  return {
    ...catalogState, currentScope, runInstallationContinuationAction, runDiagnosticAction, reloadCatalog, showNotice,
  }
}

export type SquadCatalog = ReturnType<typeof createSquadCatalog>
