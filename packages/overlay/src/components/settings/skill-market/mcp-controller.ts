import { createEffect, createMemo, createUniqueId, on, onCleanup } from "solid-js"
import { createMcpStatus } from "./mcp-status"
import { createMcpAddDraft } from "./mcp-add-draft"
import { localeTag, t } from "../../../utils/i18n"
import { captureApiAuthority, onAuthChange } from "../../../services/api"
import { createVisibilityInterval } from "../../../utils/visibility-interval"
import {
  currentExternalMcpDiscoveryReport, currentExternalMcpError, importDiscoveredExternalMcp, scanExternalMcp,
  type ExternalMcpDiscoveryItem,
} from "../../../services/external-mcp-discovery"
import { bumpMcpCatalogRevision } from "../../../services/mcp"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { createSettingsProjectFolderPicker } from "../SettingsProjectFolderButton"
import { type ResourceScope } from "./scope"
import { MCP_STATUS_REFRESH_INTERVAL_MS, type FormSelectOption } from "./model"
import { mcpConnectionAction } from "./presentation"
import { createMcpOperations } from "./mcp-operations"

const pendingSubmittedAddDrafts = new Map<string, { form: unknown; name: string; shownName: string }>()
onAuthChange(() => pendingSubmittedAddDrafts.clear())

