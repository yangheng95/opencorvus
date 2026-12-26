import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { formatNumber, t } from "../../../utils/i18n"
import { appStore } from "../../../store/app"
import { activeDirectory } from "../../../services/workspace"
import { workLedgerProject } from "../../../services/work-ledger"
import { GOOGLE_AI_PLAN, providerApiKeyConfigured, providerConnected, providerLabel } from "../../../services/llm"
import { Icon } from "../../ui/Icon"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { ArmedConfirmButton } from "../../ui/ArmedConfirmButton"
import { DropdownMenu } from "../../ui/DropdownMenu"
import { SearchField } from "../../ui/SearchField"
import { SettingsProjectScope } from "../SettingsProjectScope"
import { SettingsDetailSection, SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "../layout"
import {
  activateDiscoveredProvider,
  authenticateDiscoveredProvider,
  clearDiscoveryError,
  currentDiscoveryError,
  currentDiscoveryReport,
  discoveryAuthMethodLabel,
  isDiscoveryProviderBusy,
  isDiscoveryScanning,
  scanLocalProviders,
  useDiscoveredModel,
} from "../../../services/provider-discovery"
import {
  customProviderDisplayStatus, providerStatusTone, type ProvidersController,
  discoveryBadgeTone, discoveryStatusText, discoveryModelCountText,
} from "./model"
import { createProviderViewModel, RefreshTimestamp, ProviderMessages, ProviderMark, ConnectionFeedback } from "./provider-view-model"
import { ProviderEditor } from "./ProviderEditor"

export function ProvidersView(props: { controller: ProvidersController }) {
  const controller = props.controller
  const view = createProviderViewModel(controller)
  const { elements, ApiKeyEditor, canBrowseProviders, searchKeyboardHintID, providerNavigation } = view
  const {
    refs, saving, showAdd, testing, testResults, authing, disconnecting, deletingProviders, formError,
    refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
    providerRefreshError, modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID,
    setExpandedCatalogProviderID, loadingProviderInfo, providerInfoRetry, providerInfoBusy,
    providerInfoIssues, providerInfoFeedbackVisible, providerScope, handleRefreshCatalog,
    retryProviderInfo, handleRefreshModels, handleTest, handleAuth, handleDisconnect, startAdd,
    startEdit, handleDelete, providerEntries, catalogEntries, filteredDiscoveryItems, totalProviderCount,
    visibleProviderCount, hasProviderSearch, configuredProviderCount, catalogProviderCount,
    catalogAvailable, configuredUnavailable,
  } = controller
  const authLabel = (id: string) => id === GOOGLE_AI_PLAN
    ? t(providerConnected(id) ? "provider.google_ai_plan.reconnect" : "provider.google_ai_plan.connect")
    : t("llm.auth_connect")
  return (
    <SettingsPanel class="general-panel provider-panel" ref={(element) => { elements.panel = element }}>
      <SettingsGroup class="provider-settings-flat">
        <div class="provider-command">
          <div class="provider-command-header">
            <div class="provider-command-scope">
              <Show
                when={activeDirectory().trim()}
                keyed
                fallback={<strong class="provider-scope-global">{t("provider.scope.global")}</strong>}
              >
                {(directory) => (
                  <SettingsProjectScope
                    class="provider-scope-context"
                    directory={directory}
                    customName={workLedgerProject(directory)?.title}
                  />
                )}
              </Show>
              <div class="provider-stat-strip" aria-label={t("provider.stats.label")}>
                <span>
                  <span class="provider-stat-label">{t("provider.stats.configured")}</span>
                  <strong>{configuredUnavailable() || !appStore.providerCatalog ? "—" : formatNumber(configuredProviderCount())}</strong>
                </span>
                <span>
                  <span class="provider-stat-label">{t("provider.stats.catalog")}</span>
                  <strong>{catalogAvailable() ? formatNumber(catalogProviderCount()) : "—"}</strong>
                </span>
                <Show when={hasProviderSearch() && catalogAvailable()}>
                  <span>
                    {t("provider.search.count", { shown: formatNumber(visibleProviderCount()), total: formatNumber(totalProviderCount()) })}
                  </span>
                </Show>
              </div>
            </div>
            <p class="provider-command-description">
              <span>{t(activeDirectory().trim() ? "provider.scope.project_hint" : "provider.scope.global_hint")}</span>
              {" "}
              <span>{t("provider.scope.credentials_hint")}</span>
            </p>
          </div>
          <div class="provider-toolbar">
            <div class="provider-search">
              <SearchField
                clearable
                inputDataUI="provider-search-input"
                inputDataTestID="provider-search-input"
                size="md"
                value={providerSearch()}
                placeholder={t("provider.search.placeholder")}
                ariaLabel={t("provider.search.label")}
                ariaDescribedBy={canBrowseProviders() ? searchKeyboardHintID : undefined}
                ariaKeyShortcuts={canBrowseProviders() ? "ArrowUp ArrowDown" : undefined}
                onValueChange={setProviderSearch}
                resultFocusTarget={providerNavigation.resultFocusTarget}
                inputRef={(input) => { refs.providerSearchInput = input }}
                clearDataUI="provider-search-clear"
                clearDataTestID="provider-search-clear"
              />
            </div>
            <div class="provider-head-actions">
              <Button
                type="button"
                variant="outline"
                size="control"
                tone="neutral"
                title={t("discovery.settings.scan_title")}
                data-ui="provider-local-scan"
                aria-disabled={isDiscoveryScanning() || undefined}
                aria-busy={isDiscoveryScanning() || undefined}
                onClick={() => {
                  if (!isDiscoveryScanning()) void scanLocalProviders({ refresh: true, directory: activeDirectory().trim() })
                }}
              >
                <Icon name={isDiscoveryScanning() ? "loading" : "inspect"} />
                {t(isDiscoveryScanning() ? "discovery.settings.scanning" : "discovery.settings.scan_button")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="control"
                tone="neutral"
                title={t("provider.catalog_refresh.title")}
                data-ui="provider-catalog-refresh"
                aria-disabled={refreshingProviders() || undefined}
                aria-busy={refreshingProviders() || undefined}
                onClick={() => void handleRefreshCatalog()}
              >
                <Icon name={refreshingProviders() ? "loading" : "refresh"} />
                {t(refreshingProviders() ? "provider.catalog_refresh.refreshing" : "provider.catalog_refresh.button")}
              </Button>
              <DropdownMenu.Root placement="bottom-end" fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  type="button"
                  class="provider-more-button"
                  variant="outline"
                  size="icon"
                  tone="neutral"
                  aria-label={t("common.more")}
                >
                  <Icon name="more-horizontal" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      title={t("provider.model_refresh.title")}
                      disabled={refreshingModels() || providerApiKeyConfigured("opencorvus") === undefined}
                      onSelect={() => {
                        if (providerApiKeyConfigured("opencorvus")) void handleRefreshModels()
                        else {
                          setProviderSearch("opencorvus")
                          setExpandedCatalogProviderID("opencorvus")
                        }
                      }}
                    >
                      <Icon name="refresh" />
                      {t(refreshingModels()
                        ? "provider.model_refresh.refreshing"
                        : providerApiKeyConfigured("opencorvus")
                          ? "provider.model_refresh.button"
                          : "provider.model_refresh.connect")}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              <Button
                type="button"
                variant="solid"
                size="control"
                tone="accent"
                data-ui="provider-add"
                disabled={saving()}
                onClick={(event) => startAdd(event.currentTarget)}
              >
                <Icon name="plus" />
                {t("provider.action.add")}
              </Button>
            </div>
          </div>
          <Show
            when={
              canBrowseProviders() ||
              lastProvidersRefreshedAt() ||
              lastModelsRefreshedAt() ||
              currentDiscoveryReport()?.scannedAt
            }
          >
            <div class="provider-command-meta">
              <Show when={canBrowseProviders()}>
                <p id={searchKeyboardHintID} class="settings-search-keyboard-hint">
                  {t("settings.search_paged_keyboard_hint")}
                </p>
              </Show>
              <div class="provider-refresh-status" aria-live="polite">
                <Show when={lastProvidersRefreshedAt()}>
                  {(ts) => (
                    <RefreshTimestamp value={ts()} labelKey="provider.catalog_refresh.last" />
                  )}
                </Show>
                <Show when={lastModelsRefreshedAt()}>
                  {(ts) => (
                    <RefreshTimestamp value={ts()} labelKey="provider.model_refresh.last" />
                  )}
                </Show>
                <Show when={currentDiscoveryReport()?.scannedAt}>
                  {(ts) => (
                    <RefreshTimestamp value={ts()} labelKey="discovery.settings.last_scanned" />
                  )}
                </Show>
              </div>
            </div>
          </Show>
        </div>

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

        <Show when={!showAdd() ? formError() : null}>{(messages) => <ProviderMessages messages={messages()} />}</Show>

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
            description={t("discovery.settings.section_description", { count: formatNumber(filteredDiscoveryItems().length) })}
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
                            data-ui="provider-discovery-settings-activate"
                            onClick={() => void activateDiscoveredProvider(item)}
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
                            data-ui="provider-discovery-settings-auth"
                            onClick={() => void authenticateDiscoveredProvider(item)}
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
                            disabled={busy()}
                            aria-busy={busy() || undefined}
                            data-ui="provider-discovery-settings-use-model"
                            onClick={() => {
                              if (item.action.kind !== "use_model") return
                              void useDiscoveredModel({
                                providerID: item.providerID,
                                modelID: item.action.defaultModelID,
                                fingerprint: item.fingerprint,
                              })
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
                      const displayStatus = () => customProviderDisplayStatus(row().status, testResults().get(providerID))
                      const effectiveTone = () => displayStatus()?.tone ?? "neutral"
                      const effectiveStatusText = () => displayStatus()?.label ?? ""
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
                                {t("provider.label.api")}: {row().provider.api}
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
                              disabled={authing().has(providerID) || disconnecting().has(providerID)}
                              aria-busy={authing().has(providerID) || undefined}
                              title={t("llm.auth_connect_title")}
                              data-testid={`provider-auth-${providerID}`}
                            >
                              {authing().has(providerID) ? t("common.loading") : authLabel(providerID)}
                            </Button>
                          </Show>
                          <Show when={row().canDisconnect}>
                            <ArmedConfirmButton
                              type="button"
                              variant="outline"
                              size="md"
                              tone="danger"
                              label={t("llm.auth_disconnect_title")}
                              armedDescription={t("llm.auth_disconnect_armed", { name: row().name })}
                              onConfirm={() => void handleDisconnect(providerID)}
                              disabled={disconnecting().has(providerID) || authing().has(providerID)}
                              aria-busy={disconnecting().has(providerID) || undefined}
                              data-testid={`provider-disconnect-${providerID}`}
                              confirmChildren={<span>{t("llm.auth_disconnect")}</span>}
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
                            disabled={testing().has(providerID)}
                            aria-busy={testing().has(providerID) || undefined}
                            title={t("provider.test.button_title")}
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
                            onConfirm={() => void handleDelete(providerID)}
                            disabled={deletingProviders().has(providerID)}
                            aria-busy={deletingProviders().has(providerID) || undefined}
                            data-testid={`provider-delete-${providerID}`}
                            confirmChildren={<span>{t("provider.delete.confirm")}</span>}
                          >
                            {deletingProviders().has(providerID) ? t("common.loading") : t("common.delete")}
                          </ArmedConfirmButton>
                        </div>
                        <div class="provider-row-key">
                          <ApiKeyEditor providerId={providerID} />
                        </div>
                        <Show when={!testResults().get(providerID)?.targetModelID && testResults().get(providerID)}>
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
                          <div class="provider-row-key">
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
                                    onConfirm={() => void handleDisconnect(providerID)}
                                    disabled={disconnecting().has(providerID) || authing().has(providerID)}
                                    aria-busy={disconnecting().has(providerID) || undefined}
                                    data-testid={`provider-disconnect-${providerID}`}
                                    confirmChildren={<span>{t("llm.auth_disconnect")}</span>}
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
