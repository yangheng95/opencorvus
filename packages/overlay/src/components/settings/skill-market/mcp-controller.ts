import { createEffect, createSignal, createMemo, createUniqueId, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { type McpProjectStatusResponse } from "@opencorvus-ai/sdk"
import { localeTag, t } from "../../../utils/i18n"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { onAuthChange } from "../../../services/api-state"
import { appStore } from "../../../store/app"
import { nativeOpen } from "../../../utils/native"
import { formatErrorDetails } from "../../../services/diagnostics"
import { createVisibilityInterval } from "../../../utils/visibility-interval"
import { loadProjectMcpStatus } from "../../../services/extensions"
import {
  currentExternalMcpDiscoveryReport,
  currentExternalMcpError,
  importDiscoveredExternalMcp,
  scanExternalMcp,
  type ExternalMcpDiscoveryItem,
} from "../../../services/external-mcp-discovery"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import {
  addMcpServer,
  buildMcpAddRequest,
  connectMcp,
  disconnectMcp,
  deleteAllMcp,
  isMcpConfigurationProjectionError,
  isMcpConnectionConfigurationChanged,
  isValidRemoteMcpUrl,
  loadMcpDiscoveredTools,
  startMcpAuthorization,
  McpArgumentQuoteError,
  type McpDiscoveredTool,
  type RemoteMcpCredentialType,
  type RemoteMcpTransport,
} from "../../../services/mcp"
import { isUncertainMutationReceipt } from "../../../services/mutation-receipt"
import { showAppDialog } from "../../../services/app-dialog"
import { isMcpConnectionStatus, mcpConnectionStatusLabel } from "../../../utils/settings-status-labels"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { createSettingsProjectFolderPicker } from "../SettingsProjectFolderButton"
import { type ResourceScope } from "./scope"
import { type McpReadScope, type McpStatusRead, MCP_STATUS_REFRESH_INTERVAL_MS, type FormSelectOption } from "./model"
import { mcpConnectionAction, mcpReplySummary } from "./presentation"

type EphemeralMcpAddDraft = {
  open: boolean
  form: {
    name: string
    type: "remote" | "local"
    transport: RemoteMcpTransport
    url: string
    credentialType: RemoteMcpCredentialType
    credentialName: string
    credentialSecret: string
    command: string
    args: string
  }
}

// Keep unsaved MCP add drafts in memory only across Settings tab switches; never persist credentials to disk.
const ephemeralMcpAddDrafts = new Map<string, EphemeralMcpAddDraft>()

onAuthChange(() => {
  ephemeralMcpAddDrafts.clear()
})

export function createMcpController(scope: ResourceScope) {
  const {
    props,
    mode,
    refs,
    marketNumber,
    setNotice,
    loading,
    setLoading,
    setPanelNotice,
    setPanelError,
    selectedDirectory,
    currentDirectory,
    sourceMatchesDirectory,
    mcpPanelActive,
    notifyResourceChange,
    showAddMcp,
    setShowAddMcp,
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
  const [mcpStatusRead, setMcpStatusRead] = createSignal<McpStatusRead>()
  const [mcpDiscoveredTools, setMcpDiscoveredTools] = createSignal<Record<string, McpDiscoveredTool[]>>({})
  const [expandedMcpToolServers, setExpandedMcpToolServers] = createSignal<ReadonlySet<string>>(new Set())
  let mcpReadRequest: McpReadScope | undefined
  let mcpActionRequest: McpReadScope | undefined
  let disposed = false
  onCleanup(() => {
    disposed = true
    mcpReadRequest = undefined
    mcpActionRequest = undefined
  })

  const mcp = createMemo((): McpProjectStatusResponse => (mcpPanelActive() ? { ...appStore.mcp.project?.servers } : {}))

  function ownsMcpScope(owner: McpReadScope): boolean {
    return !disposed && mcpPanelActive() && isApiAuthorityCurrent(owner.authority) && sourceMatchesDirectory(owner.directory)
  }

  const mcpStatusCurrent = () => {
    const owner = mcpStatusRead()
    const scope = appStore.mcp.project?.scope
    return (
      owner?.status === "ready" &&
      ownsMcpScope(owner) &&
      scope?.kind === "project" &&
      scope.directory === owner.directory &&
      isApiAuthorityCurrent(scope.authority)
    )
  }
  const mcpEntries = createMemo(() => (mcpStatusCurrent() ? Object.entries(mcp()) : []))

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
  const mcpReadFailure = createMemo(() => {
    const read = mcpStatusRead()
    return read?.status === "failed" && ownsMcpScope(read) ? read : undefined
  })

  async function refreshMcpStatus(
    options: { directory?: string; authority?: ApiAuthority; background?: boolean } = {},
  ): Promise<McpProjectStatusResponse | undefined> {
    const directory = options.directory ?? currentDirectory()
    const owner = { directory, authority: options.authority ?? captureApiAuthority() }
    if (!directory || !ownsMcpScope(owner)) return
    if (options.background && mcpReadRequest && ownsMcpScope(mcpReadRequest)) return
    mcpReadRequest = owner
    const current = () => mcpReadRequest === owner && ownsMcpScope(owner)
    try {
      const [status, discovered] = await Promise.all([
        loadProjectMcpStatus({
          ...owner,
          isCurrentDirectory: (candidate) => candidate === directory && current(),
        }),
        loadMcpDiscoveredTools(owner).catch(() => undefined),
      ])
      if (!current()) return
      if (mcpReadFailure() && refs.mcpReadFeedback?.contains(document.activeElement) && refs.mcpStatusHeading?.isConnected) {
        refs.mcpStatusHeading.focus({ preventScroll: true })
      }
      if (Object.values(status).some((entry) => entry.status === "connected")) {
        if (discovered !== undefined) setMcpDiscoveredTools(discovered)
      } else {
        setMcpDiscoveredTools({})
      }
      setMcpStatusRead({ ...owner, status: "ready" })
      return status
    } catch (error) {
      if (current()) setMcpStatusRead({ ...owner, status: "failed", error })
    } finally {
      if (mcpReadRequest === owner) mcpReadRequest = undefined
    }
  }

  async function readMcpStatusAfterMutation(
    owner: McpReadScope,
    current: () => boolean,
    write: () => Promise<void>,
    onReceipt?: () => void,
  ) {
    let receiptFailure: { cause: unknown } | undefined
    try {
      await write()
    } catch (error) {
      if (!current()) return
      if (!isUncertainMutationReceipt(error)) throw error
      receiptFailure = { cause: error }
    }
    if (!current()) return
    if (!receiptFailure) onReceipt?.()
    const status = await refreshMcpStatus(owner)
    if (current()) return { status, receiptFailure }
  }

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
    if (imported.length) notifyResourceChange()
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
      await refreshMcpStatus({ directory, authority: owner.authority })
    } catch (e) {
      if (ownsMcpScope(owner)) setPanelError(e)
    } finally {
      if (ownsMcpScope(owner)) setLoading(false)
    }
  }

  async function handleDeleteAllMcp(trigger: HTMLButtonElement) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const names = mcpEntries().map(([name]) => name)
    if (names.length === 0) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    const ownsConfirmation = () => current() && !loading() && trigger.isConnected
    const count = marketNumber(names.length)
    const message = [
      t("mcp.delete_all_confirm"),
      "",
      t("mcp.delete_all_project"),
      directory,
      "",
      t("mcp.delete_all_targets", { count }),
      ...names.map((name) => JSON.stringify(name)),
    ].join("\n")
    try {
      const decision = await showAppDialog({
        title: t("mcp.delete_all_title"),
        message,
        kind: "warning",
        cancel: true,
        okTone: "danger",
        okLabel: t("mcp.delete_all_title"),
        openingGuard: ownsConfirmation,
        returnFocusTarget: () => {
          if (!ownsMcpScope(owner) || !trigger.isConnected) return null
          return loading() || mcpEntries().length === 0 ? (refs.mcpStatusHeading ?? null) : trigger
        },
      })
      if (!decision.confirmed || !ownsConfirmation()) return
      setLoading(true)
      setNotice(undefined)
      const observation = await readMcpStatusAfterMutation(owner, current, () => deleteAllMcp({ ...owner, names }))
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        if (status) {
          const remaining = names.filter((name) => Object.hasOwn(status, name))
          setPanelNotice(remaining.length ? "mcp.delete_targets_still_listed" : "mcp.delete_targets_absent", {
            tone: "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              directory,
              count: marketNumber(names.length),
              remaining: new Intl.ListFormat(localeTag()).format(remaining.map((name) => JSON.stringify(name))),
            }),
            details: formatErrorDetails(receiptFailure.cause),
          })
        } else {
          const reason = mcpReadFailure()?.error ?? new Error("Current project MCP status was unavailable.")
          setPanelNotice("mcp.delete_targets_unconfirmed", {
            tone: "warning",
            vars: () => ({ reply: mcpReplySummary(receiptFailure.cause), directory }),
            details: formatErrorDetails(
              new AggregateError(
                [receiptFailure.cause, reason],
                "The project MCP deletion reply and state could not be read",
              ),
            ),
          })
        }
      }
      if (status && Object.keys(status).length === 0 && document.activeElement === trigger && refs.mcpStatusHeading?.isConnected) {
        refs.mcpStatusHeading.focus({ preventScroll: true })
      }
      if (!receiptFailure || status) notifyResourceChange()
    } catch (e) {
      if (current()) setPanelError(e)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  async function reportMcpConnectionError(error: unknown, name: string, owner: McpReadScope, current: () => boolean) {
    if (!current()) return
    const configurationChanged = isMcpConnectionConfigurationChanged(error, name)
    if (configurationChanged) {
      const status = await refreshMcpStatus(owner)
      if (!current()) return
      if (status) notifyResourceChange()
    }
    setPanelError(error, configurationChanged ? "mcp.connection_configuration_changed" : undefined)
  }

  async function handleMcpConnection(name: string, disconnect: boolean) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const observation = await readMcpStatusAfterMutation(owner, current, async () => {
        await (disconnect ? disconnectMcp(name, owner) : connectMcp(name, owner))
      })
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        const observed = status && Object.hasOwn(status, name) ? status[name] : undefined
        if (observed && isMcpConnectionStatus(observed.status)) {
          setPanelNotice("mcp.connection_state_observed", {
            tone: observed.status === (disconnect ? "disabled" : "connected") ? "success" : "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              name,
              directory,
              status: mcpConnectionStatusLabel(observed.status, observed),
            }),
            details: formatErrorDetails(receiptFailure.cause),
          })
        } else {
          const reason = mcpReadFailure()?.error ?? new Error(`Current project MCP status did not identify ${name}.`)
          setPanelNotice("mcp.connection_state_unconfirmed", {
            tone: "warning",
            vars: () => ({ reply: mcpReplySummary(receiptFailure.cause), name, directory }),
            details: formatErrorDetails(
              new AggregateError([receiptFailure.cause, reason], "MCP connection state could not be read"),
            ),
          })
        }
      }
      if (status) notifyResourceChange()
    } catch (error) {
      await reportMcpConnectionError(error, name, owner, current)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  async function handleMcpAuthorization(name: string, displayName: string, trigger: HTMLButtonElement) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const authorization = await startMcpAuthorization(name, owner)
      if (!current()) return
      if (authorization.kind === "connected") {
        if (await refreshMcpStatus(owner)) notifyResourceChange()
        return
      }
      setLoading(false)
      const canOpen = () => current() && mcpStatusCurrent() && mcp()[name]?.status === "needs_auth"
      await showAppDialog({
        title: t("mcp.authorize_server", { name: displayName }),
        message: t("mcp.authorization_body", { directory }),
        okLabel: t("llm.auth_open_page"),
        cancel: true,
        openingGuard: canOpen,
        returnFocusTarget: () => (current() && trigger.isConnected ? trigger : null),
        onConfirm: async () => {
          if (!canOpen()) throw new Error(t("mcp.authorization_scope_changed"))
          if (!(await nativeOpen(authorization.url))) throw new Error(t("llm.auth_open_failed"))
        },
        confirmErrorSummary: () => t(canOpen() ? "llm.auth_open_failed" : "mcp.authorization_scope_changed"),
      })
    } catch (error) {
      await reportMcpConnectionError(error, name, owner, current)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  createEffect(() => {
    if (mode !== "mcp" || props.active === false) return
    const directory = currentDirectory()
    captureApiAuthority().revision
    if (!directory) {
      void reloadCurrentPanel({ directory })
      return
    }

    const refresh = () => void refreshMcpStatus({ directory, background: true })
    void reloadCurrentPanel({ directory })
    const interval = createVisibilityInterval(refresh, MCP_STATUS_REFRESH_INTERVAL_MS, {
      onVisible: refresh,
    })
    interval.start()

    onCleanup(() => {
      interval.dispose()
      mcpReadRequest = undefined
      mcpActionRequest = undefined
      setLoading(false)
    })
  })

  // ── Add MCP inline form ──

  const mcpProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => refs.mcpProjectScopeTrigger,
    active: mcpPanelActive,
  })

  const mcpAddFormID = createUniqueId()

  const initialMcpForm = {
    name: "",
    type: "remote" as "remote" | "local",
    transport: "streamable-http" as RemoteMcpTransport,
    url: "",
    credentialType: "none" as RemoteMcpCredentialType,
    credentialName: "",
    credentialSecret: "",
    command: "",
    args: "",
  }
  const [mcpForm, setMcpForm] = createStore({ ...initialMcpForm })
  const [mcpDraftError, setMcpDraftError] = createSignal<
    | { field: "duplicate-name"; name: string }
    | { field: "remote-url" }
    | { field: "args"; quote: McpArgumentQuoteError["quote"] }
  >()

  const mcpDraftScopeKey = () => {
    const dir = selectedDirectory().trim()
    return dir ? `${dir}\0${captureApiAuthority().revision}` : undefined
  }
  const hasMcpFormDraft = () =>
    Boolean(
      mcpForm.name.trim() ||
        mcpForm.url.trim() ||
        mcpForm.command.trim() ||
        mcpForm.args.trim() ||
        mcpForm.credentialName.trim() ||
        mcpForm.credentialSecret.trim(),
    )
  const syncEphemeralMcpDraft = () => {
    const key = mcpDraftScopeKey()
    if (!key) return
    if (showAddMcp() || hasMcpFormDraft()) {
      ephemeralMcpAddDrafts.set(key, { open: showAddMcp(), form: { ...mcpForm } })
    } else {
      ephemeralMcpAddDrafts.delete(key)
    }
  }
  const clearEphemeralMcpDraft = (key = mcpDraftScopeKey()) => {
    if (key) ephemeralMcpAddDrafts.delete(key)
  }

  // Restore any in-memory unsaved MCP draft for this scope when returning to the MCP tab.
  const initialDraftKey = mcpDraftScopeKey()
  const restoredMcpDraft = initialDraftKey ? ephemeralMcpAddDrafts.get(initialDraftKey) : undefined
  if (restoredMcpDraft) {
    setMcpForm({ ...restoredMcpDraft.form })
    if (restoredMcpDraft.open) setShowAddMcp(true)
  }
  createEffect(() => {
    showAddMcp()
    mcpForm.name
    mcpForm.type
    mcpForm.transport
    mcpForm.url
    mcpForm.credentialType
    mcpForm.credentialName
    mcpForm.credentialSecret
    mcpForm.command
    mcpForm.args
    syncEphemeralMcpDraft()
  })

  const mcpDuplicateNameError = () => {
    const error = mcpDraftError()
    return error?.field === "duplicate-name" ? error : undefined
  }
  const mcpArgsError = () => {
    const error = mcpDraftError()
    return error?.field === "args" ? error : undefined
  }
  const mcpDraftValid = () => {
    if (!mcpForm.name.trim()) return false
    if (mcpForm.type === "local") return Boolean(mcpForm.command.trim())
    if (!mcpForm.url.trim()) return false
    if (mcpForm.credentialType === "none") return true
    return (
      Boolean(mcpForm.credentialSecret.trim()) &&
      (mcpForm.credentialType === "bearer" || Boolean(mcpForm.credentialName.trim()))
    )
  }

  function dismissMcpAddForm() {
    if (refs.mcpAddTrigger?.isConnected) refs.mcpAddTrigger.focus()
    setMcpDraftError(undefined)
    setShowAddMcp(false)
    clearEphemeralMcpDraft()
  }

  function toggleMcpAddForm() {
    if (loading()) return
    if (showAddMcp()) {
      dismissMcpAddForm()
      return
    }

    const directory = selectedDirectory()
    const authority = captureApiAuthority()
    const previousFocus = document.activeElement
    setShowAddMcp(true)
    queueMicrotask(() => {
      if (disposed || !mcpPanelActive() || !showAddMcp() || selectedDirectory() !== directory || !isApiAuthorityCurrent(authority))
        return
      if (document.activeElement === previousFocus && refs.mcpAddNameInput?.isConnected) refs.mcpAddNameInput.focus()
    })
  }

  function closeAndClearMcpForm() {
    setShowAddMcp(false)
    setMcpForm(initialMcpForm)
    setMcpDraftError(undefined)
    clearEphemeralMcpDraft()
  }

  createEffect(
    on(
      () => (mcpPanelActive() ? ([selectedDirectory(), captureApiAuthority().revision] as const) : undefined),
      (current, previous) => {
        if (!current || !previous) return
        if (current[0] === previous[0] && current[1] === previous[1]) return
        closeAndClearMcpForm()
      },
      { defer: true },
    ),
  )

  async function handleAddMcp() {
    if (loading() || mcpActionRequest || !mcpDraftValid()) return
    const trimmedName = mcpForm.name.trim()
    if (mcpEntries().some(([existing]) => existing === trimmedName)) {
      setMcpDraftError({ field: "duplicate-name", name: trimmedName })
      if (refs.mcpAddNameInput?.isConnected) refs.mcpAddNameInput.focus()
      return
    }
    if (mcpForm.type === "remote" && !isValidRemoteMcpUrl(mcpForm.url)) {
      setMcpDraftError({ field: "remote-url" })
      if (refs.mcpRemoteUrlInput?.isConnected) refs.mcpRemoteUrlInput.focus()
      return
    }
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    const submitted = { ...mcpForm }
    const noticeOwner = { origin: "mcp-add" as const, directory }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const request = buildMcpAddRequest(
        submitted.type === "remote"
          ? {
              name: submitted.name,
              type: "remote",
              transport: submitted.transport,
              url: submitted.url,
              credentialType: submitted.credentialType,
              credentialName: submitted.credentialName,
              credentialSecret: submitted.credentialSecret,
            }
          : {
              name: submitted.name,
              type: "local",
              command: submitted.command,
              args: submitted.args,
            },
      )
      const { name } = request
      const shownName = displayMcpName(name)
      const observation = await readMcpStatusAfterMutation(
        owner,
        current,
        () => addMcpServer(request, owner),
        () => {
          const draftMatches = Object.entries(submitted).every(
            ([key, value]) => mcpForm[key as keyof typeof submitted] === value,
          )
          if (draftMatches) {
            closeAndClearMcpForm()
          } else {
            setPanelNotice("mcp.earlier_add_saved", {
              ...noticeOwner,
              tone: "success",
              vars: () => ({ name: shownName }),
            })
          }
        },
      )
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        if (status) {
          const observed = Object.hasOwn(status, name) ? status[name] : undefined
          setPanelNotice(observed ? "mcp.connection_state_observed" : "mcp.add_state_absent", {
            ...noticeOwner,
            tone: "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              name: shownName,
              directory,
              status: observed ? mcpConnectionStatusLabel(observed.status, observed) : "",
            }),
            details: formatErrorDetails(receiptFailure.cause),
          })
        } else {
          const reason = mcpReadFailure()?.error ?? new Error("Current project MCP status was unavailable.")
          setPanelNotice("mcp.add_state_unconfirmed", {
            ...noticeOwner,
            tone: "warning",
            vars: () => ({ reply: mcpReplySummary(receiptFailure.cause), name: shownName, directory }),
            details: formatErrorDetails(
              new AggregateError(
                [receiptFailure.cause, reason],
                "The project MCP add reply and state could not be read",
              ),
            ),
          })
        }
      }
      if (!receiptFailure || status) notifyResourceChange()
    } catch (e) {
      if (!current()) return
      if (e instanceof McpArgumentQuoteError) {
        setMcpDraftError({ field: "args", quote: e.quote })
        if (refs.mcpArgumentsInput?.isConnected) refs.mcpArgumentsInput.focus()
      } else {
        const key = isMcpConfigurationProjectionError(e) ? "mcp.configuration_projection_changed" : undefined
        setPanelError(e, key, noticeOwner)
      }
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  function toggleMcpToolsExpanded(name: string) {
    setExpandedMcpToolServers((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  return {
    ...scope,
    mcpTypeOptions,
    mcpTransportOptions,
    mcpCredentialOptions,
    mcpStatusCurrent,
    mcpEntries,
    mcpDiscoveredTools,
    expandedMcpToolServers,
    toggleMcpToolsExpanded,
    canBrowseMcpActions,
    mcpConnectionNavigation,
    mcpReadFailure,
    externalMcpItems,
    actionableExternalMcpItems,
    handleImportDiscoveredMcp,
    handleDeleteAllMcp,
    handleMcpConnection,
    handleMcpAuthorization,
    mcpProjectPicker,
    mcpAddFormID,
    mcpForm,
    setMcpForm,
    mcpDraftError,
    setMcpDraftError,
    mcpDuplicateNameError,
    mcpArgsError,
    mcpDraftValid,
    dismissMcpAddForm,
    toggleMcpAddForm,
    handleAddMcp,
  }
}

export type McpModel = ReturnType<typeof createMcpController>
