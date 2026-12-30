import { createEffect, createSignal, on, onCleanup } from "solid-js"
import { appStore } from "../../../store/app"
import { formatNumber, t } from "../../../utils/i18n"
import { committedConfigFromError } from "../../../services/config"
import { apiJson, isApiAuthorityCurrent } from "../../../services/api"
import { onAuthChange } from "../../../services/api-state"
import {
  settleProviderSaveFollowups, type ProviderSaveFollowup, type ProviderSaveIssue,
} from "../../../services/provider-save"
import { publishProviderMutation } from "../../../services/provider-mutation"
import {
  applyProviderForm, isProviderFormDirty, mergeDiscoveredProviderModelLimits, mergeDiscoveredProviderModels,
  ProviderModelLimitError, ProviderFormApiError, ProviderFormConflictError, providerFormID,
  providerFormValues, validateProviderFormApi, type ProviderFormValues,
} from "../../../services/provider-form"
import { matchesSearchTerms } from "../../../services/text-search"
import { activeDirectory } from "../../../services/workspace"
import { discoverProviderModels, GOOGLE_AI_PLAN, providerApiKeyConfigured } from "../../../services/llm"
import { showAppDialog } from "../../../services/app-dialog"
import { setUnsavedExitGuardState } from "../../../services/unsaved-exit-guard"
import { formatErrorDetails } from "../../../utils/error-details"
import {
  feedback,
  describeProviderIssue,
  type AuthMutationResult,
  type ProviderFeedback,
  configProviders,
  providerDefaultProtocol,
  providerPolicyExclusion,
} from "./model"
import { allowProviderInConfig, removeProjectApiKeyOverride, removeDisabledProvider } from "./config-edits"
import { createProviderFields, modelLimitMessageKey } from "./fields"
import { createProviderScope } from "./provider-scope"
import { createProviderConnectionActions } from "./provider-connection-actions"

