import { Show } from "solid-js"
import { formatNumber, t } from "../../../utils/i18n"
import { appStore } from "../../../store/app"
import { activeDirectory } from "../../../services/workspace"
import { workLedgerProject } from "../../../services/work-ledger"
import { providerApiKeyConfigured } from "../../../services/llm"
import { Icon } from "../../ui/Icon"
import { Button } from "../../ui/Button"
import { DropdownMenu } from "../../ui/DropdownMenu"
import { SearchField } from "../../ui/SearchField"
import { SettingsProjectScope } from "../SettingsProjectScope"
import {
  currentDiscoveryReport, isDiscoveryScanning, scanLocalProviders,
} from "../../../services/provider-discovery"
import { type ProvidersController } from "./model"
import { type createProviderViewModel, RefreshTimestamp } from "./provider-view-model"

export function ProviderCommand(props: { controller: ProvidersController; view: ReturnType<typeof createProviderViewModel> }) {
  const { canBrowseProviders, searchKeyboardHintID, providerNavigation } = props.view
  const {
    refs, saving, refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
    providerSearch, setProviderSearch, setExpandedCatalogProviderID, handleRefreshCatalog, handleRefreshModels,
    startAdd, totalProviderCount, visibleProviderCount, hasProviderSearch, configuredProviderCount,
    catalogProviderCount, catalogAvailable, configuredUnavailable,
  } = props.controller
  return (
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
              if (!isDiscoveryScanning()) {
                void scanLocalProviders({ refresh: true, reportFailure: true, directory: activeDirectory().trim() })
              }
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
  )
}
