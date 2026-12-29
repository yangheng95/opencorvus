import {
  squadSelectionKey,
  squadInstallationKey,
  squadRefreshSelectionAfterUninstall,
} from "../../../services/expert-squad-selection"
import { batch, createEffect } from "solid-js"
import { t } from "../../../utils/i18n"
import { workLedgerProjects } from "../../../services/work-ledger"
import { disambiguatedProjectLabel } from "../../../utils/project-directory"
import { formatErrorSummary } from "../../../utils/error-details"
import {
  clearSessionExpertSquadOverride,
  exportExpertSquadArchive,
  updateExpertSquadPackage,
  uninstallExpertSquadPackage,
  loadExpertSquadConfiguration,
  setProjectExpertSquadActive,
  setSessionExpertSquadActive,
  updateExpertSquadConfiguration,
  type ExpertSquadConfiguration,
  type ExpertSquadMarketItem,
  type ExpertSquadInstallationScope,
  type ExpertSquadUpdateSource,
} from "../../../services/expert-squad"
import { captureApiAuthority } from "../../../services/api"
import { showAppDialog } from "../../../services/app-dialog"
import { type SquadCatalog } from "./catalog"
import { type MarketInstallation, type InstalledSquadSection } from "./model"
import { saveBase64Archive } from "./presentation"
import {
  canSaveSquadConfiguration,
  clearRetainedSquadConfigDraft,
  collectSquadConfigurationUpdates,
  getRetainedSquadConfigDraft,
  retainSquadConfigurationEdits,
  mergeSquadConfigurationDraft,
  isSquadConfigurationInvalid,
  setRetainedSquadConfigDraft,
} from "./configuration-draft"

