import { createEffect, createMemo, createUniqueId, on, onCleanup } from "solid-js"
import { createMcpStatus } from "./mcp-status"
import { buildMcpSubmission, createMcpAddDraft, hydrateMcpDraft, mcpNameAvailable } from "./mcp-add-draft"
import { patchConfig, committedConfigFromError } from "../../../services/config"
import { localeTag, t } from "../../../utils/i18n"
import { captureApiAuthority, onAuthChange } from "../../../services/api"
import { nativeOpen } from "../../../utils/native"
import { formatErrorDetails } from "../../../services/diagnostics"
import { createVisibilityInterval } from "../../../utils/visibility-interval"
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
  readMcpConfiguration,
  bumpMcpCatalogRevision,
  connectMcp,
  disconnectMcp,
  deleteAllMcp,
  isMcpConfigurationProjectionError,
  isMcpConnectionConfigurationChanged,
  isValidRemoteMcpUrl,
  startMcpAuthorization,
  McpArgumentQuoteError,
} from "../../../services/mcp"
import { isUncertainMutationReceipt } from "../../../services/mutation-receipt"
import { showAppDialog } from "../../../services/app-dialog"
import { isMcpConnectionStatus, mcpConnectionStatusLabel } from "../../../utils/settings-status-labels"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { createSettingsProjectFolderPicker } from "../SettingsProjectFolderButton"
import { type ResourceScope } from "./scope"
import { type McpReadScope, MCP_STATUS_REFRESH_INTERVAL_MS, type FormSelectOption } from "./model"
import { mcpConnectionAction, mcpReplySummary, parseMcpDeleteReferenceConflict } from "./presentation"

const pendingSubmittedAddDrafts = new Map<string, { form: unknown; name: string; shownName: string }>()
onAuthChange(() => pendingSubmittedAddDrafts.clear())