type EphemeralProviderFormDraft = {
  editing: string | null
  settled: () => boolean
  settle: () => void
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

export function createProviderConnections() {
  const scope = createProviderScope()
  const {
    refs, saving, setSaving, editing, setEditing, showAdd, setShowAdd, testing, testResults, authing,
    disconnecting, savingKey, setSavingKey, deletingProviders, setDeletingProviders, providerEdits,
    apiKeyInputs, setApiKeyInputs, formError, setFormError, refreshingProviders, refreshingModels,
    lastProvidersRefreshedAt, lastModelsRefreshedAt, providerRefreshError, modelRefreshError, providerSearch,
    setProviderSearch, expandedCatalogProviderID, setExpandedCatalogProviderID, discoveringModels,
    setDiscoveringModels, discoveredModelCount, setDiscoveredModelCount, discoveryError, setDiscoveryError,
    loadingProviderInfo,
    providerInfoRetry, providerInfoBusy, providerInfoIssues, providerInfoFeedbackVisible, providerScope,
    providerLoadOptions, updateActiveProviderConfig, retireProviderTest, handleRefreshCatalog,
    refreshProviderDetails, retryProviderInfo, handleRefreshModels, isDisposed,
  } = scope

  // Form state for add/edit
  const {
    formDirectory, setFormDirectory, formInitialValues, currentFormValues, resetFields, loadFields, restoreFields, setFormModels,
    setModelLimits, fields,
  } = createProviderFields(invalidateDiscovery)
  const { formId, formName, formApi, formProtocol, formApiKey, formApiValidation, formDirty, transportError, modelLimitError } = fields
  type FormScope = ReturnType<typeof providerScope>
  let binding: { scope: FormScope; key: string; token?: EphemeralProviderFormDraft } | undefined
  const actions = createProviderConnectionActions(scope, currentFormValues, formProviderId, clearApiKeyInput)
  const { handleTest, handleAuth, handleDisconnect, providerMutationBusy } = actions
  let providerFormTrigger: HTMLButtonElement | undefined
  let formOccurrence = 0
  let discoveryRevision = 0
  let discoveryRequest: AbortController | undefined

  const blankForm = providerFormValues({})
  const hasUnsavedProviderDraft = () =>
    showAdd() && (editing() ? formDirty() : Boolean(formId().trim()) || isProviderFormDirty({
      id: "", initial: blankForm, values: currentFormValues(), apiKey: formApiKey(),
    }))
  const draftGuard = createProviderDraftGuard(
    () => saving() || isDisposed() ? undefined : { scope: providerScope(), occurrence: formOccurrence },
    hasUnsavedProviderDraft,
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

  function formSnapshot() {
    if (!showAdd()) return
    const initial = formInitialValues()
    return {
      editing: editing(),
      formId: formId(),
      formDirectory: formDirectory(),
      initialValues: initial ? cloneProviderFormValues(initial) : null,
      values: cloneProviderFormValues(currentFormValues()),
      apiKey: formApiKey(),
    }
  }

  // Scope retirement detaches the editor. Only explicit discard or a matching
  // write receipt can consume its memory-only record.
  createEffect(on(providerScope, (scope) => {
    binding = undefined
    setShowAdd(false)
    resetForm()
    setEditing(null)
    const key = JSON.stringify([scope[0], scope[1]])
    const restored = ephemeralProviderFormDrafts.get(key)
    binding = { scope, key, token: restored }
    if (restored) {
      setFormDirectory(restored.formDirectory)
      restoreFields(restored.formId, restored.initialValues && cloneProviderFormValues(restored.initialValues),
        cloneProviderFormValues(restored.values), restored.apiKey)
      setEditing(restored.editing)
      setShowAdd(true)
      createEffect(on(restored.settled, (saved) => {
        if (saved && binding?.scope === scope && binding.token === restored) closeProviderForm()
      }))
    }
    // Register after restoration so remounting the same draft preserves its token.
    createEffect(on(formSnapshot, (snapshot) => {
      if (!snapshot || binding?.scope !== scope || providerScope() !== scope) return
      const [settled, settle] = createSignal(false)
      const token = { ...snapshot, settled, settle: () => settle(true) }
      binding.token = token
      ephemeralProviderFormDrafts.set(key, token)
    }, { defer: true }))
  }))

  function invalidateDiscovery() {
    draftGuard.retire()
    const id = editing()
    if (id && (testing().get(id) || testResults().get(id)?.targetModelID)) retireProviderTest(id)
    discoveryRequest?.abort()
    discoveryRevision += 1
    setDiscoveringModels(false)
    setDiscoveredModelCount(null)
    setDiscoveryError(null)
  }

  createEffect(() => {
    setUnsavedExitGuardState("settings:providers-form", !isDisposed() && hasUnsavedProviderDraft())
  })

  onCleanup(() => {
    setUnsavedExitGuardState("settings:providers-form", false)
    draftGuard.retire()
    formOccurrence += 1
    providerFormTrigger = undefined
    discoveryRequest?.abort()
    discoveryRevision += 1
  })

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
    setDiscoveryError(null)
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

  function reportDiscoveryFailure(messages: ProviderFeedback[]) {
    setDiscoveryError(messages)
    queueMicrotask(() => {
      refs.providerDiscoveryFeedback?.scrollIntoView({ block: "nearest" })
    })
  }

  async function handleDiscoverModels() {
    if (saving()) return
    if (discoveringModels()) return
    setDiscoveredModelCount(null)
    setDiscoveryError(null)
    const directory = formDirectory()
    if (directory === null) {
      reportDiscoveryFailure(feedback("provider.form.error.scope_missing"))
      return
    }
    const api = formApi().trim()
    const validation = validateProviderFormApi(api)
    if (validation.ok === false) {
      reportDiscoveryFailure(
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
        reportDiscoveryFailure(feedback("provider.form.discover.failed", result.error))
        return
      }
      draftGuard.retire()
      setFormModels((existing) => mergeDiscoveredProviderModels(existing, result.models))
      setModelLimits((existing) => mergeDiscoveredProviderModelLimits(existing, result.modelMetadata))
      setDiscoveredModelCount(result.count)
    } catch (e) {
      if (ownsResponse()) reportDiscoveryFailure(feedback("provider.form.discover.failed", formatErrorDetails(e)))
    } finally {
      if (discoveryRequest === controller) discoveryRequest = undefined
      if (ownsResponse()) setDiscoveringModels(false)
    }
  }

  async function handleSave() {
    if (saving() || transportError() || modelLimitError() || (editing() && !formDirty())) return
    setFormError(null)
    setDiscoveredModelCount(null)
    setDiscoveryError(null)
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
    const submitted = binding?.token
    if (!submitted || binding?.scope !== providerScope()) return
    const key = binding.key
    const options = providerLoadOptions(directory)
    const ownsForm = () => occurrence === formOccurrence && options.isCurrentDirectory(directory)
    const hadFormFocus = refs.providerForm?.contains(document.activeElement)
    let saveFailed = false
    let handledSpecificFocus = false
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
      let credentialCommitted = !apiKey
      if (apiKey) {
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

      if (credentialCommitted && ephemeralProviderFormDrafts.get(key) === submitted &&
          isApiAuthorityCurrent(options.authority)) {
        ephemeralProviderFormDrafts.delete(key)
        if (!ownsForm()) submitted.settle()
      }
      if (!ownsForm() || binding?.token !== submitted) return
      if (credentialCommitted) closeProviderForm(hadFormFocus || refs.providerForm?.contains(document.activeElement))
      if (issues.length > 0) {
        setFormError(feedback("provider.form.saved_with_issues", issues.map(describeProviderIssue).join("\n")))
      }
    } catch (e) {
      saveFailed = true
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
        handledSpecificFocus = true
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
      if (ownsForm()) {
        setSaving(false)
        if (saveFailed && !handledSpecificFocus && hadFormFocus) {
          requestAnimationFrame(() => {
            if (isDisposed() || !ownsForm() || !refs.providerForm?.isConnected) return
            const active = document.activeElement
            const lostFocus =
              !active ||
              active === document.body ||
              active === document.documentElement ||
              !active.isConnected
            if (!lostFocus) return
            const submit = refs.providerForm.querySelector<HTMLButtonElement>(
              '[data-ui="provider-form-submit"]:not(:disabled)',
            )
            if (submit?.isConnected) {
              submit.scrollIntoView({ block: "nearest" })
              submit.focus({ preventScroll: true })
            }
          })
        }
      }
    }
  }

  const [allowingProviders, setAllowingProviders] = createSignal<Set<string>>(new Set())

  async function handleAllowProvider(providerId: string) {
    const exclusion = providerPolicyExclusion(providerId)
    if (!exclusion || allowingProviders().has(providerId) || providerMutationBusy(providerId)) return
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setAllowingProviders((prev) => new Set(prev).add(providerId))
    try {
      const effectiveAllowed = Array.isArray(appStore.config?.enabled_providers)
        ? appStore.config.enabled_providers.filter((id): id is string => typeof id === "string")
        : exclusion.kind === "allowlist"
          ? exclusion.allowedProviders
          : undefined
      const effectiveDisabled = Array.isArray(appStore.config?.disabled_providers)
        ? appStore.config.disabled_providers.filter((id): id is string => typeof id === "string")
        : undefined
      const issues: ProviderSaveIssue[] = []
      try {
        await updateActiveProviderConfig(
          providerId,
          directory,
          (cfg) => {
            allowProviderInConfig(cfg, providerId, effectiveAllowed, effectiveDisabled, Boolean(directory))
          },
          options,
        )
      } catch (error) {
        if (!committedConfigFromError(error)) throw error
        issues.push({ stage: "config.reconcile", message: formatErrorDetails(error) })
      }
      retireProviderTest(providerId)
      const followupIssues = await settleProviderSaveFollowups(
        [{ phase: "provider.reload", run: () => refreshProviderDetails(options) }],
        () => isApiAuthorityCurrent(options.authority),
      )
      if (!owns()) return
      const diagnostics = [...issues, ...followupIssues].map(describeProviderIssue)
      if (diagnostics.length > 0) {
        setFormError(feedback("provider.form.error.save_failed", diagnostics.join("\n")))
      }
    } catch (error) {
      if (owns()) setFormError(feedback("provider.form.error.save_failed", formatErrorDetails(error)))
    } finally {
      if (owns()) {
        setAllowingProviders((prev) => {
          const next = new Set(prev)
          next.delete(providerId)
          return next
        })
      }
    }
  }

  function apiKeyPlaceholder(id?: string): string {
    if (!id) return t("provider.api_key.placeholder_empty")
    const configured = savingKey().has(id) ? undefined : providerApiKeyConfigured(id)
    if (configured === undefined) {
      return t(
        providerPolicyExclusion(id)
          ? "provider.api_key.placeholder_policy_excluded"
          : "provider.api_key.placeholder_unknown",
      )
    }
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
    if (binding?.token && ephemeralProviderFormDrafts.get(binding.key) === binding.token) {
      ephemeralProviderFormDrafts.delete(binding.key)
    }
    if (binding) binding.token = undefined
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

  function retireDeletedProviderEditor(id: string) {
    for (const [key, draft] of ephemeralProviderFormDrafts) {
      if (draft.editing === id) ephemeralProviderFormDrafts.delete(key)
    }
    if (showAdd() && editing() === id) {
      draftGuard.retire()
      closeProviderForm(false)
    }
  }

  return {
    connectionState: {
      refs, saving, editing, showAdd, testing, testResults, authing, disconnecting, savingKey, deletingProviders,
      allowingProviders,
      formError, refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
      providerRefreshError, modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID,
      setExpandedCatalogProviderID, discoveringModels, discoveredModelCount, discoveryError, loadingProviderInfo, providerInfoRetry,
      providerInfoBusy, providerInfoIssues, providerInfoFeedbackVisible, providerScope, handleRefreshCatalog,
      retryProviderInfo, handleRefreshModels, handleTest, handleAuth, handleDisconnect, handleAllowProvider, startAdd, startEdit,
      formProviderId, handleDiscoverModels, handleSave, apiKeyPlaceholder, apiKeyInput, setApiKeyInput,
      closeProviderForm: (restoreFocus = false) => void draftGuard.request(() => closeProviderForm(restoreFocus)),
    },
    setSavingKey, setDeletingProviders, providerEdits, setFormError, providerLoadOptions, updateActiveProviderConfig,
    refreshProviderDetails, providerMutationBusy, fields, providerMatchesSearch, clearApiKeyInput,
    retireDeletedProviderEditor,
  }
}
