// Provider/model selector for the internal projected-worker runtime.

import { Popover } from "./ui/Popover"
import { ListboxItem, ListboxRoot } from "./ui/Listbox"
import { Tooltip } from "./ui/Tooltip"
import { createEffect, createMemo, createResource, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import { appStore } from "../store/app"
import { boardStore, activeTaskID } from "../store/board"
import { Icon } from "./ui/Icon"
import type { Disclosure } from "../solid/disclosure"
import {
  getProviderAccountUsage,
  sessionConfigRefreshToken,
  type ProviderAccountUsageResponse,
  type ProviderMonetaryBalanceUsage,
  type ProviderRateLimitsUsage,
} from "../services/config"
import { loadProviderInfo } from "../services/config-load"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { activeDirectory } from "../services/workspace"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { createVisibilityInterval } from "../utils/visibility-interval"
import { connectedModelOptions, providerAccountUsageCapability, providerLabel } from "../services/llm"
import { localeTag, t, tc } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { matchesSearchTerms } from "../services/text-search"
import { loadedConnectedModelIDs, orderProviderModelGroups, resolveComposerModelState, selectComposerModel } from "../services/composer-model"

interface ModelParts {
  provider: string
  name: string
}

interface ProviderGroup {
  providerID: string
  providerName: string
  /** True when the server reports the provider as connected/auth'd. */
  available: boolean
  /** Canonical labels paired with fully-qualified model IDs ("<provider>/<model>"). */
  models: ModelOption[]
}

interface ModelOption {
  id: string
  label: string
  displayModelID?: string
}

interface ProviderAccountUsageBaseResourceKey {
  authorityRevision: number
  capability: "monetary_balance" | "rate_limits"
  directory: string
  model: string
  providerID: string
  providerAuthRefresh: number
  refresh: number
  taskID: string
}

interface ProviderAccountUsageResourceKey extends ProviderAccountUsageBaseResourceKey {
  tick: number
}

const PROVIDER_ACCOUNT_USAGE_REFRESH_MILLISECONDS = 60_000
const PROVIDER_CATALOG_OPEN_SOFT_DEBOUNCE_MILLISECONDS = 10_000

function splitModelID(modelID: string): ModelParts {
  const trimmed = modelID.trim()
  if (!trimmed) return { provider: "", name: "" }
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) {
    return { provider: "", name: trimmed }
  }
  return {
    provider: trimmed.slice(0, slash),
    name: trimmed.slice(slash + 1),
  }
}

function errorMessage(error: unknown): string {
  return formatErrorSummary(error)
}

function runModelSelectorAction(label: string, action: () => void | Promise<void>): void {
  const authority = captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  const directory = activeDirectory().trim()
  const owns = () =>
    isApiAuthorityCurrent(authority) &&
    boardStore.selectEpoch === selectionEpoch &&
    activeDirectory().trim() === directory
  try {
    void Promise.resolve(action()).catch((error) => {
      if (!owns()) return
      reportError({
        id: `model-selector:${label}`,
        title: t("model_selector.group"),
        message: errorMessage(error),
        details: formatErrorDetails(error),
      })
    })
  } catch (error) {
    if (!owns()) return
    reportError({
      id: `model-selector:${label}`,
      title: t("model_selector.group"),
      message: errorMessage(error),
      details: formatErrorDetails(error),
    })
  }
}

// OpenCorvus (OpenCorvus internal) only surfaces models from providers that
// are already authenticated — there is no point letting the user pick a
// model whose provider can't actually serve it.
function mirrorProviderGroups(): ProviderGroup[] {
  const groups = new Map<string, ProviderGroup>()
  for (const option of connectedModelOptions()) {
    const group = groups.get(option.providerID) ?? {
      providerID: option.providerID,
      providerName: option.providerLabel,
      available: true,
      models: [],
    }
    group.models.push({ id: option.value, label: option.modelLabel })
    groups.set(option.providerID, group)
  }
  for (const group of groups.values()) {
    const labelCounts = new Map<string, number>()
    for (const model of group.models) labelCounts.set(model.label, (labelCounts.get(model.label) ?? 0) + 1)
    for (const model of group.models) {
      if ((labelCounts.get(model.label) ?? 0) > 1) model.displayModelID = splitModelID(model.id).name
    }
  }
  return [...groups.values()].sort((left, right) => left.providerName.localeCompare(right.providerName))
}

