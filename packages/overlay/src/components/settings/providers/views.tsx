import { Feedback } from "../../ui/Feedback"
import { createSignal, For, Show } from "solid-js"
import { formatNumber, t } from "../../../utils/i18n"
import { appStore } from "../../../store/app"
import {
  GOOGLE_AI_PLAN, providerApiKeyConfigured, providerConnected, providerLabel,
} from "../../../services/llm"
import { providerConfiguredApi } from "../../../services/provider-form"
import { Icon } from "../../ui/Icon"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { ArmedConfirmButton } from "../../ui/ArmedConfirmButton"
import { SettingsDetailSection, SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "../layout"
import { handleProviderRowEscape } from "../inline-form-escape"
import {
  activateDiscoveredProvider, authenticateDiscoveredProvider, clearDiscoveryError, currentDiscoveryError,
  discoveryAuthMethodLabel, isDiscoveryProviderBusy, useDiscoveredModel,
} from "../../../services/provider-discovery"
import {
  canUseDiscoveredModel, customProviderDisplayStatus, providerStatusTone, type ProvidersController, discoveryBadgeTone,
  discoveryStatusText, discoveryModelCountText,
} from "./model"
import { selectProviderDiscoveryPostActionFocus } from "./fields"
import {
  createProviderViewModel, ProviderMessages, ProviderMark, ConnectionFeedback,
} from "./provider-view-model"
import { ProviderEditor } from "./ProviderEditor"
import { ProviderCommand } from "./ProviderCommand"

export function ProvidersView(props: { controller: ProvidersController }) {
  const controller = props.controller
  const view = createProviderViewModel(controller)
  const { elements, ApiKeyEditor, providerNavigation } = view
  const {
    saving, showAdd, testing, testResults, authing, disconnecting, deletingProviders, allowingProviders, formError,
    providerRefreshError, modelRefreshError, providerSearch, expandedCatalogProviderID,
    setExpandedCatalogProviderID, loadingProviderInfo, providerInfoRetry, providerInfoBusy, providerInfoIssues,
    providerInfoFeedbackVisible, providerScope, retryProviderInfo, handleTest, handleAuth, handleDisconnect,
    providerMutationBusy, handleAllowProvider,
    startEdit, handleDelete, providerEntries, catalogEntries, filteredDiscoveryItems, totalDiscoveryCount,
    hasProviderSearch,
  } = controller
  const [armedWarning, setArmedWarning] = createSignal<{ providerID: string; kind: "delete" | "disconnect"; message: string } | null>(null)
  const setRowArmed = (providerID: string, kind: "delete" | "disconnect", message: string, armed: boolean) => {
    setArmedWarning((current) => {
      if (armed) return { providerID, kind, message }
      return current && current.providerID === providerID && current.kind === kind ? null : current
    })
  }
  const authLabel = (id: string) => id === GOOGLE_AI_PLAN
    ? t(providerConnected(id) ? "provider.google_ai_plan.reconnect" : "provider.google_ai_plan.connect")
    : t("llm.auth_connect")
  const focusProviderSearch = () => {
    if (!hasProviderSearch()) return false
    const search = controller.refs.providerSearchInput
    if (!search || !search.isConnected || search.disabled || search.readOnly) return false
    search.focus()
    return true
  }
  const restoreDiscoveryActionFocus = (actedProviderID: string, previousDiscoveryProviderIDs: readonly string[]) => {
    const attempt = () => {
      const active = document.activeElement
      const lostFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected ||
        active.matches(":disabled")
      if (!lostFocus) return
      const target = selectProviderDiscoveryPostActionFocus({
        actedProviderID,
        previousDiscoveryProviderIDs,
        survivingDiscoveryProviderIDs: filteredDiscoveryItems().map((entry) => entry.providerID),
        customProviderIDs: [...providerEntries().keys()],
      })
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? (value: string) => CSS.escape(value)
        : (value: string) => value.replace(/["\\]/g, "\\$&")
      const candidate =
        target.kind === "discovery"
          ? document.querySelector<HTMLElement>(
              `[data-ui="provider-discovery-settings-row"][data-provider-id="${escaped(target.providerID)}"] button:not(:disabled)`,
            )
          : target.kind === "custom"
            ? document.querySelector<HTMLElement>(
                `[data-testid="provider-custom-row-${escaped(target.providerID)}"] button:not(:disabled)`,
              )
            : (controller.refs.providerSearchInput ?? document.querySelector<HTMLElement>('[data-ui="provider-search-input"]'))
      if (candidate?.isConnected) {
        candidate.focus({ preventScroll: true })
        candidate.scrollIntoView({ block: "nearest" })
      }
    }
    queueMicrotask(() => {
      attempt()
      requestAnimationFrame(attempt)
    })
  }
  const runDiscoveryRowAction = async (
    event: MouseEvent & { currentTarget: HTMLElement },
    providerID: string,
    action: () => Promise<unknown>,
  ) => {
    const row = event.currentTarget.closest('[data-ui="provider-discovery-settings-row"]')
    const hadRowFocus = Boolean(
      event.currentTarget === document.activeElement || (row && row.contains(document.activeElement)),
    )
    const previousOrder = filteredDiscoveryItems().map((entry) => entry.providerID)
    await action()
    if (hadRowFocus) restoreDiscoveryActionFocus(providerID, previousOrder)
  }

  return (
    <SettingsPanel class="general-panel provider-panel" ref={(element) => { elements.panel = element }}>
      <SettingsGroup class="provider-settings-flat">
        <ProviderCommand controller={controller} view={view} />

        <Show when={loadingProviderInfo() && !providerInfoFeedbackVisible()}>
          <Feedback tone="info" title={t("provider.load.loading")} aria-busy="true">
            {t(appStore.providerCatalog ? "provider.load.loading_retained" : "provider.load.loading_description")}
          </Feedback>
          <Show when={!appStore.providerCatalog}>
            <div class="provider-skeleton-grid" aria-hidden="true">
              <div class="provider-skeleton-card" />
              <div class="provider-skeleton-card" />
              <div class="provider-skeleton-card" />
            </div>
          </Show>
        </Show>

        <Show when={providerInfoFeedbackVisible()}>
          <div class="provider-load-feedback">
            <For each={providerInfoIssues()}>
              {(issue) => (
                <Feedback tone="error" details={issue.message}>
                  {issue.resource === "catalog" && appStore.providerCatalog
                    ? t("provider.load.catalog_retained")
                    : t("provider.load.unavailable", {
                      owner: [t(`provider.load.resource.${issue.resource}`), issue.providerID, issue.phase]
                        .filter(Boolean)
                        .join(" · "),
                    })}
                </Feedback>
              )}
            </For>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-disabled={providerInfoBusy() || undefined}
              aria-busy={providerInfoBusy() || undefined}
              onClick={(event) => void retryProviderInfo(event.currentTarget)}
            >
              <Icon name={providerInfoBusy() ? "loading" : "refresh"} />
              {t(
                providerInfoRetry() ? "common.retrying" : loadingProviderInfo() ? "provider.load.loading" : "provider.load.retry",
              )}
            </Button>
          </div>
        </Show>

        <Show
          when={
            providerEntries().size === 0 &&
            catalogEntries().size === 0 &&
            filteredDiscoveryItems().length === 0 &&
            !showAdd() &&
            providerInfoIssues().length === 0 &&
            Boolean(appStore.providerCatalog)
          }
        >
          <SettingsEmpty>
            {hasProviderSearch()
              ? t("provider.search.no_results", { query: providerSearch().trim() })
              : t("provider.empty_message")}
          </SettingsEmpty>
        </Show>

        <Show when={providerRefreshError()}>
          {(messages) => <ProviderMessages messages={messages()} testID="provider-refresh-error" />}
        </Show>

        <Show when={modelRefreshError()}>
          {(messages) => <ProviderMessages messages={messages()} testID="provider-model-refresh-error" />}
        </Show>

        <Show when={!showAdd() ? formError() : null}>
          {(messages) => <ProviderMessages messages={messages()} testID="provider-form-error" />}
        </Show>

        <Show when={currentDiscoveryError()}>
          {(err) => (
            <Feedback
              tone="error"
              details={err()}
              actions={
                <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={clearDiscoveryError}>
                  {t("discovery.action.dismiss")}
                </Button>
              }
            >
              {t("discovery.error.action_failed")}
            </Feedback>
          )}
        </Show>

        <Show when={filteredDiscoveryItems().length > 0}>
          <SettingsDetailSection
            class="provider-flat-section"
            title={t("discovery.settings.section_title")}
            description={
              hasProviderSearch()
                ? t("discovery.settings.section_description_filtered", {
                    matched: formatNumber(filteredDiscoveryItems().length),
                    total: formatNumber(totalDiscoveryCount()),
                  })
                : t("discovery.settings.section_description", { count: formatNumber(totalDiscoveryCount()) })
            }
          >
            <div class="provider-flat-list" data-ui="provider-discovery-settings-list">
              <For each={filteredDiscoveryItems()}>
                {(item) => {
                  const busy = () => isDiscoveryProviderBusy(item.providerID)
                  const modelCountLabel = () => discoveryModelCountText(item)
                  const customRow = () => providerEntries().get(item.providerID)
                  const discoveryDisplay = () => {
                    if (item.status === "ready" && customRow()) {
                      const customStatus = customProviderDisplayStatus(customRow()!.status, testResults().get(item.providerID))
                      if (customStatus) return customStatus
                    }
                    return { tone: discoveryBadgeTone(item.status), label: discoveryStatusText(item.status) }
                  }
                  return (
                    <SettingsRow
                      class="provider-settings-row provider-discovery-row"
                      data-ui="provider-discovery-settings-row"
                      data-provider-id={item.providerID}
                      data-discovery-status={item.status}
                      customContent
                      interactive
                    >
                      <div class="provider-row-main">
                        <ProviderMark id={item.providerID} name={item.providerName} tone={discoveryDisplay().tone} />
                        <div class="provider-row-copy">
                          <div class="provider-row-title-line">
                            <strong class="provider-row-title">
                              {item.providerID === GOOGLE_AI_PLAN ? providerLabel(item.providerID) : item.providerName}
                            </strong>
                            <span class="provider-row-id">{item.providerID}</span>
                            <Badge class="provider-auth-status" size="sm" tone={discoveryDisplay().tone}>
                              {discoveryDisplay().label}
                            </Badge>
                          </div>
                          <div class="provider-row-meta">
                            <span>{t("discovery.settings.source_label", { source: item.sourceName })}</span>
                            <Show when={item.envVarName && item.envVarName !== item.sourceName ? item.envVarName : ""}>
                              {(envName) => (
                                <span>
                                  {t("provider.label.env")}: {envName()}
                                </span>
                              )}
                            </Show>
                            <Show when={item.detail}>
                              {(detail) => (
                                <span>
                                  {item.status === "installed_inactive"
                                    ? t("discovery.settings.inactive_hint", { detail: detail() })
                                    : detail()}
                                </span>
                              )}
                            </Show>
                            <Show when={discoveryAuthMethodLabel(item)}>
                              {(method) => <span>{method()}</span>}
                            </Show>
                            <Show when={modelCountLabel()}>
                              {(label) => <span class="provider-model-count">{label()}</span>}
                            </Show>
                          </div>
                        </div>
                      </div>
                      <div class="provider-row-actions">
                        {item.action.kind === "activate" ? (
                          <Button
                            type="button"
                            variant="solid"
                            size="md"
                            tone="accent"
                            disabled={busy()}
                            aria-busy={busy() || undefined}
                            data-provider-search-action=""
                            data-ui="provider-discovery-settings-activate"
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            onClick={(event) => void runDiscoveryRowAction(event, item.providerID, () => activateDiscoveredProvider(item))}
                          >
                            {busy()
                              ? t("discovery.action.activating")
                              : item.sourceKind === "local_runtime"
                                ? t("discovery.action.connect_local")
                                : t("discovery.action.activate")}
                          </Button>
                        ) : item.action.kind === "provider_auth" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            disabled={busy()}
                            aria-busy={busy() || undefined}
                            data-provider-search-action=""
                            data-ui="provider-discovery-settings-auth"
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            onClick={(event) => void runDiscoveryRowAction(event, item.providerID, () => authenticateDiscoveredProvider(item))}
                          >
                            {busy() ? t("discovery.action.authenticating")
                              : item.providerID === GOOGLE_AI_PLAN ? authLabel(item.providerID) : t("discovery.action.authenticate")}
                          </Button>
                        ) : item.action.kind === "use_model" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            disabled={!canUseDiscoveredModel({ busy: busy(), displayTone: discoveryDisplay().tone })}
                            aria-busy={busy() || undefined}
                            data-provider-search-action=""
                            data-ui="provider-discovery-settings-use-model"
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            onClick={(event) => {
                              if (item.action.kind !== "use_model") return
                              const modelID = item.action.defaultModelID
                              void runDiscoveryRowAction(event, item.providerID, () =>
                                useDiscoveredModel({
                                  providerID: item.providerID,
                                  modelID,
                                  fingerprint: item.fingerprint,
                                }),
                              )
                            }}
                          >
                            {t("discovery.action.use_model", { model: item.action.defaultModelName })}
                          </Button>
                        ) : null}
                      </div>
                    </SettingsRow>
                  )
                }}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>

        <Show when={providerEntries().size > 0 && providerScope()} keyed>
          <SettingsDetailSection
            class="provider-flat-section"
            title={t("provider.section.custom")}
            description={t("provider.section.count", { count: formatNumber(providerEntries().size) })}
          >
            <div class="provider-flat-list">
              <For each={[...providerEntries().keys()]}>
                {(providerID) => (
                  <Show when={providerEntries().get(providerID)}>
                    {(row) => {
                      const displayStatus = () =>
                        customProviderDisplayStatus(row().status, testResults().get(providerID), row().policyExclusion)
                      const effectiveTone = () => displayStatus()?.tone ?? "neutral"
                      const effectiveStatusText = () => displayStatus()?.label ?? ""
                      const policyExclusion = () => row().policyExclusion
                      return (
                      <SettingsRow
                        class="provider-settings-row provider-custom-row"
                        data-testid={`provider-custom-row-${providerID}`}
                        customContent
                        interactive
                      >
                        <div class="provider-row-main">
                          <ProviderMark id={providerID} name={row().name} tone={effectiveTone()} />
                          <div class="provider-row-copy">
                            <div class="provider-row-title-line">
                              <strong class="provider-row-title">{row().name}</strong>
                              <span class="provider-row-id">{providerID}</span>
                              <Show when={displayStatus()}>
                                <Badge class="provider-auth-status" size="sm" tone={effectiveTone()}>
                                  {effectiveStatusText()}
                                </Badge>
                              </Show>
                            </div>
                            <div class="provider-row-meta">
                              <span>
                                {t("provider.label.api")}: {providerConfiguredApi(row().provider)}
                              </span>
                              <span>
                                {t("provider.label.protocol")}: {row().protocolLabel}
                              </span>
                              <Show when={row().envText}>
                                <span>
                                  {t("provider.label.env")}: {row().envText}
                                </span>
                              </Show>
                              <span class="provider-model-count">{row().modelCountText}</span>
                            </div>
                          </div>
                        </div>
                        <div class="provider-row-actions">
                          <Show when={row().canAuthenticate}>
                            <Button
                              type="button"
                              variant="outline"
                              size="md"
                              tone="neutral"
                              onClick={() => void handleAuth(providerID)}
                              disabled={providerMutationBusy(providerID)}
                              aria-busy={authing().has(providerID) || undefined}
                              title={t("llm.auth_connect_title")}
                              data-testid={`provider-auth-${providerID}`}
                            >
                              {authing().has(providerID) ? t("common.loading") : authLabel(providerID)}
                            </Button>
                          </Show>
                          <Show when={row().modelIds.length > 0 && !appStore.config?.model}>
                            {(() => {
                              const discoveryAction = () => {
                                const match = filteredDiscoveryItems().find(
                                  (item) => item.providerID === providerID && item.action.kind === "use_model",
                                )
                                return match && match.action.kind === "use_model" ? match.action : null
                              }
                              const defaultModelID = () => discoveryAction()?.defaultModelID ?? row().modelIds[0]!
                              const defaultModelName = () => discoveryAction()?.defaultModelName ?? row().modelIds[0]!
                              return (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="md"
                                  tone="neutral"
                                  disabled={
                                    isDiscoveryProviderBusy(providerID) ||
                                    providerMutationBusy(providerID) ||
                                    effectiveTone() === "bad"
                                  }
                                  aria-busy={isDiscoveryProviderBusy(providerID) || undefined}
                                  data-ui="provider-custom-use-default-model"
                                  title={t("discovery.action.use_model", { model: defaultModelName() })}
                                  aria-label={t("discovery.action.use_model", { model: defaultModelName() })}
                                  onClick={() => void useDiscoveredModel({ providerID, modelID: defaultModelID() })}
                                >
                                  {t("discovery.action.use_model", { model: defaultModelName() })}
                                </Button>
                              )
                            })()}
                          </Show>
                          <Show when={row().canDisconnect}>
                            <ArmedConfirmButton
                              type="button"
                              variant="outline"
                              size="md"
                              tone="danger"
                              label={`${t("llm.auth_disconnect_title")} (${providerID})`}
                              armedDescription={t("llm.auth_disconnect_armed", { name: row().name })}
                              onArmedChange={(armed) =>
                                setRowArmed(providerID, "disconnect", t("llm.auth_disconnect_armed", { name: row().name }), armed)
                              }
                              onConfirm={() => void handleDisconnect(providerID)}
                              disabled={providerMutationBusy(providerID)}
                              aria-busy={disconnecting().has(providerID) || undefined}
                              data-testid={`provider-disconnect-${providerID}`}
                              confirmChildren={
                                <>
                                  <Icon name="error-reason" size="compact" />
                                  <span>{t("llm.auth_disconnect")}</span>
                                </>
                              }
                            >
                              {disconnecting().has(providerID) ? t("common.loading") : t("llm.auth_disconnect")}
                            </ArmedConfirmButton>
                          </Show>
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            onClick={() => void handleTest(providerID)}
                            disabled={testing().has(providerID) || providerMutationBusy(providerID) || Boolean(policyExclusion())}
                            aria-busy={testing().has(providerID) || undefined}
                            title={
                              policyExclusion()
                                ? t(
                                    policyExclusion()!.kind === "allowlist"
                                      ? "provider.policy.allowlist_test_blocked"
                                      : "provider.test.provider_disabled",
                                  )
                                : `${t("provider.test.button_title")} (${providerID})`
                            }
                            aria-label={`${t("provider.test.button")} (${providerID})`}
                            data-testid={`provider-test-${providerID}`}
                          >
                            {testing().has(providerID) ? t("provider.test.testing") : t("provider.test.button")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            data-provider-search-action
                            aria-label={t("provider.form.edit_title", { id: providerID })}
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            disabled={saving()}
                            onClick={(event) => startEdit(providerID, event.currentTarget)}
                          >
                            {t("common.edit")}
                          </Button>
                          <ArmedConfirmButton
                            type="button"
                            variant="outline"
                            size="md"
                            tone="danger"
                            label={t("provider.delete.label", { id: providerID })}
                            armedDescription={t("provider.delete.armed", { id: providerID })}
                            onArmedChange={(armed) =>
                              setRowArmed(providerID, "delete", t("provider.delete.armed", { id: providerID }), armed)
                            }
                            onConfirm={() => void handleDelete(providerID)}
                            disabled={providerMutationBusy(providerID)}
                            aria-busy={deletingProviders().has(providerID) || undefined}
                            data-testid={`provider-delete-${providerID}`}
                            confirmChildren={<span>{t("provider.delete.confirm")}</span>}
                          >
                            {deletingProviders().has(providerID) ? t("common.loading") : t("common.delete")}
                          </ArmedConfirmButton>
                        </div>
                        <Show when={armedWarning()?.providerID === providerID ? armedWarning()!.message : undefined}>
                          {(warning) => (
                            <Feedback
                              ref={(el) => queueMicrotask(() => { if (el.isConnected) el.scrollIntoView({ block: "nearest" }) })}
                              tone="warning"
                              class="provider-armed-warning"
                              data-ui="provider-armed-warning"
                            >
                              {warning()}
                            </Feedback>
                          )}
                        </Show>
                        <div
                          class="provider-row-key"
                          onKeyDown={(event) => {
                            handleProviderRowEscape(event, {
                              expanded: false,
                              collapse: () => {},
                              returnToSearch: focusProviderSearch,
                              returnToConfigure: () => false,
                            })
                          }}
                        >
                          <ApiKeyEditor providerId={providerID} />
                        </div>
                        <Show when={policyExclusion()}>
                          {(exclusion) => {
                            const current = exclusion()
                            return (
                              <Feedback
                                tone="warning"
                                class="provider-policy-feedback"
                                data-ui="provider-policy-exclusion"
                                actions={
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    tone="neutral"
                                    disabled={allowingProviders().has(providerID) || saving()}
                                    aria-busy={allowingProviders().has(providerID) || undefined}
                                    data-testid={`provider-allow-${providerID}`}
                                    onClick={() => void handleAllowProvider(providerID)}
                                  >
                                    {allowingProviders().has(providerID)
                                      ? t("common.saving")
                                      : t(
                                          current.kind === "allowlist"
                                            ? "provider.policy.allow_action"
                                            : "provider.policy.enable_action",
                                        )}
                                  </Button>
                                }
                              >
                                {current.kind === "allowlist"
                                  ? t("provider.policy.excluded_by_allowlist", {
                                      id: providerID,
                                      allowed: current.allowedProviders.join(", ") || "—",
                                    })
                                  : t("provider.policy.excluded_by_disabled_list", { id: providerID })}
                              </Feedback>
                            )
                          }}
                        </Show>
                        <Show when={!policyExclusion() && !testResults().get(providerID)?.targetModelID && testResults().get(providerID)}>
                          {(result) => <ConnectionFeedback observation={result()} />}
                        </Show>
                        <Show when={row().modelSummaryText}>
                          {(summary) => (
                            <div class="provider-row-models" title={row().modelIds.join(", ") || undefined}>
                              {summary()}
                              <Show when={row().modelOverflowText}>
                                <span class="provider-model-overflow">{row().modelOverflowText}</span>
                              </Show>
                            </div>
                          )}
                        </Show>
                      </SettingsRow>
                      )
                    }}
                  </Show>
                )}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>

        {/* ── Add / Edit Form ── */}
        <ProviderEditor controller={controller} view={view} />
        <Show when={catalogEntries().size > 0 && providerScope()} keyed>
          <SettingsDetailSection
            class="provider-flat-section provider-catalog-section"
            title={t("provider.section.catalog")}
            description={t("provider.catalog.hint")}
          >
            <div class="provider-flat-list">
              <For each={[...catalogEntries().keys()]}>
                {(providerID) => (
                  <Show when={catalogEntries().get(providerID)}>
                    {(provider) => (
                      <SettingsRow
                        class="provider-settings-row provider-catalog-row"
                        data-testid={`provider-catalog-row-${providerID}`}
                        customContent
                        interactive
                      >
                        <div class="provider-row-main">
                          <ProviderMark id={providerID} name={provider().name} tone={providerStatusTone(provider().status?.tone)} />
                          <div class="provider-row-copy">
                            <div class="provider-row-title-line">
                              <strong class="provider-row-title">{provider().name}</strong>
                              <span class="provider-row-id">{providerID}</span>
                              <Show when={provider().status}>
                                {(status) => (
                                  <Badge class="provider-auth-status" size="sm" tone={providerStatusTone(status().tone)}>
                                    {provider().statusText}
                                  </Badge>
                                )}
                              </Show>
                            </div>
                          </div>
                        </div>
                        <div class="provider-row-summary">
                          <span class="provider-model-count">{provider().modelCountText}</span>
                        </div>
                        <div class="provider-row-actions">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            data-provider-search-action
                            data-ui="provider-catalog-configure"
                            data-testid={`provider-catalog-configure-${providerID}`}
                            aria-expanded={expandedCatalogProviderID() === providerID}
                            aria-label={t(
                              expandedCatalogProviderID() === providerID
                                ? "provider.action.collapse_named"
                                : "provider.action.configure_named",
                              { name: provider().name },
                            )}
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            title={
                              expandedCatalogProviderID() === providerID
                                ? t("provider.action.collapse")
                                : t("provider.action.configure")
                            }
                            onClick={() => setExpandedCatalogProviderID((current) => (current === providerID ? "" : providerID))}
                          >
                            <Icon name={expandedCatalogProviderID() === providerID ? "chevron-down" : "chevron"} size="compact" />
                            {expandedCatalogProviderID() === providerID
                              ? t("provider.action.collapse")
                              : t("provider.action.configure")}
                          </Button>
                        </div>
                        <Show when={expandedCatalogProviderID() === providerID}>
                          <Show when={armedWarning()?.providerID === providerID ? armedWarning()!.message : undefined}>
                            {(warning) => (
                              <Feedback
                                ref={(el) => queueMicrotask(() => { if (el.isConnected) el.scrollIntoView({ block: "nearest" }) })}
                                tone="warning"
                                class="provider-armed-warning"
                                data-ui="provider-armed-warning"
                              >
                                {warning()}
                              </Feedback>
                            )}
                          </Show>
                          <div
                            class="provider-row-key"
                            onKeyDown={(event) => {
                              const row = event.currentTarget.closest(".provider-settings-row")
                              handleProviderRowEscape(event, {
                                expanded: true,
                                collapse: () => setExpandedCatalogProviderID(""),
                                returnToSearch: focusProviderSearch,
                                returnToConfigure: () => {
                                  const button = row?.querySelector<HTMLButtonElement>(
                                    'button[data-ui="provider-catalog-configure"]',
                                  )
                                  if (!button || !button.isConnected || button.disabled) return false
                                  button.focus({ preventScroll: true })
                                  return true
                                },
                              })
                            }}
                            ref={(el) => {
                              queueMicrotask(() => {
                                if (!el.isConnected) return
                                const row = el.closest<HTMLElement>(".provider-settings-row") ?? el
                                row.scrollIntoView({ block: "nearest", behavior: "smooth" })
                                el.scrollIntoView({ block: "nearest", behavior: "smooth" })
                                const firstControl = el.querySelector<HTMLElement>(
                                  'input:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])',
                                )
                                firstControl?.focus({ preventScroll: true })
                              })
                            }}
                          >
                            <Show
                              when={
                                provider().authMethods > 0 ||
                                providerConnected(providerID) ||
                                providerApiKeyConfigured(providerID) === true
                              }
                            >
                              <div class="provider-catalog-auth-actions">
                                <Show when={provider().authMethods > 0}>
                                  <Button
                                    type="button"
                                    class="provider-catalog-connect"
                                    variant="outline"
                                    size="md"
                                    tone="neutral"
                                    onClick={() => void handleAuth(providerID)}
                                    disabled={authing().has(providerID) || disconnecting().has(providerID)}
                                    aria-busy={authing().has(providerID) || undefined}
                                    title={t("llm.auth_connect_title")}
                                    data-testid={`provider-auth-${providerID}`}
                                  >
                                    {authing().has(providerID) ? t("common.loading") : authLabel(providerID)}
                                  </Button>
                                </Show>
                                <Show
                                  when={
                                    providerConnected(providerID) || providerApiKeyConfigured(providerID) === true
                                  }
                                >
                                  <ArmedConfirmButton
                                    type="button"
                                    variant="outline"
                                    size="md"
                                    tone="danger"
                                    label={t("llm.auth_disconnect_title")}
                                    armedDescription={t("llm.auth_disconnect_armed", { name: provider().name })}
                                    onArmedChange={(armed) =>
                                      setRowArmed(providerID, "disconnect", t("llm.auth_disconnect_armed", { name: provider().name }), armed)
                                    }
                                    onConfirm={() => void handleDisconnect(providerID)}
                                    disabled={disconnecting().has(providerID) || authing().has(providerID)}
                                    aria-busy={disconnecting().has(providerID) || undefined}
                                    data-testid={`provider-disconnect-${providerID}`}
                                    confirmChildren={
                                      <>
                                        <Icon name="error-reason" size="compact" />
                                        <span>{t("llm.auth_disconnect")}</span>
                                      </>
                                    }
                                  >
                                    {disconnecting().has(providerID) ? t("common.loading") : t("llm.auth_disconnect")}
                                  </ArmedConfirmButton>
                                </Show>
                              </div>
                            </Show>
                            <ApiKeyEditor providerId={providerID} />
                          </div>
                        </Show>
                      </SettingsRow>
                    )}
                  </Show>
                )}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>
      </SettingsGroup>
    </SettingsPanel>
  )
}