export function createMcpController(scope: ResourceScope) {
  const {
    refs,
    marketNumber,
    setNotice,
    loading,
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
  let mcpActionRequest: McpReadScope | undefined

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
    if (!receiptFailure) {
      onReceipt?.()
      notifyResourceChange()
    }
    if (!current()) return
    const status = await refreshMcpStatus(owner)
    if (current()) return { status, receiptFailure }
  }

  function reportMcpDeleteError(error: unknown) {
    const conflict = parseMcpDeleteReferenceConflict(error)
    if (conflict) {
      setPanelNotice("mcp.delete_referenced_conflict", {
        tone: "error",
        vars: () => ({
          product: t(conflict.experience === "chat" ? "settings.section.code" : "settings.section.work"),
          name: displayMcpName(conflict.serverName),
        }),
        details: formatErrorDetails(error),
      })
      return
    }
    setPanelError(error)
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
      if (status) {
        const activeDraft = currentDraft()
        const editingName = activeDraft?.form.editingOriginalName
        if (activeDraft && editingName !== undefined && !Object.hasOwn(status, editingName)) {
          discard(activeDraft)
        }
      }
      const active = document.activeElement
      const shouldFocusHeading = !active || active === document.body || active === trigger || !active.isConnected
      if (status && Object.keys(status).length === 0 && shouldFocusHeading && refs.mcpStatusHeading?.isConnected) {
        refs.mcpStatusHeading.focus({ preventScroll: true })
      }
      if (!receiptFailure || status) notifyResourceChange()
    } catch (e) {
      if (current()) reportMcpDeleteError(e)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  async function handleDeleteSingleMcp(name: string, displayName: string, trigger: HTMLButtonElement) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    const ownsConfirmation = () => current() && !loading() && trigger.isConnected
    const message = [
      t("mcp.delete_one_confirm", { name: displayName }),
      "",
      t("mcp.delete_all_project"),
      directory,
    ].join("\n")
    try {
      const decision = await showAppDialog({
        title: t("mcp.delete_one_title", { name: displayName }),
        message,
        kind: "warning",
        cancel: true,
        okTone: "danger",
        okLabel: t("common.delete"),
        openingGuard: ownsConfirmation,
        returnFocusTarget: () => {
          if (!ownsMcpScope(owner)) return null
          return trigger.isConnected ? trigger : (refs.mcpStatusHeading ?? null)
        },
      })
      if (!decision.confirmed || !ownsConfirmation()) return
      setLoading(true)
      setNotice(undefined)
      const observation = await readMcpStatusAfterMutation(owner, current, () =>
        deleteAllMcp({ ...owner, names: [name] }),
      )
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        if (status) {
          const remaining = Object.hasOwn(status, name) ? [name] : []
          setPanelNotice(remaining.length ? "mcp.delete_targets_still_listed" : "mcp.delete_targets_absent", {
            tone: "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              directory,
              count: marketNumber(1),
              remaining: JSON.stringify(name),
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
      if (status && !Object.hasOwn(status, name)) {
        const activeDraft = currentDraft()
        if (activeDraft?.form.editingOriginalName === name) {
          discard(activeDraft)
        }
      }
      const active = document.activeElement
      const shouldFocusHeading = !active || active === document.body || active === trigger || !active.isConnected
      if (status && !Object.hasOwn(status, name) && shouldFocusHeading && refs.mcpStatusHeading?.isConnected) {
        refs.mcpStatusHeading.focus({ preventScroll: true })
      }
      if (!receiptFailure || status) notifyResourceChange()
    } catch (e) {
      if (current()) reportMcpDeleteError(e)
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
      mcpActionRequest = undefined
      setLoading(false)
    })
  }))

  // ── Add MCP inline form ──

  const mcpProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => refs.mcpProjectScopeTrigger,
    active: mcpPanelActive,
  })

  const mcpAddFormID = createUniqueId()

  const draft = createMcpAddDraft(scope)
  const { currentDraft, discard, setMcpDraftError, mcpDraftValid } = draft

  async function handleEditMcp(name: string) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    const previous = currentDraft()
    if (previous?.form.editingOriginalName === name) {
      draft.openMcpEdit(previous.form)
      return
    }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    try {
      if (previous) {
        const result = await showAppDialog({
          title: t("mission_board.unsaved.title"), message: t("mission_board.unsaved.message"),
          okLabel: t("mission_board.unsaved.discard"), okTone: "danger", cancel: true,
          kind: "warning", openingGuard: current,
        })
        if (!result.confirmed || !current() || currentDraft() !== previous) return
      }
      setLoading(true)
      setNotice(undefined)
      const { mcp } = await readMcpConfiguration(owner)
      if (!current() || currentDraft() !== previous) return
      const entry = mcp && Object.hasOwn(mcp, name) ? mcp[name] : undefined
      if (!entry || !("type" in entry)) {
        setPanelNotice("mcp.connection_configuration_changed")
        await refreshMcpStatus(owner)
        return
      }
      draft.openMcpEdit(hydrateMcpDraft(name, entry))
    } catch (error) {
      if (current()) setPanelError(error)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  async function handleAddMcp() {
    const token = currentDraft()
    if (loading() || mcpActionRequest || !token?.open || !mcpDraftValid()) return
    const submitted = token.form
    const name = submitted.name.trim()
    const editing = submitted.editingOriginalName !== undefined
    const duplicate = () => {
      setMcpDraftError({ field: "duplicate-name", name })
      if (refs.mcpAddNameInput?.isConnected) refs.mcpAddNameInput.focus()
    }
    if (!mcpNameAvailable(submitted, Object.keys(mcp()))) return duplicate()
    if (submitted.type === "remote" && !isValidRemoteMcpUrl(submitted.url)) {
      setMcpDraftError({ field: "remote-url" })
      if (refs.mcpRemoteUrlInput?.isConnected) refs.mcpRemoteUrlInput.focus()
      return
    }
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    const noticeOwner = { origin: "mcp-add" as const, directory }
    const formElement = document.getElementById(mcpAddFormID)
    const hadFormFocus = Boolean(formElement?.contains(document.activeElement))
    let savedFocusName: string | undefined
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const inventory = await readMcpConfiguration(owner)
      if (!current() || token.form !== currentDraft()?.form) return
      const previousStatus = editing ? mcp()[submitted.editingOriginalName]?.status : undefined
      if (editing && !previousStatus) {
        setPanelNotice("mcp.connection_configuration_changed", noticeOwner)
        await refreshMcpStatus(owner)
        return
      }
      const mutation = buildMcpSubmission(submitted, inventory)
      if (mutation.kind === "duplicate-name") return duplicate()
      if (mutation.kind === "changed") {
        setPanelNotice("mcp.connection_configuration_changed", noticeOwner)
        return
      }
      if (mutation.kind === "invalid-properties" || mutation.kind === "replacement-required") {
        setPanelNotice("dialog.input_required", noticeOwner)
        return
      }
      const shownName = displayMcpName(name)
      if (!editing) pendingSubmittedAddDrafts.set(token.key, { form: token.form, name, shownName })
      const observation = await readMcpStatusAfterMutation(
        owner,
        current,
        async () => {
          if (mutation.kind === "configure") return addMcpServer(mutation.request, owner)
          if (mutation.patch) {
            await patchConfig(mutation.patch, { ...owner, ownsResponse: current })
            bumpMcpCatalogRevision()
            // The patch is already durable. Reconnection failure must not resubmit it on retry.
            if (current() && submitted.original?.enabled !== false && previousStatus !== "disabled") {
              try {
                await connectMcp(name, owner)
              } catch (error) {
                if (current()) setPanelError(error, "settings.connection_saved_unavailable")
              }
            }
          }
        },
        () => {
          pendingSubmittedAddDrafts.delete(token.key)
          if (discard(token)) {
            savedFocusName = name
          } else if (current() && currentDraft() && !editing) {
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
          // An existing name alone cannot confirm that the submitted edits were persisted.
          if (observed && !editing) {
            pendingSubmittedAddDrafts.delete(token.key)
            if (discard(token)) savedFocusName = name
          }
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
      pendingSubmittedAddDrafts.delete(token.key)
      if (!current()) return
      if (editing && committedConfigFromError(e)) {
        if (discard(token)) savedFocusName = name
        bumpMcpCatalogRevision()
        notifyResourceChange()
        setPanelError(e, "settings.connection_apply_failed")
        await refreshMcpStatus(owner)
      } else if (e instanceof McpArgumentQuoteError) {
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
        if (savedFocusName && hadFormFocus) {
          const targetName = savedFocusName
          requestAnimationFrame(() => {
            if (!ownsMcpScope(owner) || loading() || currentDraft()?.open) return
            if (document.activeElement && document.activeElement !== document.body) return
            const editButton = refs.mcpList?.querySelector<HTMLButtonElement>(
              `[data-ui="mcp-connection-entry"][data-mcp-name="${CSS.escape(targetName)}"] [data-ui="mcp-connection-edit"]`,
            )
            const target = editButton?.isConnected
              ? editButton
              : refs.mcpAddTrigger?.isConnected
                ? refs.mcpAddTrigger
                : refs.mcpStatusHeading
            if (target?.isConnected) target.focus({ preventScroll: true })
          })
        }
      }
    }
  }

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