function formatUsageAmount(value: number): string {
  return new Intl.NumberFormat(localeTag(), {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(value)
}

function usageErrorMessage(error: unknown): string {
  return error ? formatErrorSummary(error) : ""
}

function parseResourceKey(value: string, label: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`)
  }
  return parsed as Record<string, unknown>
}

function readResourceKeyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} must be a non-empty string`)
  }
  return value
}

function readResourceKeyNumber(value: unknown, label: string): number {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`)
  }
  return value as number
}

function encodeProviderAccountUsageBaseKey(input: ProviderAccountUsageBaseResourceKey): string {
  return JSON.stringify(input)
}

function parseProviderAccountUsageBaseKey(key: string): ProviderAccountUsageBaseResourceKey {
  const value = parseResourceKey(key, "Provider account usage base key")
  const capability = readResourceKeyString(value.capability, "Provider account usage base key capability")
  if (capability !== "monetary_balance" && capability !== "rate_limits") {
    throw new Error("Provider account usage base key capability is invalid")
  }
  if (typeof value.directory !== "string") {
    throw new Error("Provider account usage base key directory must be a string")
  }
  return {
    authorityRevision: readResourceKeyNumber(value.authorityRevision, "Provider account usage base key authorityRevision"),
    capability,
    directory: value.directory,
    model: readResourceKeyString(value.model, "Provider account usage base key model"),
    providerID: readResourceKeyString(value.providerID, "Provider account usage base key providerID"),
    providerAuthRefresh: readResourceKeyNumber(
      value.providerAuthRefresh,
      "Provider account usage base key providerAuthRefresh",
    ),
    refresh: readResourceKeyNumber(value.refresh, "Provider account usage base key refresh"),
    taskID: typeof value.taskID === "string" ? value.taskID : "",
  }
}

function encodeProviderAccountUsageKey(input: ProviderAccountUsageResourceKey): string {
  return JSON.stringify(input)
}

function parseProviderAccountUsageKey(key: string): ProviderAccountUsageResourceKey {
  const value = parseResourceKey(key, "Provider account usage key")
  const base = parseProviderAccountUsageBaseKey(key)
  return {
    ...base,
    tick: readResourceKeyNumber(value.tick, "Provider account usage key tick"),
  }
}

function formatUsagePercent(value: number): string {
  return new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 1 }).format(value)
}

function ProviderAccountUsageTooltip(props: {
  providerID: string
  response: ProviderAccountUsageResponse | undefined
  loading: boolean
  error: unknown
}) {
  const usage = createMemo(() => (props.response?.ok ? props.response.usage : undefined))
  const monetary = createMemo(() => {
    const value = usage()
    return value?.kind === "monetary_balance" ? (value as ProviderMonetaryBalanceUsage) : undefined
  })
  const rateLimits = createMemo(() => {
    const value = usage()
    return value?.kind === "rate_limits" ? (value as ProviderRateLimitsUsage) : undefined
  })
  const providerError = createMemo(() => {
    const response = props.response
    return response?.ok === false ? response.error.message : ""
  })
  const transportError = createMemo(() => usageErrorMessage(props.error))
  const errorDetail = createMemo(() => providerError() || transportError())
  const balance = createMemo(() => {
    const monetaryValue = monetary()
    if (monetaryValue) {
      return `${monetaryValue.currency} ${formatUsageAmount(monetaryValue.remaining)} / ${formatUsageAmount(monetaryValue.limit)}`
    }
    const rateLimitValue = rateLimits()
    const window = rateLimitValue?.primary ?? rateLimitValue?.secondary
    if (!window) return ""
    return `${formatUsagePercent(window.remainingPercent)}% / 100%`
  })
  return (
    <div
      class="composer-model-usage-card"
      data-ui="composer-model-account-usage"
      data-loading={props.loading ? "true" : "false"}
      data-exceeded={monetary()?.exceeded ? "true" : "false"}
      role="status"
      aria-live="polite"
      aria-label={t("model_selector.account_usage_title", { provider: providerLabel(props.providerID) })}
    >
      <span class="composer-model-usage-label">{t("model_selector.account_usage_balance")}</span>
      <Show when={props.loading}>
        <span class="composer-model-usage-message">{t("model_selector.account_usage_loading")}</span>
      </Show>
      <Show when={!props.loading && balance()} keyed>
        {(value) => <strong class="composer-model-usage-value">{value}</strong>}
      </Show>
      <Show when={!props.loading && !balance() && errorDetail()} keyed>
        {(detail) => (
          <span class="composer-model-usage-message composer-model-usage-error" title={detail}>
            {t("model_selector.account_usage_error")}
          </span>
        )}
      </Show>
      <Show when={!props.loading && !balance() && !errorDetail()}>
        <span class="composer-model-usage-message">{t("model_selector.account_usage_empty")}</span>
      </Show>
    </div>
  )
}

function createProviderAccountUsageState(model: () => string, taskID: () => string) {
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [pollingPaused, setPollingPaused] = createSignal(false)
  let usageController: AbortController | undefined
  let activeAuthority: ApiAuthority | undefined
  const abortUsage = () => {
    usageController?.abort()
    usageController = undefined
  }
  onCleanup(abortUsage)
  const capability = createMemo(() => providerAccountUsageCapability(splitModelID(model()).provider))
  const eligible = createMemo(() => !!capability())
  const baseKey = createMemo(() => {
    if (!appStore.connected) {
      activeAuthority = undefined
      return null
    }
    const parts = splitModelID(model())
    const currentCapability = capability()
    if (!currentCapability || !parts.provider || !parts.name) {
      activeAuthority = undefined
      return null
    }
    const authority = captureApiAuthority()
    activeAuthority = authority
    return encodeProviderAccountUsageBaseKey({
      authorityRevision: authority.revision,
      capability: currentCapability,
      directory: activeDirectory().trim(),
      model: parts.name,
      providerID: parts.provider,
      providerAuthRefresh: appStore.providerAuthRefreshRevision,
      refresh: sessionConfigRefreshToken(),
      taskID: taskID(),
    })
  })
  createEffect(() => {
    baseKey()
    setPollingPaused(false)
  })
  createEffect(() => {
    if (!baseKey()) {
      abortUsage()
      return
    }
    if (pollingPaused()) return
    const interval = createVisibilityInterval(
      () => setRefreshTick((value) => value + 1),
      PROVIDER_ACCOUNT_USAGE_REFRESH_MILLISECONDS,
      { onVisible: () => setRefreshTick((value) => value + 1) },
    )
    interval.start()
    onCleanup(() => interval.dispose())
  })
  const key = createMemo(() => {
    const current = baseKey()
    return current
      ? encodeProviderAccountUsageKey({ ...parseProviderAccountUsageBaseKey(current), tick: refreshTick() })
      : null
  })
  const [accountUsage] = createResource(key, async (currentKey) => {
    abortUsage()
    const parsed = parseProviderAccountUsageKey(currentKey)
    const authority = activeAuthority?.revision === parsed.authorityRevision ? activeAuthority : captureApiAuthority()
    const controller = new AbortController()
    usageController = controller
    try {
      const response = await getProviderAccountUsage({
        providerID: parsed.providerID,
        directory: parsed.directory,
        authority,
        signal: controller.signal,
      })
      // F-15: Pause periodic polling when the provider reports a deterministic
      // usage failure (for example uncertain OAuth refresh or missing quota
      // support) until auth/provider/scope changes reset baseKey().
      if (response && response.ok === false) setPollingPaused(true)
      return response
    } catch (error) {
      if (
        controller.signal.aborted ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return undefined
      }
      setPollingPaused(true)
      throw error
    } finally {
      if (usageController === controller) usageController = undefined
    }
  })
  const loading = createMemo(() => eligible() && (!key() || accountUsage.loading))
  return { eligible, key, accountUsage, loading }
}

export function ComposerModelSelector(props: { disclosure: Disclosure; disabled?: boolean }) {
  const disclosure = props.disclosure
  const [slotRef, setSlotRef] = createSignal<HTMLElement>()
  const [providerLoading, setProviderLoading] = createSignal(false)
  const [catalogRetry, setCatalogRetry] = createSignal<{ trigger: HTMLButtonElement }>()
  const [query, setQuery] = createSignal("")
  let providerLoadsInFlight = 0
  let lastProviderReadKey = ""
  let lastProviderReadAt = 0
  let openRefreshFrame = 0
  let disposed = false
  let searchInputRef: HTMLInputElement | undefined
  let modelListRef: HTMLDivElement | undefined
  const searchKeyboardHintID = createUniqueId()
  const modelNavigation = createSearchResultNavigation(() =>
    Array.from(modelListRef?.querySelectorAll<HTMLElement>(".model-selector-option") ?? []),
  {
    returnToSearch: () => searchInputRef,
    pageViewport: () => modelListRef,
  })
  const taskID = createMemo(() => activeTaskID().trim())
  const selectedModel = createMemo(() => appStore.composerModel)
  const modelLoading = createMemo(
    () => Boolean(boardStore.selectedSource) && !selectedModel() && (boardStore.taskSwitching || appStore.composerModelLoading),
  )
  const modelState = createMemo(() =>
    resolveComposerModelState({
      selectedSource: Boolean(boardStore.selectedSource),
      composerModel: selectedModel(),
      config: appStore.config,
      modelLoading: modelLoading(),
      connectedModelIDs: loadedConnectedModelIDs(),
    }),
  )
  const effectiveModel = createMemo(() => modelState().effectiveModel)
  const groups = createMemo(mirrorProviderGroups)
  const modelLabel = createMemo(() => {
    const state = modelState()
    if (!state.effectiveModel) {
      if (modelLoading()) return t("common.loading")
      return t(state.requiresSelection ? "model_selector.model_choose" : "model_selector.model_inherit")
    }
    const provider = splitModelID(state.effectiveModel).provider
    const option = groups()
      .find((group) => group.providerID === provider)
      ?.models.find((option) => option.id === state.effectiveModel)
    const display = option?.displayModelID ?? option?.label ?? state.effectiveModel
    return state.unavailable ? t("model_selector.model_unavailable", { model: display }) : display
  })
  const accountUsage = createProviderAccountUsageState(effectiveModel, taskID)
  const catalogIssue = createMemo(() => appStore.providerLoadIssues.find((issue) => issue.resource === "catalog"))
  const retainedModelList = () => groups().length > 0 && (providerLoading() || Boolean(catalogIssue()))
  const filteredGroups = createMemo(() => {
    const search = query()
    const currentProvider = splitModelID(effectiveModel()).provider
    const matched = groups()
      .map((group) => ({
        ...group,
        models: group.models.filter((option) =>
          matchesSearchTerms(search, [option.id, option.label, group.providerID, group.providerName]),
        ),
      }))
      .filter((group) => group.models.length > 0)
    return search.trim() ? matched : orderProviderModelGroups(matched, currentProvider)
  })

  createEffect(() => {
    captureApiAuthority().revision
    boardStore.selectEpoch
    activeDirectory().trim()
    if (openRefreshFrame) {
      window.cancelAnimationFrame(openRefreshFrame)
      openRefreshFrame = 0
    }
    providerLoadsInFlight = 0
    lastProviderReadKey = ""
    lastProviderReadAt = 0
    setProviderLoading(false)
    close()
  })

  createEffect(() => {
    if (props.disabled) close()
  })

  onCleanup(() => {
    disposed = true
    if (openRefreshFrame) window.cancelAnimationFrame(openRefreshFrame)
    openRefreshFrame = 0
  })

  async function readProviderInfo(force = false): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = activeDirectory().trim()
    const scopeKey = `${authority.revision}:${selectionEpoch}:${directory}`
    if (
      !force &&
      appStore.providerCatalog &&
      appStore.providerLoadIssues.length === 0 &&
      lastProviderReadKey === scopeKey &&
      Date.now() - lastProviderReadAt < PROVIDER_CATALOG_OPEN_SOFT_DEBOUNCE_MILLISECONDS
    ) {
      return
    }
    const owns = () =>
      !disposed &&
      isApiAuthorityCurrent(authority) &&
      boardStore.selectEpoch === selectionEpoch &&
      activeDirectory().trim() === directory
    const silent = !force && Boolean(appStore.providerCatalog) && appStore.providerLoadIssues.length === 0
    if (!silent) {
      providerLoadsInFlight += 1
      setProviderLoading(true)
    }
    try {
      const issues = await loadProviderInfo(undefined, {
        authority,
        directory,
        isCurrentDirectory: (candidate) => candidate === directory && owns(),
      })
      if (owns() && issues.length === 0) {
        lastProviderReadKey = scopeKey
        lastProviderReadAt = Date.now()
      }
    } finally {
      if (!silent && owns()) {
        providerLoadsInFlight -= 1
        setProviderLoading(providerLoadsInFlight > 0)
      }
    }
  }

  async function retryCatalog(trigger: HTMLButtonElement): Promise<void> {
    if (providerLoading() || catalogRetry()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = activeDirectory().trim()
    const retry = { trigger }
    const owns = () =>
      !disposed &&
      catalogRetry() === retry &&
      isApiAuthorityCurrent(authority) &&
      boardStore.selectEpoch === selectionEpoch &&
      activeDirectory().trim() === directory
    setCatalogRetry(retry)
    try {
      await readProviderInfo(true)
      if (owns() && disclosure.open() && appStore.providerCatalog && !catalogIssue()
        && document.activeElement === retry.trigger && searchInputRef?.isConnected) {
        searchInputRef.focus({ preventScroll: true })
      }
    } finally {
      if (!disposed && catalogRetry() === retry) setCatalogRetry(undefined)
    }
  }

  function close() {
    setCatalogRetry(undefined)
    disclosure.close()
    setQuery("")
  }

  function open() {
    if (props.disabled) return
    disclosure.openIt()
    queueMicrotask(() => {
      if (!disposed && disclosure.open() && searchInputRef?.isConnected) searchInputRef.focus()
    })
    if (openRefreshFrame) window.cancelAnimationFrame(openRefreshFrame)
    openRefreshFrame = window.requestAnimationFrame(() => {
      openRefreshFrame = 0
      if (disposed || !disclosure.open()) return
      const activeID = modelState().effectiveModel
      if (activeID && modelListRef) {
        const activeOption = modelListRef.querySelector<HTMLElement>(
          `.model-selector-option[data-model-value="${CSS.escape(activeID)}"]`,
        )
        activeOption?.scrollIntoView({ block: "nearest" })
      }
      runModelSelectorAction("composer-provider-info", () => readProviderInfo(false))
    })
  }

  async function pickModel(value: string) {
    close()
    await selectComposerModel(value)
  }

  function configureProvider() {
    close()
    runModelSelectorAction("configure-provider", () => openConfigDialog("providers"))
  }

  return (
    <Popover.Root
      open={disclosure.open()}
      onOpenChange={(openState) => {
        if (openState) {
          if (props.disabled) return
          open()
          return
        }
        close()
      }}
      anchorRef={slotRef}
      placement="top-start"
      gutter={6}
      slide={false}
      fitViewport
    >
      <div
        ref={setSlotRef}
        class="composer-model-selector"
        data-ui="composer-model-selector"
        data-loading={modelLoading() ? "true" : undefined}
        data-requires-selection={modelState().requiresSelection ? "true" : undefined}
        data-unavailable={modelState().unavailable ? "true" : undefined}
      >
        <Tooltip.Root disabled={Boolean(props.disabled) || disclosure.open() || !accountUsage.eligible()} openDelay={250} closeDelay={120} placement="top" gutter={7}>
          <Tooltip.Trigger as="div" class="composer-model-usage-trigger">
            <Popover.Trigger
              as={Button}
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              disabled={props.disabled}
              data-ui="composer-model-selector-trigger"
              title={
                modelState().unavailable
                  ? t("model_selector.model_unavailable_title", { model: effectiveModel() })
                  : t("model_selector.model_chip_title", { model: effectiveModel() || modelLabel() })
              }
              aria-label={
                modelState().unavailable
                  ? t("model_selector.model_unavailable_title", { model: effectiveModel() })
                  : t("model_selector.model_chip_aria", { model: effectiveModel() || modelLabel() })
              }
            >
              <Icon class="composer-model-selector-icon" name="config-agent-models" size="compact" />
              <span class="composer-model-selector-copy">
                <span class="composer-model-selector-value" title={effectiveModel() || modelLabel()}>
                  {modelLabel()}
                </span>
              </span>
              <Icon name="chevron-down" size="medium" />
            </Popover.Trigger>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content class="card-meta-tooltip composer-model-usage-tooltip">
              <ProviderAccountUsageTooltip
                providerID={splitModelID(effectiveModel()).provider}
                response={accountUsage.accountUsage.error === undefined ? accountUsage.accountUsage() : undefined}
                loading={accountUsage.loading()}
                error={accountUsage.accountUsage.error}
              />
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
      <Popover.Portal>
        <Popover.Content class="model-selector-popover composer-model-selector-popover">
          <div class="model-selector-search">
            <SearchField
              clearable
              spellcheck={false}
              autocomplete="off"
              autocapitalize="off"
              value={query()}
              onValueChange={setQuery}
              placeholder={t("model_selector.search_placeholder")}
              ariaDescribedBy={filteredGroups().length ? searchKeyboardHintID : undefined}
              ariaKeyShortcuts={filteredGroups().length ? "ArrowUp ArrowDown" : undefined}
              resultFocusTarget={modelNavigation.resultFocusTarget}
              size="sm"
              inputRef={(element) => {
                searchInputRef = element
              }}
              inputDataUI="model-selector-search-input"
              clearDataUI="model-selector-search-clear"
            />
            <Show when={filteredGroups().length > 0}>
              <p id={searchKeyboardHintID} class="settings-search-keyboard-hint">
                {t("model_selector.search_keyboard_hint")}
              </p>
            </Show>
          </div>
          <Show when={catalogIssue() || catalogRetry() || retainedModelList()}>
            <div class="model-selector-catalog-feedback">
              <Show when={retainedModelList() && !catalogIssue()}>
                <Feedback tone="info">
                  {t(filteredGroups().length ? "model_selector.catalog_reading_retained" : "model_selector.catalog_reading")}
                </Feedback>
              </Show>
              <Show when={catalogIssue()}>
                {(issue) => (
                  <Feedback tone="error" details={issue().message}>
                    {t(filteredGroups().length ? "model_selector.catalog_failed_retained" : "model_selector.catalog_failed")}
                  </Feedback>
                )}
              </Show>
              <Show when={catalogIssue() || catalogRetry()}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={providerLoading() || Boolean(catalogRetry()) || undefined}
                  aria-busy={providerLoading() || Boolean(catalogRetry()) || undefined}
                  onClick={(event) => {
                    const trigger = event.currentTarget
                    runModelSelectorAction("composer-provider-info", () => retryCatalog(trigger))
                  }}
                >
                  <Icon name={providerLoading() || Boolean(catalogRetry()) ? "loading" : "refresh"} />
                  {t(providerLoading() || Boolean(catalogRetry()) ? "common.retrying" : "model_selector.catalog_retry")}
                </Button>
              </Show>
            </div>
          </Show>
          <Show
            when={groups().length > 0}
            fallback={
              <Show when={!catalogIssue()}>
                <div class="model-selector-popover-empty">
                  {providerLoading() || !appStore.providerCatalog
                    ? t("common.loading")
                    : t("model_selector.no_available_models", { providers: t("cmdk.settings.providers") })}
                </div>
              </Show>
            }
          >
            <Show
              when={filteredGroups().length > 0}
              fallback={
                <div class="model-selector-popover-empty">
                  {t(retainedModelList() ? "model_selector.no_matches_retained" : "model_selector.no_matches")}
                </div>
              }
            >
              <div
                class="model-selector-popover-body"
                ref={modelListRef}
                onKeyDown={modelNavigation.handleResultKeyDown}
              >
                <For each={filteredGroups()}>
                  {(group) => <ProviderModelGroup group={group} currentModel={effectiveModel()} onPick={pickModel} />}
                </For>
              </div>
            </Show>
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="composer-model-configure-provider"
            data-ui="composer-model-configure-provider"
            onClick={configureProvider}
          >
            <span class="composer-model-configure-provider-copy">
              <span>{t("model_selector.configure_provider")}</span>
              <small>{t("model_selector.configure_provider_description")}</small>
            </span>
            <Icon class="composer-model-configure-provider-chevron" name="chevron" size="compact" />
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

interface ProviderModelGroupProps {
  group: ProviderGroup
  currentModel: string
  disabled?: boolean
  onPick: (modelID: string) => void | Promise<void>
}

function ProviderModelGroup(props: ProviderModelGroupProps) {
  const options = createMemo(() => props.group.models)
  const selectedOption = createMemo(() => options().find((option) => option.id === props.currentModel) ?? null)
  const selectedKeys = createMemo(() => {
    const option = selectedOption()
    return option ? [option.id] : []
  })

  return (
    <div class="model-selector-popover-group" data-provider-id={props.group.providerID}>
      <div class="model-selector-popover-group-header">
        <span class="model-selector-provider-mark" aria-hidden="true">
          {props.group.providerName.slice(0, 1).toUpperCase()}
        </span>
        <span class="model-selector-popover-group-copy">
          <span class="model-selector-popover-group-name oc-section-heading">{props.group.providerName}</span>
          <span class="model-selector-popover-group-id">{props.group.providerID}</span>
        </span>
        <span class="model-selector-popover-group-count">{tc("provider.models.count", options().length)}</span>
      </div>
      <ListboxRoot<ModelOption>
        class="model-selector-listbox"
        density="default"
        aria-label={props.group.providerName}
        options={options()}
        value={selectedKeys()}
        optionValue={(option) => option.id}
        optionTextValue={(option) => option.label}
        optionDisabled={() => !!props.disabled}
        disallowEmptySelection={options().length > 0}
        allowDuplicateSelectionEvents
        shouldFocusWrap
        onChange={(keys) => {
          const modelID = [...keys][0]
          if (modelID) runModelSelectorAction(`pick-model:${props.group.providerID}`, () => props.onPick(modelID))
        }}
        renderItem={(node) => {
          const option = node.rawValue as ModelOption
          return (
            <ListboxItem item={node} class="model-selector-option" data-model-value={option.id} title={option.id}>
              <span class="composer-picker-option-icon" aria-hidden="true">
                <Icon name="config-agent-models" size="compact" />
              </span>
              <span class={option.displayModelID ? "model-selector-option-copy" : "composer-picker-option-label"}>
                <span class="composer-picker-option-label">{option.label}</span>
                <Show when={option.displayModelID}>
                  {(id) => <span class="model-selector-option-id">{id()}</span>}
                </Show>
              </span>
              <Show when={option.id === props.currentModel}>
                <Icon class="model-selector-option-check" name="check" size="compact" />
              </Show>
            </ListboxItem>
          )
        }}
      />
    </div>
  )
}
