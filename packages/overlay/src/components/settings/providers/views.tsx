import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { formatNumber, t, tc } from "../../../utils/i18n"
import { isFormSubmitShortcut } from "../../../utils/keyboard"
import { appStore } from "../../../store/app"
import { PROVIDER_ENCODINGS, validateProviderFormApi } from "../../../services/provider-form"
import { activeDirectory } from "../../../services/workspace"
import { workLedgerProject } from "../../../services/work-ledger"
import { GOOGLE_AI_PLAN, providerApiKeyConfigured, providerConnected, providerLabel } from "../../../services/llm"
import { Icon } from "../../ui/Icon"
import { AutoGrowTextarea } from "../../ui/AutoGrowTextarea"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Checkbox } from "../../ui/Checkbox"
import { ArmedConfirmButton } from "../../ui/ArmedConfirmButton"
import { DropdownMenu } from "../../ui/DropdownMenu"
import { Disclosure } from "../../ui/Disclosure"
import { SearchField } from "../../ui/SearchField"
import { SelectField } from "../../ui/SelectField"
import { TextField } from "../../ui/TextField"
import { SettingsProjectScope } from "../SettingsProjectScope"
import { SettingsDetailSection, SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "../layout"
import { handleInlineFormEscape } from "../inline-form-escape"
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
  providerStatusTone, type ProvidersController,
  discoveryBadgeTone, discoveryStatusText, discoveryModelCountText,
} from "./model"
import { createProviderViewModel, RefreshTimestamp, ProviderMessages, ProviderMark, ConnectionFeedback } from "./provider-view-model"

function TransportFields(props: { controller: ProvidersController }) {
  const { saving, transport, transportError, edit } = props.controller
  const automatic = () => ({ value: "auto", label: t("provider.form.transport.auto") })
  return (
    <>
      <div class="provider-transport-grid">
        <For each={["headerTimeout", "chunkTimeout"] as const}>
          {(key) => {
            const label = () => t(`provider.form.transport.${key}`)
            const disabled = () => transport()[key] === false
            return (
              <div class="provider-timeout-field">
                <TextField.Root as="label" invalid={transportError() === key}>
                  <TextField.Label>{label()}</TextField.Label>
                  <TextField.Input
                    disabled={saving() || disabled()}
                    inputmode="numeric"
                    spellcheck={false}
                    autocomplete="off"
                    placeholder={t(disabled() ? "provider.form.transport.off" : "provider.form.transport.auto")}
                    value={transport()[key] || ""}
                    onInput={(event) => edit.transport(key, event.currentTarget.value)}
                  />
                </TextField.Root>
                <Checkbox
                  disabled={saving()}
                  checked={disabled()}
                  aria-label={t("provider.form.transport.disable_named", { name: label() })}
                  onChange={(checked) => edit.transport(key, checked ? false : "")}
                >
                  {t("provider.form.transport.disable")}
                </Checkbox>
              </div>
            )
          }}
        </For>
        <TextField.Root>
          <TextField.Label>{t("provider.form.transport.encoding")}</TextField.Label>
          <SelectField
            disabled={saving()}
            ariaLabel={t("provider.form.transport.encoding")}
            value={transport().encoding || "auto"}
            options={[automatic(), ...PROVIDER_ENCODINGS.map((value) => ({ value, label: t(`provider.form.encoding.${value}`) }))]}
            onChange={(value) => edit.transport("encoding", PROVIDER_ENCODINGS.find((item) => item === value) ?? "")}
          />
        </TextField.Root>
        <TextField.Root>
          <TextField.Label>{t("provider.form.transport.multipart")}</TextField.Label>
          <SelectField
            disabled={saving()}
            ariaLabel={t("provider.form.transport.multipart")}
            value={transport().supportsMultiPartToolContent || "auto"}
            options={[
              automatic(),
              { value: "true", label: t("provider.form.transport.on") },
              { value: "false", label: t("provider.form.transport.off") },
            ]}
            onChange={(value) => edit.transport("supportsMultiPartToolContent",
              value === "true" || value === "false" ? value : "")}
          />
        </TextField.Root>
      </div>
      <For each={["headers", "body"] as const}>
        {(key) => (
          <TextField.Root as="label" invalid={transportError() === key}>
            <TextField.Label>{t(`provider.form.transport.${key}`)}</TextField.Label>
            <AutoGrowTextarea
              class="provider-models-textarea"
              disabled={saving()}
              spellcheck={false}
              autocomplete="off"
              rows={2}
              placeholder={t(`provider.form.transport.${key}_placeholder`)}
              value={transport()[key]}
              onInput={(event) => edit.transport(key, event.currentTarget.value)}
            />
          </TextField.Root>
        )}
      </For>
    </>
  )
}