export function createMcpController(scope: ResourceScope) {
  const {
    refs,
    marketNumber,
    setNotice,
    setLoading,
    setPanelNotice,
    setPanelError,
    selectedDirectory,
    currentDirectory,
    mcpPanelActive,
    notifyResourceChange,
  } = scope
  const mcpTypeOptions = (): FormSelectOption[] => [
    { value: "remote", label: t("mcp.type.remote") },
    { value: "local", label: t("mcp.type.local") },
  ]

  const mcpTransportOptions = (): FormSelectOption[] => [
    { value: "streamable-http", label: t("mcp.transport.streamable_http") },
    { value: "sse", label: t("mcp.transport.sse") },
  ]
  const mcpCredentialOptions = (): FormSelectOption[] => [
    { value: "none", label: t("mcp.credential.none") },
    { value: "query", label: t("mcp.credential.query") },
    { value: "bearer", label: t("mcp.credential.bearer") },
    { value: "header", label: t("mcp.credential.header") },
  ]
  const status = createMcpStatus(scope)
  const { mcp, ownsMcpScope, mcpStatusCurrent, mcpReadFailure, refreshMcpStatus, retireMcpStatus } = status
  const mcpEntries = createMemo(() => Object.entries(mcp()))
  const canBrowseMcpActions = createMemo(
    () => mcpEntries().filter(([, connection]) => mcpConnectionAction(connection)).length > 1,
  )
  const mcpConnectionNavigation = createSearchResultNavigation(
    () =>
      Array.from(refs.mcpList?.querySelectorAll<HTMLButtonElement>('[data-ui="mcp-connection-action"]:enabled') ?? []),
    {
      pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
      pageRow: (action) => action.closest<HTMLElement>(".extension-settings-row"),
    },
  )

  const externalMcpReport = createMemo(() =>
    mcpPanelActive() ? currentExternalMcpDiscoveryReport(selectedDirectory()) : null,
  )
  const externalMcpItems = createMemo(() => externalMcpReport()?.items ?? [])
  const actionableExternalMcpItems = createMemo(() =>
    externalMcpItems().filter((item) => item.status === "importable" || item.status === "name_conflict"),
  )

  async function handleImportDiscoveredMcp(items: readonly ExternalMcpDiscoveryItem[]) {
    if (items.length === 0) return
    const directory = currentDirectory()
    const owner = { directory, authority: captureApiAuthority() }
    setNotice(undefined)
    const result = await importDiscoveredExternalMcp({
      ...owner,
      targetScope: directory ? "project" : "global",
      items: items.map((item) => ({
        targetID: item.id,
        ...(item.status === "name_conflict" ? { targetName: item.suggestedTargetName } : {}),
      })),
    })
    if (!ownsMcpScope(owner)) return
    if (!result) {
      const details = currentExternalMcpError()
      if (details) setPanelNotice("mcp.discovery.import_failed", { details })
      return
    }
    const { imported, skipped, refreshIssues } = result
    const key = !imported.length
      ? "mcp.discovery.import_skipped"
      : skipped.length
        ? "mcp.discovery.import_partial"
        : "mcp.discovery.import_success"
    setPanelNotice(key, {
      tone: skipped.length || !imported.length ? "warning" : "success",
      vars: () => ({
        count: marketNumber(imported.length),
        skipped: marketNumber(skipped.length),
        names: new Intl.ListFormat(localeTag()).format(imported.map((entry) => entry.name)),
      }),
      details: skipped.map((entry) => `${entry.targetID}: ${entry.reason}`).join("\n") || undefined,
      refreshIssues,
    })
    if (imported.length) {
      bumpMcpCatalogRevision()
      notifyResourceChange()
      await refreshMcpStatus(owner)
    }
  }

  async function reloadCurrentPanel(options: { directory?: string } = {}) {
    const directory = options.directory ?? currentDirectory()
    if (!directory) {
      setLoading(false)
      setNotice(undefined)
      return
    }
    setLoading(true)
    setNotice(undefined)
    const owner = { directory, authority: captureApiAuthority() }
    void scanExternalMcp({ directory, authority: owner.authority })
    try {
      const servers = await refreshMcpStatus({ directory, authority: owner.authority })
      if (servers && ownsMcpScope(owner)) {
        const activeDraft = currentDraft()
        const pending = activeDraft ? pendingSubmittedAddDrafts.get(activeDraft.key) : undefined
        if (activeDraft && pending && pending.form === activeDraft.form && Object.hasOwn(servers, pending.name)) {
          pendingSubmittedAddDrafts.delete(activeDraft.key)
          discard(activeDraft)
          bumpMcpCatalogRevision()
          notifyResourceChange()
          setPanelNotice("mcp.earlier_add_completed", {
            tone: "success",
            vars: () => ({ name: pending.shownName }),
          })
        }
      }
    } catch (e) {
      if (ownsMcpScope(owner)) setPanelError(e)
    } finally {
      if (ownsMcpScope(owner)) setLoading(false)
    }
  }

  // ── Add MCP inline form ──

  const mcpProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => refs.mcpProjectScopeTrigger,
    active: mcpPanelActive,
  })

  const mcpAddFormID = createUniqueId()

  const draft = createMcpAddDraft(scope)
  const { currentDraft, discard } = draft
  const operations = createMcpOperations(scope, status, draft, mcpAddFormID, mcpEntries, pendingSubmittedAddDrafts)
  const {
    handleDeleteAllMcp, handleDeleteSingleMcp, handleEditMcp, handleMcpConnection, handleMcpAuthorization, handleAddMcp,
  } = operations

  createEffect(on([mcpPanelActive, selectedDirectory, () => captureApiAuthority().revision], ([active]) => {
    if (!active) return
    const directory = currentDirectory()
    void reloadCurrentPanel({ directory })
    if (!directory) return
    const refresh = () => void refreshMcpStatus({ directory, background: true })
    const interval = createVisibilityInterval(refresh, MCP_STATUS_REFRESH_INTERVAL_MS, { onVisible: refresh })
    interval.start()
    onCleanup(() => {
      interval.dispose()
      retireMcpStatus()
      operations.mcpActionRequest = undefined
      setLoading(false)
    })
  }))

  return {
    ...scope,
    mcpTypeOptions,
    mcpTransportOptions,
    mcpCredentialOptions,
    mcpStatusCurrent,
    mcpEntries,
    mcpDiscovery: status.mcpDiscovery,
    expandedMcpToolServers: status.expandedMcpToolServers,
    toggleMcpToolsExpanded: status.toggleMcpToolsExpanded,
    canBrowseMcpActions,
    mcpConnectionNavigation,
    mcpReadFailure,
    externalMcpItems,
    actionableExternalMcpItems,
    handleImportDiscoveredMcp,
    handleDeleteAllMcp,
    handleDeleteSingleMcp,
    handleEditMcp,
    handleMcpConnection,
    handleMcpAuthorization,
    mcpProjectPicker,
    mcpAddFormID,
    ...draft,
    handleAddMcp,
  }
}

export type McpModel = ReturnType<typeof createMcpController>
