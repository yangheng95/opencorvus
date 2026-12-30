// Provider/model selector for the internal projected-worker runtime.

import { Popover } from "./ui/Popover"
import { ListboxItem, ListboxRoot } from "./ui/Listbox"
import { Tooltip } from "./ui/Tooltip"
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import { appStore } from "../store/app"
import { boardStore, activeTaskID } from "../store/board"
import { settingsStore } from "../store/settings"
import { Icon } from "./ui/Icon"
import type { Disclosure } from "../solid/disclosure"
import { loadProviderInfo } from "../services/config-load"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { activeDirectory } from "../services/workspace"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { connectedModelOptions } from "../services/llm"
import { t, tc } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { matchesSearchTerms } from "../services/text-search"
import { composerModelBlockReason, composerModelCatalogStatus, loadedConnectedModelIDs, orderProviderModelGroups, resolveComposerModelState, selectComposerModel } from "../services/composer-model"
import {
  splitModelID,
  ProviderAccountUsageTooltip,
  createProviderAccountUsageState,
} from "./ComposerModelSelector.usage"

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

const PROVIDER_CATALOG_OPEN_SOFT_DEBOUNCE_MILLISECONDS = 10_000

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
      catalogStatus: composerModelCatalogStatus(),
      connectedModelIDs: loadedConnectedModelIDs(),
    }),
  )
  const effectiveModel = createMemo(() => modelState().effectiveModel)
  const catalogNotice = createMemo(() => {
    const state = modelState()
    if (state.checking || state.catalogFailed || state.unavailable) return composerModelBlockReason(state)
  })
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

  const popoverOverflowPadding = createMemo(() => {
    void disclosure.open()
    const scale =
      (typeof document !== "undefined"
        ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale"))
        : 0) ||
      settingsStore.zoom ||
      1
    const titlebarBottom =
      typeof document !== "undefined"
        ? (document.querySelector<HTMLElement>(".titlebar")?.getBoundingClientRect().bottom ?? 0)
        : 0
    return Math.max(Math.ceil(44 * scale), Math.ceil(titlebarBottom + 8 * scale))
  })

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
      overflowPadding={popoverOverflowPadding()}
      slide={false}
      fitViewport
    >
      <div
        ref={setSlotRef}
        class="composer-model-selector"
        data-ui="composer-model-selector"
        data-loading={modelLoading() ? "true" : undefined}
        data-catalog-failed={modelState().catalogFailed ? "true" : undefined}
        data-checking={modelState().checking ? "true" : undefined}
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
              title={catalogNotice() ?? t("model_selector.model_chip_title", { model: effectiveModel() || modelLabel() })}
              aria-label={catalogNotice() ?? t("model_selector.model_chip_aria", { model: effectiveModel() || modelLabel() })}
            >
              <Icon class="composer-model-selector-icon" name="config-agent-models" size="compact" />
              <span class="composer-model-selector-copy">
                <span class="composer-model-selector-value" title={catalogNotice() ?? (effectiveModel() || modelLabel())}>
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
        <Popover.Content
          class="model-selector-popover composer-model-selector-popover"
          aria-label={t("model_selector.group")}
        >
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
                {t("files.filter_keyboard_hint")}
              </p>
            </Show>
          </div>
          <div
            class="model-selector-popover-scroll"
            ref={modelListRef}
            onKeyDown={modelNavigation.handleResultKeyDown}
            onFocusIn={(event) => {
              const target = event.target
              if (!(target instanceof HTMLElement) || !modelListRef) return
              if (target.classList.contains("model-selector-option")) {
                target.scrollIntoView({ block: "nearest" })
              }
            }}
          >
            <Show when={accountUsage.failed()}>
              <div class="model-selector-catalog-feedback">
                <Button type="button" variant="outline" size="sm" tone="neutral" onClick={accountUsage.refresh}>
                  <Icon name="refresh" />
                  {t("common.retry")} · {t("model_selector.account_usage_balance")}
                </Button>
              </div>
            </Show>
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
                <div class="model-selector-popover-body">
                  <For each={filteredGroups()}>
                    {(group) => <ProviderModelGroup group={group} currentModel={effectiveModel()} onPick={pickModel} />}
                  </For>
                </div>
              </Show>
            </Show>
          </div>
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
        shouldFocusWrap={false}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
          const current = event.currentTarget
          const items = Array.from(current.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])'))
          const active = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[role="option"]') : null
          const idx = active ? items.indexOf(active) : -1
          const atEnd = event.key === "ArrowDown" && (idx === -1 || idx === items.length - 1)
          const atStart = event.key === "ArrowUp" && (idx === -1 || idx === 0)
          if (!atEnd && !atStart) return
          const root = current.closest(".model-selector-popover-body, .model-selector-popover")
          if (!root) return
          const allOptions = Array.from(root.querySelectorAll<HTMLElement>('.model-selector-listbox [role="option"]:not([aria-disabled="true"])'))
          if (allOptions.length <= 1) return
          const globalIdx = active ? allOptions.indexOf(active) : -1
          const nextIdx =
            event.key === "ArrowDown"
              ? (globalIdx + 1 + allOptions.length) % allOptions.length
              : (globalIdx - 1 + allOptions.length) % allOptions.length
          const nextOption = allOptions[nextIdx]
          if (nextOption && nextOption !== active) {
            event.preventDefault()
            event.stopPropagation()
            nextOption.focus()
            nextOption.scrollIntoView({ block: "nearest", inline: "nearest" })
          }
        }}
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