export function ProvidersView(props: { controller: ProvidersController }) {
  const controller = props.controller
  const {
    elements, modelsLabelID, ProtocolSelect, ApiKeyEditor, canBrowseProviders, searchKeyboardHintID,
    providerNavigation,
  } = createProviderViewModel(controller)
  const {
    refs, saving, editing, showAdd, testing, testResults, authing, disconnecting, deletingProviders, formError,
    refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt, providerRefreshError,
    modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID, setExpandedCatalogProviderID,
    discoveringModels, discoveredModelCount, loadingProviderInfo, providerInfoRetry, providerInfoBusy,
    providerInfoIssues, providerInfoFeedbackVisible, providerScope, handleRefreshCatalog, retryProviderInfo,
    handleRefreshModels, handleTest, handleAuth, handleDisconnect, formId, formName, formApi, formEnvKey,
    formApiKey, formModels, modelIDs, modelLimits, modelLimitError, edit, formApiValidation, apiErrorKey, apiInvalid,
    formDirty, transportError, startAdd, startEdit, formProviderId,
    handleDiscoverModels, handleSave, apiKeyPlaceholder, handleDelete, closeProviderForm, providerEntries,
    catalogEntries, filteredDiscoveryItems, totalProviderCount, visibleProviderCount, hasProviderSearch,
    configuredProviderCount, catalogProviderCount, catalogAvailable, configuredUnavailable,
  } = controller
  const authLabel = (id: string) => id === GOOGLE_AI_PLAN
    ? t(providerConnected(id) ? "provider.google_ai_plan.reconnect" : "provider.google_ai_plan.connect")
    : t("llm.auth_connect")
  const canSubmitProviderForm = () =>
    !saving() &&
    Boolean(formProviderId()) &&
    formApiValidation().ok &&
    !transportError() &&
    !modelLimitError() &&
    (!editing() || formDirty())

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
                onClick={() => void scanLocalProviders({ refresh: true })}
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
                        <ProviderMark id={item.providerID} name={item.providerName} tone={discoveryBadgeTone(item.status)} />
                        <div class="provider-row-copy">
                          <div class="provider-row-title-line">
                            <strong class="provider-row-title">
                              {item.providerID === GOOGLE_AI_PLAN ? providerLabel(item.providerID) : item.providerName}
                            </strong>
                            <span class="provider-row-id">{item.providerID}</span>
                            <Badge class="provider-auth-status" size="sm" tone={discoveryBadgeTone(item.status)}>
                              {discoveryStatusText(item.status)}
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
                    {(row) => (
                      <SettingsRow
                        class="provider-settings-row provider-custom-row"
                        data-testid={`provider-custom-row-${providerID}`}
                        customContent
                        interactive
                      >
                        <div class="provider-row-main">
                          <ProviderMark id={providerID} name={row().name} tone={providerStatusTone(row().status?.tone)} />
                          <div class="provider-row-copy">
                            <div class="provider-row-title-line">
                              <strong class="provider-row-title">{row().name}</strong>
                              <span class="provider-row-id">{providerID}</span>
                              <Show when={row().status}>
                                {(s) => (
                                  <Badge class="provider-auth-status" size="sm" tone={providerStatusTone(s().tone)}>
                                    {row().statusText}
                                  </Badge>
                                )}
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
                    )}
                  </Show>
                )}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>

        {/* ── Add / Edit Form ── */}
        <Show when={showAdd()}>
          <div
            class="provider-add-card"
            ref={(element) => { refs.providerForm = element }}
            aria-busy={saving() || undefined}
            onKeyDown={(event) => {
              if (handleInlineFormEscape(event, () => closeProviderForm(true), saving())) return
              const target = event.target
              if (target instanceof HTMLTextAreaElement) {
                if (isFormSubmitShortcut(event, true)) {
                  event.preventDefault()
                  if (canSubmitProviderForm()) void handleSave()
                }
                return
              }
              if (target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "radio") {
                if (isFormSubmitShortcut(event, false)) {
                  event.preventDefault()
                  if (canSubmitProviderForm()) void handleSave()
                }
              }
            }}
          >
            <h4 class="provider-add-title oc-section-heading">
              {editing() ? t("provider.form.edit_title", { id: editing() ?? "" }) : t("provider.form.add_title")}
            </h4>

            <TextField.Root as="label" invalid={apiInvalid()}>
              <TextField.Label>{t("provider.form.api_label")}</TextField.Label>
              <TextField.Input
                disabled={saving()}
                ref={(element) => { refs.providerFormApiInput = element }}
                type="url"
                spellcheck={false}
                autocomplete="off"
                data-ui="provider-form-api"
                required={formApiValidation().changed}
                placeholder={t("provider.form.api_placeholder", { value: "https://my-gateway.com/v1" })}
                value={formApi()}
                onInput={(e) => edit.api(e.currentTarget.value)}
              />
              <Show when={apiErrorKey()}>
                {(key) => <TextField.ErrorMessage role="alert">{t(key())}</TextField.ErrorMessage>}
              </Show>
            </TextField.Root>

            <TextField.Root>
              <TextField.Label>{t("provider.form.protocol_label")}</TextField.Label>
              <ProtocolSelect />
            </TextField.Root>

            <Show when={formProviderId() !== GOOGLE_AI_PLAN} fallback={
              <TextField.Description>{t("provider.google_ai_plan.hint")}</TextField.Description>
            }>
              <TextField.Root as="label">
                <TextField.Label>{t("provider.api_key.label")}</TextField.Label>
                <TextField.Input
                  disabled={saving()}
                  type="password"
                  spellcheck={false}
                  autocomplete="off"
                  data-ui="provider-form-api-key"
                  placeholder={apiKeyPlaceholder(editing() ?? undefined)}
                  value={formApiKey()}
                  onInput={(e) => edit.apiKey(e.currentTarget.value)}
                />
              </TextField.Root>
            </Show>

            <Disclosure.Root class="provider-advanced-fields" variant="surface">
              <Disclosure.Trigger class="provider-advanced-summary">
                <span>{t("provider.form.advanced")}</span>
                <span class="provider-advanced-derived">
                  {t("provider.form.advanced_id", { id: formProviderId() || t("provider.form.advanced_id_pending") })}
                </span>
              </Disclosure.Trigger>

              <Disclosure.Content class="provider-advanced-grid">
                <Show when={!editing()}>
                  <TextField.Root as="label">
                    <TextField.Label>{t("provider.form.id_label")}</TextField.Label>
                    <TextField.Input
                      disabled={saving()}
                      type="text"
                      spellcheck={false}
                      autocomplete="off"
                      data-ui="provider-form-id"
                      placeholder={t("provider.form.id_placeholder", { value: "opentoken" })}
                      value={formId()}
                      onInput={(e) => edit.id(e.currentTarget.value)}
                    />
                  </TextField.Root>
                </Show>

                <TextField.Root as="label">
                  <TextField.Label>{t("provider.form.name_label")}</TextField.Label>
                  <TextField.Input
                    disabled={saving()}
                    type="text"
                    autocomplete="off"
                    data-ui="provider-form-name"
                    placeholder={t("provider.form.name_placeholder", { value: "OpenToken CN2" })}
                    value={formName()}
                    onInput={(e) => edit.name(e.currentTarget.value)}
                  />
                </TextField.Root>

                <TextField.Root as="label">
                  <TextField.Label>{t("provider.form.env_label")}</TextField.Label>
                  <TextField.Input
                    disabled={saving()}
                    type="text"
                    spellcheck={false}
                    autocomplete="off"
                    data-ui="provider-form-env"
                    placeholder={t("provider.form.env_placeholder", { value: "OPENTOKEN_API_KEY" })}
                    value={formEnvKey()}
                    onInput={(e) => edit.envKey(e.currentTarget.value)}
                  />
                </TextField.Root>
                <TransportFields controller={controller} />
              </Disclosure.Content>
            </Disclosure.Root>
            <Show when={transportError()}>
              {(field) => <Feedback tone="error">{t(`provider.form.transport.invalid.${field()}`)}</Feedback>}
            </Show>

            <TextField.Root>
              <div class="provider-model-field-head">
                <TextField.Label id={modelsLabelID}>{t("provider.form.models_label")}</TextField.Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  onClick={() => void handleDiscoverModels()}
                  disabled={saving() || discoveringModels() || !validateProviderFormApi(formApi()).ok}
                  aria-busy={discoveringModels() || undefined}
                  data-testid="provider-discover-models"
                >
                  <Icon name="refresh" />
                  {discoveringModels() ? t("provider.form.discover.running") : t("provider.form.discover.button")}
                </Button>
              </div>
              <TextField.Description class="provider-form-hint">{t("provider.form.models_hint")}</TextField.Description>
              <AutoGrowTextarea
                disabled={saving()}
                class="provider-models-textarea"
                aria-labelledby={modelsLabelID}
                rows={2}
                spellcheck={false}
                autocomplete="off"
                data-ui="provider-form-models"
                placeholder={t("provider.form.models_placeholder")}
                value={formModels()}
                onInput={(e) => edit.models(e.currentTarget.value)}
              />
            </TextField.Root>

            <Show when={discoveredModelCount() !== null}>
              <Feedback tone="success">{tc("provider.form.discover.success", discoveredModelCount()!)}</Feedback>
            </Show>

            <Show when={modelIDs().length}>
              <p class="provider-form-hint">{t("provider.form.model_test_hint")}</p>
              <div class="provider-model-list" role="group" aria-label={t("provider.form.model_protocols")}>
                <For each={modelIDs()}>
                  {(id) => {
                    const limits = () => modelLimits().get(id) ?? { context: "", output: "" }
                    const limitErr = () => modelLimitError()
                    return (
                      <div class="provider-model-row" data-testid={`provider-model-row-${id}`}>
                        <span class="provider-model-id" title={id}>{id}</span>
                        <ProtocolSelect modelID={id} />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          disabled={saving() || !controller.canTestModel(id) || testing().has(editing())}
                          aria-busy={testing().get(editing()) === id || undefined}
                          title={t(controller.canTestModel(id) ? "provider.test.button_title" : "provider.form.save_before_test")}
                          aria-label={t("provider.form.model_test", { id })}
                          onClick={() => void handleTest(editing(), id)}
                        >
                          {t(testing().get(editing()) === id ? "provider.test.testing" : "provider.test.button")}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          disabled={saving()}
                          aria-label={t("provider.form.model_remove", { id })}
                          title={t("provider.form.model_remove", { id })}
                          onClick={() => edit.models(modelIDs().filter((item) => item !== id).join("\n"))}
                        >
                          <Icon name="close" size="compact" />
                        </Button>
                        <div class="provider-model-limits">
                          <TextField.Root
                            as="label"
                            class="provider-model-limit-field"
                            invalid={limitErr()?.modelID === id && limitErr()?.field === "context"}
                          >
                            <TextField.Label>{t("provider.form.model_limits_context")}</TextField.Label>
                            <TextField.Input
                              disabled={saving()}
                              inputmode="numeric"
                              spellcheck={false}
                              autocomplete="off"
                              aria-label={t("provider.form.model_limits_context_aria", { id })}
                              placeholder={t("provider.form.model_limits_context_placeholder")}
                              value={limits().context}
                              data-testid={`provider-model-context-${id}`}
                              onInput={(event) => edit.modelLimit(id, "context", event.currentTarget.value)}
                            />
                          </TextField.Root>
                          <TextField.Root
                            as="label"
                            class="provider-model-limit-field"
                            invalid={limitErr()?.modelID === id && limitErr()?.field === "output"}
                          >
                            <TextField.Label>{t("provider.form.model_limits_output")}</TextField.Label>
                            <TextField.Input
                              disabled={saving()}
                              inputmode="numeric"
                              spellcheck={false}
                              autocomplete="off"
                              aria-label={t("provider.form.model_limits_output_aria", { id })}
                              placeholder={t("provider.form.model_limits_output_placeholder")}
                              value={limits().output}
                              data-testid={`provider-model-output-${id}`}
                              onInput={(event) => edit.modelLimit(id, "output", event.currentTarget.value)}
                            />
                          </TextField.Root>
                        </div>
                        <Show when={testResults().get(editing())?.targetModelID === id && testResults().get(editing())}>
                          {(result) => <ConnectionFeedback observation={result()} />}
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </div>
            </Show>

            <Show when={modelLimitError()}>
              {(err) => (
                <Feedback tone="error">
                  {t(`provider.form.model_limits_invalid.${err().field}`, { id: err().modelID })}
                </Feedback>
              )}
            </Show>

            <Show when={formError()}>{(messages) => <ProviderMessages messages={messages()} />}</Show>

            <div class="dialog-actions compact provider-form-actions">
              <Button type="button" variant="outline" size="md" tone="neutral" disabled={saving()} onClick={() => closeProviderForm(true)}>
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="solid"
                size="md"
                tone="accent"
                data-ui="provider-form-submit"
                onClick={handleSave}
                disabled={!canSubmitProviderForm()}
                aria-busy={saving() || undefined}
              >
                {saving() ? t("common.saving") : editing() ? t("provider.form.update") : t("provider.form.add")}
              </Button>
            </div>
          </div>
        </Show>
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