export function createSquadActions(scope: SquadCatalog) {
  const {
    setBusy,
    setMarketBusy,
    setActionError,
    configuration,
    setConfiguration,
    configurationValues,
    setConfigurationValues,
    configurationClears,
    setConfigurationClears,
    setConfigurationLoading,
    setConfigurationSaving,
    configurationFeedback,
    setConfigurationFeedback,
    configurationBusy,
    hasUnsavedConfigurationDraft,
    setInstalledSquadSection,
    configurationRequests,
    currentScopeIdentity,
    captureCatalogActionScope,
    activeBusy,
    isMarketInstallationBusy,
    projectActiveID,
    sessionOverrideID,
    selectedSquadID,
    selectedDetailKey,
    returnToInstalledCatalog,
    currentSquad,
    canActivateProject,
    canActivateSession,
    canClearSessionOverride,
    refreshCatalog,
    refreshMarket,
    showNotice,
    isDisposed,
  } = scope
  let uninstallDialogOpen = false
  let pendingFailedActivation:
    | { kind: "project" | "session" | "clear-session"; squadID?: string; scopeIdentity: string }
    | null = null

  createEffect(() => {
    const scopeIdentity = currentScopeIdentity()
    const error = scope.actionError()
    const projectID = projectActiveID()
    const sessionOverride = sessionOverrideID()
    if (!error || !pendingFailedActivation) return
    if (pendingFailedActivation.scopeIdentity !== scopeIdentity) {
      pendingFailedActivation = null
      return
    }
    const confirmed =
      (pendingFailedActivation.kind === "project" &&
        Boolean(pendingFailedActivation.squadID) &&
        projectID === pendingFailedActivation.squadID) ||
      (pendingFailedActivation.kind === "session" &&
        Boolean(pendingFailedActivation.squadID) &&
        sessionOverride === pendingFailedActivation.squadID) ||
      (pendingFailedActivation.kind === "clear-session" && !sessionOverride)
    if (!confirmed) return
    const kind = pendingFailedActivation.kind
    pendingFailedActivation = null
    setActionError("")
    showNotice(
      t(
        kind === "project"
          ? "expert_squad.activated_project"
          : kind === "session"
            ? "expert_squad.activated_session"
            : "expert_squad.cleared_session_override",
      ),
      "active",
    )
  })
  async function runBusy(
    key: string,
    fn: () => Promise<void>,
    expectedScopeIdentity = currentScopeIdentity(),
    isCurrent: () => boolean = () => !isDisposed() && currentScopeIdentity() === expectedScopeIdentity,
  ) {
    if (activeBusy()) return
    setBusy({ key, scopeIdentity: expectedScopeIdentity })
    setActionError("")
    try {
      await fn()
    } catch (error) {
      const message = formatErrorSummary(error)
      if (isCurrent()) setActionError(message)
    } finally {
      if (!isDisposed()) {
        setBusy((current) => (current?.key === key && current.scopeIdentity === expectedScopeIdentity ? null : current))
      }
    }
  }

  async function runMarketBusy(
    itemID: string,
    installationScope: ExpertSquadInstallationScope,
    key: string,
    fn: () => Promise<void>,
    expectedScopeIdentity = currentScopeIdentity(),
    isCurrent: () => boolean = () => !isDisposed() && currentScopeIdentity() === expectedScopeIdentity,
  ) {
    if (isMarketInstallationBusy(itemID, installationScope)) return
    const action = { key, scopeIdentity: expectedScopeIdentity, itemID, installationScope }
    setMarketBusy((current) => [...current, action])
    setActionError("")
    try {
      await fn()
    } catch (error) {
      const message = formatErrorSummary(error)
      if (isCurrent()) setActionError(message)
    } finally {
      if (!isDisposed()) {
        setMarketBusy((current) =>
          current.filter((candidate) => candidate.key !== key || candidate.scopeIdentity !== expectedScopeIdentity),
        )
      }
    }
  }

  function restoreDetailFocusAfterRefresh(
    isCurrent: () => boolean,
    trigger: HTMLElement | undefined,
    hadDetailFocus: boolean,
    preferredTarget?: () => HTMLElement | undefined,
  ) {
    window.requestAnimationFrame(() => {
      if (!isCurrent() || !scope.detailOpen()) return
      const active = document.activeElement
      if (active && active !== document.body && active !== trigger && active.isConnected) return
      if (!hadDetailFocus && active !== document.body) return
      const preferred = preferredTarget?.()
      const target =
        preferred?.isConnected && !(preferred instanceof HTMLButtonElement && preferred.disabled)
          ? preferred
          : scope.refs.installedBackButton?.isConnected
            ? scope.refs.installedBackButton
            : scope.refs.installedDetailHeading
      if (target?.isConnected) target.focus({ preventScroll: true })
    })
  }

  async function activateProject() {
    if (!canActivateProject()) return
    const squad = currentSquad()
    const captured = captureCatalogActionScope()
    if (!captured) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const hadDetailFocus = Boolean(trigger && scope.refs.installedLayout?.contains(trigger))
    const actionScope = captured.scope
    const actionScopeIdentity = captured.identity
    const directory = actionScope.directory
    if (!squad || !directory || projectActiveID() === squad.id) return
    pendingFailedActivation = null
    await runBusy(
      "activate-project",
      async () => {
        try {
          await setProjectExpertSquadActive(squad.id, directory, {
            authority: actionScope.authority,
            isCurrentDirectory: () => currentScopeIdentity() === actionScopeIdentity,
          })
        } catch (error) {
          pendingFailedActivation = { kind: "project", squadID: squad.id, scopeIdentity: actionScopeIdentity }
          throw error
        }
        if (!captured.current()) return
        try {
          await refreshCatalog({ kind: "installation", key: squadSelectionKey(squad) }, actionScope, actionScopeIdentity)
        } catch {
          // refreshCatalog owns catalogError and Retry; do not overwrite the committed mutation with an actionError.
          return
        }
        if (!captured.current()) return
        const targetLabel = disambiguatedProjectLabel({
          directory,
          projects: workLedgerProjects(),
          unknownName: t("task.project.unknown"),
          implicitProjectName: t("work_ledger.implicit_project_row"),
        })
        showNotice(
          targetLabel ? `${t("expert_squad.activated_project")} · ${targetLabel}` : t("expert_squad.activated_project"),
          "active",
        )
        restoreDetailFocusAfterRefresh(captured.current, trigger, hadDetailFocus)
      },
      actionScopeIdentity,
      captured.current,
    )
  }

  async function activateSession() {
    if (!canActivateSession()) return
    const squad = currentSquad()
    const captured = captureCatalogActionScope()
    if (!captured) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const hadDetailFocus = Boolean(trigger && scope.refs.installedLayout?.contains(trigger))
    const actionScope = captured.scope
    const actionScopeIdentity = captured.identity
    const sessionID = actionScope.kind === "session" ? actionScope.sessionID : ""
    const directory = actionScope.directory
    if (!squad || !sessionID || !directory || sessionOverrideID() === squad.id) return
    pendingFailedActivation = null
    await runBusy(
      "activate-session",
      async () => {
        try {
          await setSessionExpertSquadActive(sessionID, squad.id, directory, actionScope.authority)
        } catch (error) {
          pendingFailedActivation = { kind: "session", squadID: squad.id, scopeIdentity: actionScopeIdentity }
          throw error
        }
        if (!captured.current()) return
        try {
          await refreshCatalog({ kind: "installation", key: squadSelectionKey(squad) }, actionScope, actionScopeIdentity)
        } catch {
          return
        }
        if (!captured.current()) return
        showNotice(t("expert_squad.activated_session"), "active")
        restoreDetailFocusAfterRefresh(captured.current, trigger, hadDetailFocus)
      },
      actionScopeIdentity,
      captured.current,
    )
  }

  async function clearSessionOverride() {
    if (!canClearSessionOverride()) return
    const captured = captureCatalogActionScope()
    if (!captured) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const hadDetailFocus = Boolean(trigger && scope.refs.installedLayout?.contains(trigger))
    const actionScope = captured.scope
    const actionScopeIdentity = captured.identity
    const sessionID = actionScope.kind === "session" ? actionScope.sessionID : ""
    const directory = actionScope.directory
    if (!sessionID || !directory || !sessionOverrideID()) return
    pendingFailedActivation = null
    await runBusy(
      "clear-session-override",
      async () => {
        try {
          await clearSessionExpertSquadOverride(sessionID, directory, actionScope.authority)
        } catch (error) {
          pendingFailedActivation = { kind: "clear-session", scopeIdentity: actionScopeIdentity }
          throw error
        }
        if (!captured.current()) return
        try {
          await refreshCatalog({ kind: "effective" }, actionScope, actionScopeIdentity)
        } catch {
          return
        }
        if (!captured.current()) return
        showNotice(t("expert_squad.cleared_session_override"), "active")
        restoreDetailFocusAfterRefresh(captured.current, trigger, hadDetailFocus)
      },
      actionScopeIdentity,
      captured.current,
    )
  }

  async function updateMarketItem(item: ExpertSquadMarketItem, installation: MarketInstallation) {
    const captured = captureCatalogActionScope()
    const installedScope = installation.installation_scope
    if (!captured) return
    await runMarketBusy(
      item.id,
      installedScope,
      `update-market:${item.id}:${installedScope}`,
      async () => {
        const result = await updateExpertSquadPackage(
          captured.scope.directory,
          item.id,
          installedScope,
          "builtin",
          installation.installed_package_digest,
          captured.scope.authority,
        )
        if (!captured.current()) return
        await refreshMarket(item.id, captured.scope, captured.identity)
        await refreshCatalog(
          { kind: "installation", key: squadInstallationKey(result.receipt.after) },
          captured.scope,
          captured.identity,
        )
        if (!captured.current()) return
        showNotice(
          t("expert_squad.updated", {
            id: result.receipt.after.id,
            version: result.receipt.after.version ?? "",
          }),
          "active",
        )
      },
      captured.identity,
      captured.current,
    )
  }

  async function exportCurrent() {
    const squad = currentSquad()
    const captured = captureCatalogActionScope()
    if (!squad || !captured || squad.built_in || squad.source.kind !== "installed_package") return
    const installationScope = squad.source.installation_scope
    await runBusy(
      `export:${installationScope}:${squad.id}`,
      async () => {
        const result = await exportExpertSquadArchive(
          captured.scope.directory,
          squad.id,
          installationScope,
          captured.scope.authority,
        )
        if (!captured.current()) return
        const outcome = await saveBase64Archive(result.filename, result.archiveBase64)
        if (outcome === "saved" && captured.current()) {
          showNotice(t("expert_squad.exported", { id: result.id, count: result.fileCount }), "active")
        } else if (outcome === "handoff" && captured.current()) {
          showNotice(t("artifact.actions.download_started"), "active")
        }
      },
      captured.identity,
      captured.current,
    )
  }

  async function updateCurrent(source: ExpertSquadUpdateSource) {
    const squad = currentSquad()
    const captured = captureCatalogActionScope()
    if (!squad || !captured || squad.built_in || squad.source.kind !== "installed_package") return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const hadDetailFocus = Boolean(
      trigger &&
        (scope.refs.installedLayout?.contains(trigger) ||
          Boolean(trigger.closest(".expert-squad-package-menu")) ||
          trigger === scope.refs.packageActionsTrigger),
    )
    const installationScope = squad.source.installation_scope
    const expectedCurrentPackageDigest = squad.source.package_digest
    await runBusy(
      `update:${installationScope}:${squad.id}:${source}`,
      async () => {
        const result = await updateExpertSquadPackage(
          captured.scope.directory,
          squad.id,
          installationScope,
          source,
          expectedCurrentPackageDigest,
          captured.scope.authority,
        )
        if (!captured.current()) return
        await Promise.all([
          refreshCatalog(
            { kind: "installation", key: squadInstallationKey(result.receipt.after) },
            captured.scope,
            captured.identity,
          ),
          refreshMarket(result.receipt.after.id, captured.scope, captured.identity),
        ])
        if (!captured.current()) return
        showNotice(
          t("expert_squad.updated", {
            id: result.receipt.after.id,
            version: result.receipt.after.version ?? "",
          }),
          "active",
        )
        restoreDetailFocusAfterRefresh(
          captured.current,
          trigger,
          hadDetailFocus,
          () => scope.refs.packageActionsTrigger,
        )
      },
      captured.identity,
      captured.current,
    )
  }

  async function uninstallInstalledSquad(
    id: string,
    installedScope: ExpertSquadInstallationScope,
    busyKey: string,
  ): Promise<void> {
    const captured = captureCatalogActionScope()
    if (!captured || activeBusy() || uninstallDialogOpen) return
    const scopeLabel = t(installedScope === "project" ? "expert_squad.package_project" : "expert_squad.package_global")
    const qualifiedIdentity =
      installedScope === "project" && captured.scope.directory
        ? `${id} (${scopeLabel} · ${captured.scope.directory})`
        : `${id} (${scopeLabel})`
    uninstallDialogOpen = true
    let dialog: Awaited<ReturnType<typeof showAppDialog>>
    try {
      dialog = await showAppDialog({
        title: t("expert_squad.uninstall"),
        message: t("expert_squad.uninstall_confirm_replace", { id: qualifiedIdentity }),
        cancel: true,
        okLabel: t("expert_squad.uninstall"),
        okTone: "danger",
        openingGuard: captured.current,
      })
    } finally {
      uninstallDialogOpen = false
    }
    if (!dialog.confirmed || !captured.current()) return
    const action = async () => {
      const nextSelection = squadRefreshSelectionAfterUninstall(selectedSquadID(), {
        id,
        installationScope: installedScope,
      })
      await uninstallExpertSquadPackage(captured.scope.directory, id, installedScope, captured.scope.authority)
      if (!captured.current()) return
      if (nextSelection) {
        await Promise.all([
          refreshCatalog(nextSelection, captured.scope, captured.identity),
          refreshMarket(undefined, captured.scope, captured.identity),
        ])
        if (captured.current()) returnToInstalledCatalog()
      } else {
        await Promise.all([
          refreshCatalog(nextSelection, captured.scope, captured.identity),
          refreshMarket(undefined, captured.scope, captured.identity),
        ])
      }
    }
    await runBusy(busyKey, action, captured.identity, captured.current)
  }

  async function uninstallCurrent(): Promise<void> {
    const squad = currentSquad()
    if (!squad || squad.built_in || squad.source.kind !== "installed_package") return
    await uninstallInstalledSquad(
      squad.id,
      squad.source.installation_scope,
      `uninstall:${squad.source.installation_scope}:${squad.id}`,
    )
  }

  function syncRetainedConfigurationDraft(
    nextValues: Record<string, string | boolean | undefined>,
    nextClears: Record<string, boolean>,
  ): void {
    const current = configuration()
    const identity = currentScopeIdentity()
    const selection = selectedDetailKey()
    if (!current || !identity || !selection) return
    const draft = retainSquadConfigurationEdits(current.fields, nextValues, nextClears, captureApiAuthority().revision)
    if (draft) setRetainedSquadConfigDraft(identity, selection, draft)
    else clearRetainedSquadConfigDraft(identity, selection)
  }

  function acceptConfiguration(next: ExpertSquadConfiguration, identity?: string, selection?: string): void {
    const retained =
      identity && selection
        ? getRetainedSquadConfigDraft(identity, selection, captureApiAuthority().revision)
        : undefined
    const { values, clears } = mergeSquadConfigurationDraft(next.fields, retained)
    batch(() => {
      setConfigurationValues(values)
      setConfigurationClears(clears)
      setConfiguration(next)
    })
    if (retained) syncRetainedConfigurationDraft(values, clears)
  }

  async function openConfiguration(options?: { confirmDiscard?: boolean }): Promise<boolean> {
    const squad = currentSquad()
    const captured = captureCatalogActionScope()
    if (!squad?.configuration || !captured || squad.source.kind !== "installed_package" || configurationBusy()) return false
    const selection = selectedDetailKey()
    if (options?.confirmDiscard && hasUnsavedConfigurationDraft()) {
      const decision = await showAppDialog({
        title: t("mission_board.unsaved.title"),
        message: t("mission_board.unsaved.message"),
        kind: "warning",
        cancel: true,
        cancelLabel: t("mission_board.unsaved.keep"),
        okLabel: t("mission_board.unsaved.discard"),
        okTone: "danger",
        openingGuard: () => captured.current() && selectedDetailKey() === selection && hasUnsavedConfigurationDraft(),
      })
      if (!decision.confirmed || !captured.current() || selectedDetailKey() !== selection) return false
    }
    const sequence = ++configurationRequests.load
    const owns = () =>
      sequence === configurationRequests.load &&
      captured.current() &&
      selectedDetailKey() === selection &&
      Boolean(currentSquad())
    setConfigurationLoading(true)
    setConfigurationFeedback(undefined)
    setActionError("")
    let completed = false
    try {
      const next = await loadExpertSquadConfiguration(
        captured.scope.directory,
        squad.id,
        squad.source.installation_scope,
        captured.scope.authority,
      )
      if (owns()) {
        if (options?.confirmDiscard) clearRetainedSquadConfigDraft(captured.identity, selection)
        acceptConfiguration(next, captured.identity, selection)
        completed = true
      }
    } catch (error) {
      if (owns()) {
        setConfigurationFeedback({ kind: "failed", operation: "load", error })
        completed = true
      }
    } finally {
      if (owns()) setConfigurationLoading(false)
    }
    return completed
  }

  function selectInstalledSquadSection(value: string): void {
    const section = value as InstalledSquadSection
    setInstalledSquadSection(section)
    if (section === "configuration" && currentSquad()?.configuration && !configuration()) {
      void openConfiguration()
    }
  }

  function updateConfigurationValue(key: string, value: string | boolean | undefined): void {
    if (configurationFeedback()?.kind === "saved") setConfigurationFeedback(undefined)
    const nextValues = { ...configurationValues(), [key]: value }
    const clear = value === undefined && configuration()?.fields.some((field) => field.key === key && field.configured)
    const nextClears = { ...configurationClears(), [key]: clear }
    batch(() => {
      setConfigurationValues(nextValues)
      setConfigurationClears(nextClears)
    })
    syncRetainedConfigurationDraft(nextValues, nextClears)
  }

  function toggleConfigurationClear(key: string): void {
    if (configurationFeedback()?.kind === "saved") setConfigurationFeedback(undefined)
    const nextClears = { ...configurationClears(), [key]: !configurationClears()[key] }
    setConfigurationClears(nextClears)
    syncRetainedConfigurationDraft(configurationValues(), nextClears)
  }

  function configurationInvalid(): boolean {
    return isSquadConfigurationInvalid(configuration(), configurationValues(), configurationClears())
  }

  function canSaveConfiguration(): boolean {
    return canSaveSquadConfiguration(configuration(), configurationValues(), configurationClears(), configurationBusy())
  }

  async function saveConfiguration(): Promise<boolean> {
    const current = configuration()
    const scope = captureCatalogActionScope()
    const selectedInstallation = currentSquad()
    const configurationInstallation = current ? squadInstallationKey(current) : ""
    if (
      !current ||
      !scope ||
      !selectedInstallation ||
      squadSelectionKey(selectedInstallation) !== configurationInstallation ||
      !canSaveConfiguration()
    ) {
      return false
    }
    const selection = selectedDetailKey()
    const sequence = ++configurationRequests.save
    const owns = () =>
      sequence === configurationRequests.save &&
      scope.current() &&
      selectedDetailKey() === selection &&
      Boolean(currentSquad())
    const updates = collectSquadConfigurationUpdates(current.fields, configurationValues(), configurationClears())
    setConfigurationSaving(true)
    setConfigurationFeedback(undefined)
    try {
      const next = await updateExpertSquadConfiguration(
        scope.scope.directory,
        current.id,
        current.installationScope,
        updates,
        scope.scope.authority,
      )
      if (!owns()) return false
      clearRetainedSquadConfigDraft(scope.identity, selection)
      acceptConfiguration(next)
      setConfigurationFeedback({ kind: "saved" })
      return true
    } catch (error) {
      if (owns()) setConfigurationFeedback({ kind: "failed", operation: "save", error })
      return false
    } finally {
      if (owns()) setConfigurationSaving(false)
    }
  }

  return {
    ...scope,
    activateProject,
    activateSession,
    clearSessionOverride,
    updateMarketItem,
    exportCurrent,
    updateCurrent,
    uninstallCurrent,
    openConfiguration,
    selectInstalledSquadSection,
    updateConfigurationValue,
    toggleConfigurationClear,
    configurationInvalid,
    canSaveConfiguration,
    saveConfiguration,
  }
}

export type ExpertSquadModel = ReturnType<typeof createSquadActions>
