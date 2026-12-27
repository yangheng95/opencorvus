import { createEffect, on, onCleanup } from "solid-js"
import { formatNumber, t } from "../../../utils/i18n"
import { dismissProviderAuth } from "../../../store/app"
import { committedConfigFromError } from "../../../services/config"
import { apiJson, ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { onAuthChange } from "../../../services/api-state"
import { settleProviderSaveFollowups, type ProviderSaveFollowup, type ProviderSaveIssue } from "../../../services/provider-save"
import { publishProviderMutation } from "../../../services/provider-mutation"
import {
  applyProviderForm, isProviderFormDirty, mergeDiscoveredProviderModelLimits, mergeDiscoveredProviderModels,
  modelTestTarget, ProviderModelLimitError, ProviderFormApiError, ProviderFormConflictError, providerFormID, providerFormValues,
  validateProviderFormApi, type ProviderFormValues,
} from "../../../services/provider-form"
import { matchesSearchTerms } from "../../../services/text-search"
import { activeDirectory } from "../../../services/workspace"
import { authenticateSelectedProvider, discoverProviderModels, disconnectProviderAuth, GOOGLE_AI_PLAN, providerAuthMethods, providerApiKeyConfigured, testProviderConnection, type AuthDialogCallbacks } from "../../../services/llm"
import { nativeConfirm, nativeOpen, nativePrompt, nativeSelect } from "../../../utils/native"
import { nativeMessage, showAppDialog } from "../../../services/app-dialog"
import { getHostTransport } from "../../../services/host-transport-runtime"
import { formatErrorDetails } from "../../../utils/error-details"
import { feedback, describeProviderIssue, type AuthMutationResult, configProviders, providerDefaultProtocol } from "./model"
import { removeProjectApiKeyOverride, removeDisabledProvider } from "./config-edits"
import { createProviderFields, modelLimitMessageKey } from "./fields"
import { createProviderScope } from "./provider-scope"

type EphemeralProviderFormDraft = {
  editing: string | null
  showAdd: boolean
  formId: string
  formDirectory: string | null
  initialValues: ProviderFormValues | null
  values: ProviderFormValues
  apiKey: string
}

// Keep unsaved provider add/edit drafts in memory only across Settings tab switches; never persist API keys to disk.
const ephemeralProviderFormDrafts = new Map<string, EphemeralProviderFormDraft>()

onAuthChange(() => {
  ephemeralProviderFormDrafts.clear()
})

function cloneProviderFormValues(values: ProviderFormValues): ProviderFormValues {
  return {
    ...values,
    modelProtocols: new Map(values.modelProtocols),
    modelLimits: new Map(values.modelLimits),
    transport: { ...values.transport },
  }
}

/** Only the latest intent can replace the same, still-owned draft. */
export function createProviderDraftGuard(
  current: () => { scope: object; occurrence: number } | undefined,
  dirty: () => boolean,
  confirm: (signal: AbortSignal) => Promise<boolean>,
) {
  let pending: AbortController | undefined
  function retire() {
    pending?.abort()
    pending = undefined
  }
  async function request(replace: () => void) {
    retire()
    const draft = current()
    if (draft == null) return
    if (dirty()) {
      const owner = new AbortController()
      pending = owner
      try {
        if (!await confirm(owner.signal) || pending !== owner) return
        const latest = current()
        if (latest?.scope !== draft.scope || latest.occurrence !== draft.occurrence) return
      } finally {
        if (pending === owner) pending = undefined
      }
    }
    replace()
  }
  return { request, retire }
}

function formatAuthMethodSelectLabel(item: { label: string; hint?: string }): string {
  const rawLabel = item.label.trim()
  const hint = item.hint?.trim()
  const apiHint = t("llm.auth_type_api")
  const oauthHint = t("llm.auth_type_oauth")
  if (/^(?:manually enter api key|api key)$/i.test(rawLabel) && hint === apiHint) {
    return apiHint
  }
  if (hint === oauthHint) {
    if (/\(headless\b|headless\s*\//i.test(rawLabel)) {
      return rawLabel
    }
    const signInBrand = rawLabel.match(/^(?:sign in with|login with)\s+(.+?)(?:\s*\((?:external\s+)?browser\))?$/i)
    if (signInBrand) {
      return `${signInBrand[1]!.trim()} · ${oauthHint}`
    }
    const browserSuffix = rawLabel.match(/^(.+?)\s*\((?:external\s+)?browser\)$/i)
    if (browserSuffix) {
      return `${browserSuffix[1]!.trim()} · ${oauthHint}`
    }
  }
  return hint ? `${rawLabel} · ${hint}` : rawLabel
}

export function createProviderConnections() {
  const {
    refs, saving, setSaving, editing, setEditing, showAdd, setShowAdd, testing, setTesting, testResults,
    setTestResults, authing, setAuthing, disconnecting, setDisconnecting, savingKey, setSavingKey,
    deletingProviders, setDeletingProviders, providerEdits, apiKeyInputs, setApiKeyInputs, formError,
    setFormError, refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
    providerRefreshError, modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID,
    setExpandedCatalogProviderID, discoveringModels, setDiscoveringModels, discoveredModelCount,
    setDiscoveredModelCount, loadingProviderInfo, providerInfoRetry, providerInfoBusy, providerInfoIssues,
    providerInfoFeedbackVisible, providerScope, providerLoadOptions, updateActiveProviderConfig, providerTests,
    retireProviderTest, handleRefreshCatalog, refreshProviderDetails, retryProviderInfo, handleRefreshModels,
    isDisposed,
  } = createProviderScope()

  async function handleTest(providerId: string, modelID?: string) {
    if (modelID && editing() !== providerId) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const target = modelID ? modelTestTarget(currentFormValues(), modelID) : undefined
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    retireProviderTest(providerId)
    const request = new AbortController()
    providerTests.set(providerId, request)
    const ownsResult = () =>
      request === providerTests.get(providerId) && options.isCurrentDirectory(directory)
    setTesting((prev) => new Map(prev).set(providerId, modelID))
    try {
      const result = await testProviderConnection(providerId, target?.modelID, {
        ...options, protocol: target?.protocol, signal: request.signal,
      })
      if (!ownsResult()) return
      setTestResults((prev) => {
        const next = new Map(prev)
        next.set(providerId, { kind: "result", result, targetModelID: modelID })
        return next
      })
    } catch (err) {
      if (!ownsResult()) return
      setTestResults((prev) => {
        const next = new Map(prev)
        next.set(providerId, { kind: "error", error: err, targetModelID: modelID })
        return next
      })
    } finally {
      if (!ownsResult()) return
      providerTests.delete(providerId)
      setTesting((prev) => {
        const next = new Map(prev)
        next.delete(providerId)
        return next
      })
      if (opener?.isConnected) {
        requestAnimationFrame(() => {
          if (
            isDisposed() ||
            !options.isCurrentDirectory(directory) ||
            testing().has(providerId) ||
            !opener.isConnected ||
            opener.matches(':disabled, [aria-disabled="true"]')
          ) {
            return
          }
          if (!document.activeElement || document.activeElement === document.body) {
            opener.focus({ preventScroll: true })
          }
        })
      }
    }
  }

  const authCallbacks = (owns: () => boolean): AuthDialogCallbacks => ({
    nativePrompt: (message, opts) => nativePrompt(message, opts),
    nativeSelect: (message, opts) =>
      nativeSelect(message, {
        ...opts,
        options: opts.options.map((item) => ({
          value: item.value,
          label: formatAuthMethodSelectLabel(item),
        })),
      }),
    nativeConfirm: (message, opts) => nativeConfirm(message, { ...opts, openingGuard: owns }),
    nativeOpen,
    externalUrlNeedsUserGesture: getHostTransport().capabilities.ui.externalUrlNeedsUserGesture,
    showLlmNotice: (message, tone = "info", _duration, link) => {
      if (!owns()) return
      void nativeMessage(message, { title: t("llm.title"), kind: tone, link, openingGuard: owns }).catch((error) => {
        if (owns()) setFormError(feedback("provider.auth.failed", formatErrorDetails(error)))
      })
    },
    onAuthCancelled: (providerID) => {
      if (owns()) dismissProviderAuth(providerID)
    },
  })

  async function handleAuth(providerId: string) {
    if (!providerAuthMethods(providerId).length || providerMutationBusy(providerId)) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setAuthing((prev) => new Set(prev).add(providerId))
    try {
      const ok = await authenticateSelectedProvider(providerId, authCallbacks(owns), options)
      if (ok) publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: "all" })
      if (ok && owns()) {
        try {
          await refreshProviderDetails(options)
          if (!owns()) return
          await nativeMessage(t("llm.status.connected"), {
            title: t("llm.title"),
            kind: "success",
            openingGuard: owns,
          })
        } catch (error) {
          if (owns()) setFormError(feedback("provider.auth.completed_with_issues", formatErrorDetails(error)))
        }
      }
    } catch (e) {
      if (!owns()) return
      const body = e instanceof ApiError ? e.body : undefined
      setFormError(
        body && typeof body === "object" && "name" in body && body.name === "ProviderAuthOAuthExchangeActiveError"
          ? feedback("provider.auth.in_progress", formatErrorDetails(e))
          : feedback("provider.auth.failed", formatErrorDetails(e)),
      )
    } finally {
      if (!owns()) return
      setAuthing((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
      if (opener?.isConnected) {
        requestAnimationFrame(() => {
          if (
            isDisposed() ||
            !owns() ||
            authing().has(providerId) ||
            !opener.isConnected ||
            opener.matches(':disabled, [aria-disabled="true"]')
          ) {
            return
          }
          if (!document.activeElement || document.activeElement === document.body) {
            opener.focus({ preventScroll: true })
          }
        })
      }
    }
  }

  function providerMutationBusy(id: string) {
    return authing().has(id) || savingKey().has(id) || disconnecting().has(id) || deletingProviders().has(id) ||
      (saving() && formProviderId() === id)
  }

  async function handleDisconnect(providerId: string) {
    if (providerMutationBusy(providerId)) return
    const submittedEdit = providerEdits.capture(providerId)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setDisconnecting((prev) => new Set(prev).add(providerId))
    try {
      await disconnectProviderAuth(providerId, options)
      publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: [providerId] })
      if (!owns()) return
      if (submittedEdit()) clearApiKeyInput(providerId)
      try {
        await refreshProviderDetails(options)
        if (!owns()) return
        await nativeMessage(t("llm.auth_disconnected"), {
          title: t("llm.title"),
          kind: "success",
          openingGuard: owns,
        })
      } catch (error) {
        if (owns()) setFormError(feedback("provider.form.error.reload_failed", formatErrorDetails(error)))
      }
    } catch (e) {
      if (!owns()) return
      setFormError(feedback("llm.auth_disconnect_failed", formatErrorDetails(e)))
    } finally {
      if (!owns()) return
      setDisconnecting((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
      requestAnimationFrame(() => {
        if (isDisposed() || !owns() || disconnecting().has(providerId)) return
        if (document.activeElement && document.activeElement !== document.body) return
        const row =
          document.querySelector<HTMLElement>(`[data-testid="provider-custom-row-${CSS.escape(providerId)}"]`) ??
          document.querySelector<HTMLElement>(`[data-testid="provider-catalog-row-${CSS.escape(providerId)}"]`)
        const target =
          row?.querySelector<HTMLElement>('input[type="password"]:not(:disabled)') ??
          row?.querySelector<HTMLElement>(`[data-testid="provider-auth-${CSS.escape(providerId)}"]:not(:disabled)`) ??
          row?.querySelector<HTMLElement>("button:not(:disabled)")
        if (target?.isConnected) target.focus({ preventScroll: true })
      })
    }
  }

  // Form state for add/edit
  const {
    formDirectory, setFormDirectory, formInitialValues, currentFormValues, resetFields, loadFields, restoreFields, setFormModels,
    setModelLimits, fields,
  } = createProviderFields(invalidateDiscovery)
  const { formId, formName, formApi, formProtocol, formApiKey, formApiValidation, formDirty, transportError, modelLimitError } = fields
  const providerDraftScopeKey = () => `${activeDirectory().trim()}\0${captureApiAuthority().revision}`
  let providerFormTrigger: HTMLButtonElement | undefined
  let formOccurrence = 0
  let discoveryRevision = 0
  let discoveryRequest: AbortController | undefined

  const blankForm = providerFormValues({})
  const draftGuard = createProviderDraftGuard(
    () => saving() || isDisposed() ? undefined : { scope: providerScope(), occurrence: formOccurrence },
    () => showAdd() && (editing() ? formDirty() : Boolean(formId().trim()) || isProviderFormDirty({
      id: "", initial: blankForm, values: currentFormValues(), apiKey: formApiKey(),
    })),
    async (signal) => {
      const active = document.activeElement
      const result = await showAppDialog({
        signal,
        cancel: true,
        okTone: "danger",
        title: t("mission_board.unsaved.title"),
        message: t("mission_board.unsaved.message"),
        cancelLabel: t("mission_board.unsaved.keep"),
        okLabel: t("mission_board.unsaved.discard"),
        returnFocusTarget: () => active instanceof HTMLElement && active.isConnected && !active.matches(":disabled")
          ? active : refs.providerFormApiInput ?? null,
      }).catch((cause) => {
        if (!signal.aborted) setFormError(feedback("common.error", formatErrorDetails(cause)))
        return { confirmed: false }
      })
      return result.confirmed
    },
  )

  // Restore any in-memory unsaved provider draft when returning to Providers Settings.
  const restoredProviderDraft = ephemeralProviderFormDrafts.get(providerDraftScopeKey())
  if (restoredProviderDraft && restoredProviderDraft.showAdd) {
    setFormDirectory(restoredProviderDraft.formDirectory)
    restoreFields(
      restoredProviderDraft.formId,
      restoredProviderDraft.initialValues ? cloneProviderFormValues(restoredProviderDraft.initialValues) : null,
      cloneProviderFormValues(restoredProviderDraft.values),
      restoredProviderDraft.apiKey,
    )
    setEditing(restoredProviderDraft.editing)
    setShowAdd(true)
  }

  createEffect(() => {
    const key = providerDraftScopeKey()
    if (!showAdd()) {
      ephemeralProviderFormDrafts.delete(key)
      return
    }
    const current = currentFormValues()
    const initial = formInitialValues()
    ephemeralProviderFormDrafts.set(key, {
      editing: editing(),
      showAdd: true,
      formId: formId(),
      formDirectory: formDirectory(),
      initialValues: initial ? cloneProviderFormValues(initial) : null,
      values: cloneProviderFormValues(current),
      apiKey: formApiKey(),
    })
  })

  function invalidateDiscovery() {
    draftGuard.retire()
    const id = editing()
    if (id && (testing().get(id) || testResults().get(id)?.targetModelID)) retireProviderTest(id)
    discoveryRequest?.abort()
    discoveryRevision += 1
    setDiscoveringModels(false)
    setDiscoveredModelCount(null)
  }

  onCleanup(() => {
    draftGuard.retire()
    formOccurrence += 1
    providerFormTrigger = undefined
    discoveryRequest?.abort()
    discoveryRevision += 1
  })
  createEffect(
    on(
      providerScope,
      () => closeProviderForm(),
      { defer: true },
    ),
  )

  function providerMatchesSearch(parts: Array<unknown>): boolean {
    return matchesSearchTerms(providerSearch(), parts)
  }

  function resetForm() {
    formOccurrence += 1
    providerFormTrigger = undefined
    invalidateDiscovery()
    setSaving(false)
    resetFields()
    setFormError(null)
    setDiscoveredModelCount(null)
  }

  function openProviderForm(trigger: HTMLButtonElement) {
    const occurrence = formOccurrence
    const scope = providerScope()
    const priorFocus = document.activeElement
    providerFormTrigger = trigger
    setShowAdd(true)
    queueMicrotask(() => {
      if (formOccurrence !== occurrence || providerScope() !== scope || !refs.providerFormApiInput?.isConnected) return
      refs.providerForm?.scrollIntoView({ block: "nearest" })
      if (document.activeElement === priorFocus || document.activeElement === document.body) {
        refs.providerFormApiInput.focus({ preventScroll: true })
      }
    })
  }

  function startAdd(trigger: HTMLButtonElement) {
    void draftGuard.request(() => {
      resetForm()
      setFormDirectory(activeDirectory().trim())
      setEditing(null)
      openProviderForm(trigger)
    })
  }

  function startEdit(id: string, trigger: HTMLButtonElement) {
    void draftGuard.request(() => {
      const provider = configProviders()[id]
      if (!provider) return
      const values = providerFormValues(provider, providerDefaultProtocol(id, provider))
      resetForm()
      setFormDirectory(activeDirectory().trim())
      loadFields(id, values)
      setEditing(id)
      openProviderForm(trigger)
    })
  }

  function formProviderId(): string {
    return providerFormID({ existing: editing(), id: formId(), name: formName(), api: formApi() })
  }

  function enteredApiKey() {
    return formProviderId() === GOOGLE_AI_PLAN ? "" : formApiKey().trim()
  }

  async function handleDiscoverModels() {
    if (saving()) return
    if (discoveringModels()) return
    setFormError(null)
    setDiscoveredModelCount(null)
    const directory = formDirectory()
    if (directory === null) {
      setFormError(feedback("provider.form.error.scope_missing"))
      return
    }
    const api = formApi().trim()
    const validation = validateProviderFormApi(api)
    if (validation.ok === false) {
      setFormError(
        feedback(
          validation.code === "PROVIDER_API_REQUIRED"
            ? "provider.form.error.api_required"
            : "provider.form.api_invalid",
        ),
      )
      return
    }
    const occurrence = formOccurrence
    discoveryRequest?.abort()
    const controller = discoveryRequest = new AbortController()
    const revision = ++discoveryRevision
    const options = providerLoadOptions(directory)
    const ownsResponse = () =>
      occurrence === formOccurrence && revision === discoveryRevision && options.isCurrentDirectory(directory)
    setDiscoveringModels(true)
    try {
      const result = await discoverProviderModels(
        {
          api: validation.value,
          apiKey: enteredApiKey() || undefined,
          providerID: formProviderId() || undefined,
          protocol: formProtocol(),
        },
        { ...options, signal: controller.signal },
      )
      if (!ownsResponse()) return
      if (!result.ok) {
        setFormError(feedback("provider.form.discover.failed", result.error))
        return
      }
      draftGuard.retire()
      setFormModels((existing) => mergeDiscoveredProviderModels(existing, result.models))
      setModelLimits((existing) => mergeDiscoveredProviderModelLimits(existing, result.modelMetadata))
      setDiscoveredModelCount(result.count)
    } catch (e) {
      if (ownsResponse()) setFormError(feedback("provider.form.discover.failed", formatErrorDetails(e)))
    } finally {
      if (discoveryRequest === controller) discoveryRequest = undefined
      if (ownsResponse()) setDiscoveringModels(false)
    }
  }

  async function handleSave() {
    if (saving() || transportError() || modelLimitError() || (editing() && !formDirty())) return
    setFormError(null)
    setDiscoveredModelCount(null)
    const directory = formDirectory()
    const initial = formInitialValues()
    if (directory === null) {
      setFormError(feedback("provider.form.error.scope_missing"))
      return
    }
    const id = formProviderId()
    if (providerMutationBusy(id)) return
    if (!id) {
      setFormError(feedback("provider.form.error.id_required"))
      return
    }
    const apiValidation = formApiValidation()
    if (apiValidation.ok === false) {
      setFormError(
        feedback(
          apiValidation.code === "PROVIDER_API_REQUIRED"
            ? "provider.form.error.api_required"
            : "provider.form.api_invalid",
        ),
      )
      return
    }
    const values = currentFormValues()
    const apiKey = enteredApiKey()
    const occurrence = formOccurrence
    const options = providerLoadOptions(directory)
    const ownsForm = () => occurrence === formOccurrence && options.isCurrentDirectory(directory)
    const hadFormFocus = refs.providerForm?.contains(document.activeElement)
    invalidateDiscovery()
    setSaving(true)
    const issues: ProviderSaveIssue[] = []
    try {
      try {
        await updateActiveProviderConfig(
          id,
          directory,
          (cfg) => {
            removeDisabledProvider(cfg, id)
            cfg.provider = cfg.provider || {}
            cfg.provider[id] = applyProviderForm({ id, current: cfg.provider[id], initial, values })
          },
          options,
        )
      } catch (error) {
        if (!committedConfigFromError(error)) throw error
        issues.push({ stage: "config.reconcile", message: formatErrorDetails(error) })
      }
      const followups: ProviderSaveFollowup[] = []
      if (apiKey) {
        let credentialCommitted = false
        followups.push(
          {
            phase: "auth.save",
            run: async () => {
              const result = (await apiJson(`auth/${id}`, {
                authority: options.authority,
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ type: "api", key: apiKey }),
              })) as AuthMutationResult
              credentialCommitted = true
              publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: [id] })
              return result.issues
            },
          },
          {
            phase: "config.credential-cleanup",
            run: async () => {
              if (credentialCommitted) {
                await updateActiveProviderConfig(id, directory, (cfg) => removeProjectApiKeyOverride(cfg, id), options)
              }
            },
          },
        )
      }
      followups.push({ phase: "provider.reload", run: () => refreshProviderDetails(options) })
      issues.push(...(await settleProviderSaveFollowups(followups, () => isApiAuthorityCurrent(options.authority))))

      if (!ownsForm()) return
      closeProviderForm(hadFormFocus || refs.providerForm?.contains(document.activeElement))
      if (issues.length > 0) {
        setFormError(feedback("provider.form.saved_with_issues", issues.map(describeProviderIssue).join("\n")))
      }
    } catch (e) {
      console.error("[providers] save failed", formatErrorDetails(e))
      if (!ownsForm()) return
      if (e instanceof ProviderModelLimitError) {
        const details = Object.entries(e.limit ?? {})
          .map(([field, value]) => [t(`provider.form.model_limits_${field}`), formatNumber(value)].join(" · "))
          .join("\n")
        setFormError(feedback(modelLimitMessageKey(e), details, { id: e.modelID }))
        return
      }
      if (e instanceof ProviderFormConflictError && e.code === "PROVIDER_ALREADY_EXISTS") {
        setFormError(feedback("mcp.duplicate_name_error", e.message, { name: id }))
        requestAnimationFrame(() => {
          if (isDisposed() || !ownsForm() || !refs.providerForm?.isConnected) return
          const details = refs.providerForm.querySelector<HTMLDetailsElement>("details.provider-advanced-fields")
          if (details && !details.open) details.open = true
          const trigger = refs.providerForm.querySelector<HTMLElement>(
            '.provider-advanced-summary[aria-expanded="false"]',
          )
          if (trigger?.isConnected) trigger.click()
          requestAnimationFrame(() => {
            if (isDisposed() || !ownsForm() || !refs.providerForm?.isConnected) return
            const idInput = refs.providerForm.querySelector<HTMLInputElement>('[data-ui="provider-form-id"]:not(:disabled)')
            if (idInput?.isConnected) {
              idInput.scrollIntoView({ block: "nearest" })
              idInput.focus({ preventScroll: true })
            }
          })
        })
        return
      }
      setFormError(
        e instanceof ProviderFormApiError
          ? feedback(
              e.code === "PROVIDER_API_REQUIRED" ? "provider.form.error.api_required" : "provider.form.api_invalid",
            )
          : feedback("provider.form.error.save_failed", formatErrorDetails(e)),
      )
    } finally {
      if (ownsForm()) setSaving(false)
    }
  }

  function apiKeyPlaceholder(id?: string): string {
    if (!id) return t("provider.api_key.placeholder_empty")
    const configured = savingKey().has(id) ? undefined : providerApiKeyConfigured(id)
    if (configured === undefined) return t("provider.api_key.placeholder_unknown")
    return t(configured ? "provider.api_key.placeholder_configured" : "provider.api_key.placeholder_empty")
  }

  function apiKeyInput(id: string): string {
    return apiKeyInputs().get(id) ?? ""
  }

  function setApiKeyInput(id: string, value: string): void {
    providerEdits.edit(id)
    setApiKeyInputs((prev) => {
      const next = new Map(prev)
      next.set(id, value)
      return next
    })
  }

  function clearApiKeyInput(id: string): void {
    setApiKeyInputs((prev) => {
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }

  function closeProviderForm(restoreFocus = false) {
    const trigger = providerFormTrigger
    const scope = providerScope()
    ephemeralProviderFormDrafts.delete(providerDraftScopeKey())
    setShowAdd(false)
    resetForm()
    setEditing(null)
    if (!restoreFocus) return
    const occurrence = formOccurrence
    queueMicrotask(() => {
      if (isDisposed() || formOccurrence !== occurrence || providerScope() !== scope || document.activeElement !== document.body) return
      const target = trigger?.isConnected && !trigger.disabled ? trigger : refs.providerSearchInput
      if (target?.isConnected) target.focus()
    })
  }

  return {
    connectionState: {
      refs, saving, editing, showAdd, testing, testResults, authing, disconnecting, savingKey, deletingProviders,
      formError, refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
      providerRefreshError, modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID,
      setExpandedCatalogProviderID, discoveringModels, discoveredModelCount, loadingProviderInfo, providerInfoRetry,
      providerInfoBusy, providerInfoIssues, providerInfoFeedbackVisible, providerScope, handleRefreshCatalog,
      retryProviderInfo, handleRefreshModels, handleTest, handleAuth, handleDisconnect, startAdd, startEdit,
      formProviderId, handleDiscoverModels, handleSave, apiKeyPlaceholder, apiKeyInput, setApiKeyInput,
      closeProviderForm: (restoreFocus = false) => void draftGuard.request(() => closeProviderForm(restoreFocus)),
    },
    setSavingKey, setDeletingProviders, providerEdits, setFormError, providerLoadOptions, updateActiveProviderConfig,
    refreshProviderDetails, providerMutationBusy, fields, providerMatchesSearch, clearApiKeyInput,
  }
}
