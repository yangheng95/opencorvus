import { squadSelectionKey } from "../../../services/expert-squad-selection"
import { formatErrorDetails } from "../../../services/diagnostics"
import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Badge } from "../../ui/Badge"
import { Icon } from "../../ui/Icon"
import { SettingsRow, SettingsSurface } from "../layout"
import { type ExpertSquadModel } from "./actions"
import { type CatalogFilter } from "./model"
import { sourceLabel, catalogFilterLabel } from "./presentation"

export function InstalledList(input: { model: ExpertSquadModel }) {
  const {
    refs,
    detailOpen,
    installationPageBusy,
    installationPageFailure,
    installationPageActionLabel,
    catalogFilter,
    setCatalogFilter,
    installedNavigation,
    openInstalledDetail,
    effectiveActiveID,
    isEffectiveInstallation,
    filteredSquads,
    canContinueInstallations,
    filteredCatalogEmptyMessage,
    runInstallationContinuationAction,
  } = input.model
  return (
    <Show when={!detailOpen()}>
      <div class="expert-squad-list-toolbar expert-squad-catalog-toolbar">
        <div class="expert-squad-filter-list" role="toolbar" aria-label={t("expert_squad.catalog_filter_label")}>
          <For each={["all", "active", "package", "built_in"] as CatalogFilter[]}>
            {(filter) => (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="expert-squad-filter-chip"
                data-selected={catalogFilter() === filter ? "true" : undefined}
                data-ui="expert-squad-catalog-filter"
                data-filter={filter}
                aria-pressed={catalogFilter() === filter}
                onClick={() => setCatalogFilter(filter)}
              >
                {catalogFilterLabel(filter)}
              </Button>
            )}
          </For>
        </div>
        <Show when={filteredSquads().length > 1}>
          <p class="settings-search-keyboard-hint">{t("expert_squad.catalog_keyboard_hint")}</p>
        </Show>
      </div>
      <Show when={filteredSquads().length > 0} fallback={<div class="empty-hint">{filteredCatalogEmptyMessage()}</div>}>
        <SettingsSurface class="expert-squad-list" data-ui="expert-squad-list">
          <For each={filteredSquads()}>
            {(squad) => {
              const selectionKey = squadSelectionKey(squad)
              const activeEffective = () => effectiveActiveID() === squad.id && isEffectiveInstallation(squad)
              return (
                <SettingsRow
                  as="button"
                  align="center"
                  interactive
                  class="expert-squad-master-row expert-squad-installed-row"
                  data-active={activeEffective() ? "true" : undefined}
                  leading={
                    <Icon
                      name={
                        squad.system_role === "expert_squad_generator" ? "config-expert-squad-install" : "expert-squad"
                      }
                      size="medium"
                    />
                  }
                  title={squad.name}
                  meta={
                    squad.source.kind === "installed_package" ? (
                      <>
                        <span>{sourceLabel(squad)}</span>
                        <code>
                          {squad.source.namespace}/{squad.id}
                        </code>
                      </>
                    ) : undefined
                  }
                  actions={
                    <>
                      <Show when={squad.system_role === "expert_squad_generator"}>
                        <Badge tone="accent">{t("expert_squad.system_generator")}</Badge>
                      </Show>
                      <Show when={activeEffective()}>
                        <Badge tone="ok">{t("expert_squad.effective_active")}</Badge>
                      </Show>
                      <Icon name="chevron" />
                    </>
                  }
                  data-ui="expert-squad-select"
                  data-squad-id={squad.id}
                  data-squad-selection-key={selectionKey}
                  aria-keyshortcuts={filteredSquads().length > 1 ? "ArrowUp ArrowDown PageUp PageDown" : undefined}
                  onKeyDown={installedNavigation.handleResultKeyDown}
                  onClick={() => openInstalledDetail(selectionKey)}
                />
              )
            }}
          </For>
        </SettingsSurface>
      </Show>
      <Show when={canContinueInstallations()}>
        <div
          ref={(node) => {
            refs.installationsFooter = node
          }}
          class="expert-squad-installation-footer"
        >
          <Button
            ref={(node) => {
              refs.installationsMoreButton = node
            }}
            type="button"
            variant="outline"
            size="md"
            tone="neutral"
            aria-disabled={installationPageBusy() || undefined}
            aria-busy={installationPageBusy() || undefined}
            onClick={() => void runInstallationContinuationAction()}
          >
            {installationPageActionLabel()}
          </Button>
          <Show when={installationPageFailure()}>
            {(failure) => (
              <Feedback tone="error" details={formatErrorDetails(failure().error)}>
                {t(
                  failure().action === "refresh"
                    ? "expert_squad.installation_page_refresh_needed"
                    : "expert_squad.installation_page_failed",
                )}
              </Feedback>
            )}
          </Show>
        </div>
      </Show>
    </Show>
  )
}
