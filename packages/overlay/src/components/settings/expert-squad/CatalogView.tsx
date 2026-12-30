import { formatErrorDetails } from "../../../services/diagnostics"
import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { localeTag, t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Icon } from "../../ui/Icon"
import { SettingsGroup, SettingsPanel } from "../layout"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "../SettingsProjectFolderButton"
import { handleInlineFormEscape } from "../inline-form-escape"
import { type ExpertSquadModel } from "./actions"
import { InstalledList } from "./InstalledList"
import { InstalledDetail } from "./InstalledDetail"
import { catalogDirectoryLabel, catalogIssueLabels } from "./presentation"

export function CatalogView(input: { model: ExpertSquadModel }) {
  const {
    refs,
    detailOpen,
    activeBusy,
    configurationSaving,
    returnToInstalledCatalog,
    catalogDiagnostics,
    catalogDiagnosticsOpen,
    setCatalogDiagnosticsOpen,
    notice,
    noticeTone,
    loading,
    catalogIdentity,
    currentScopeIdentity,
    diagnosticActionBusy,
    diagnosticContinuationFailure,
    marketLoading,
    catalogError,
    actionError,
    setActionError,
    writableScopeAvailable,
    isMarketInstallationBusy,
    isMarketActionBusy,
    scopedCatalog,
    squads,
    diagnosticCount,
    marketFailures,
    recoveryUpdates,
    scopeStatus,
    refreshMarket,
    runDiagnosticAction,
    reloadCatalog,
    updateMarketItem,
    currentScope,
  } = input.model
  const projectFolderPicker = createSettingsProjectFolderPicker({
    directory: () => {
      const scope = currentScope()
      return scope.kind === "project" || scope.kind === "session" ? scope.directory : ""
    },
    projectScopeTrigger: () =>
      refs.installedLayout?.querySelector<HTMLElement>('[data-ui="expert-squad-catalog-filter"]'),
  })
  return (
    <>
      <Show when={notice()}>
        <Feedback tone={noticeTone() === "error" ? "error" : "success"} data-ui="expert-squad-notice">
          {notice()}
        </Feedback>
      </Show>

      <SettingsPanel class="general-panel expert-squad-panel">
        <Show when={scopedCatalog()?.disabled_default_mcp_servers}>
          {(servers) => (
            <SettingsGroup>
              <Feedback tone="warning" title={t("expert_squad.disabled_connections_title")}>
                {t("expert_squad.disabled_connections_body", {
                  names: new Intl.ListFormat(localeTag()).format(servers()),
                })}
              </Feedback>
            </SettingsGroup>
          )}
        </Show>
        <SettingsGroup>
          <Show when={marketFailures()}>
            {(issue) => (
              <Feedback
                tone="error"
                details={issue().details}
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-disabled={marketLoading() || undefined}
                    aria-busy={marketLoading() || undefined}
                    onClick={() => {
                      if (!marketLoading()) void refreshMarket()
                    }}
                  >
                    {t(marketLoading() ? "common.retrying" : "common.retry")}
                  </Button>
                }
              >
                {t(issue().key)}
              </Feedback>
            )}
          </Show>
          <Show when={catalogError()}>
            <Feedback
              tone="error"
              data-ui="expert-squad-catalog-error"
              title={t("expert_squad.catalog_recovery_title")}
              details={t("expert_squad.catalog_failed", {
                directory: catalogDirectoryLabel(),
                error: formatErrorDetails(catalogError()?.error),
              })}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={loading() || undefined}
                  aria-busy={loading() || undefined}
                  onClick={() => {
                    if (!loading()) void reloadCatalog()
                  }}
                >
                  {t(loading() ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t("expert_squad.catalog_unavailable_hint")}
            </Feedback>
          </Show>
          <Show when={!detailOpen() && diagnosticCount() > 0}>
            <Disclosure.Root
              ref={(node) => {
                refs.diagnosticDisclosure = node
              }}
              data-ui="expert-squad-catalog-diagnostics"
              variant="surface"
              size="md"
              open={catalogDiagnosticsOpen()}
              onOpenChange={setCatalogDiagnosticsOpen}
            >
              <Disclosure.Trigger>
                {t("expert_squad.catalog_diagnostics_summary", {
                  count: new Intl.NumberFormat(localeTag()).format(diagnosticCount()),
                })}
              </Disclosure.Trigger>
              <Disclosure.Content>
                <For each={catalogDiagnostics()?.entries}>
                  {(entry, index) =>
                    entry.kind === "issue" ? (
                      <Feedback
                        tone="warning"
                        data-ui="expert-squad-catalog-issue"
                        data-diagnostic-index={index()}
                        tabIndex={-1}
                        title={t(catalogIssueLabels[entry.issue.phase])}
                        details={entry.issue.message}
                      >
                        <code>{entry.issue.location}</code>
                      </Feedback>
                    ) : (
                      <Feedback data-ui="expert-squad-catalog-warning" data-diagnostic-index={index()} tabIndex={-1}>
                        {t("expert_squad.project_override_warning", { id: entry.warning.logical_id })}
                      </Feedback>
                    )
                  }
                </For>
                <Show when={diagnosticContinuationFailure()}>
                  {(failure) => (
                    <Feedback
                      tone="error"
                      title={t("expert_squad.diagnostics_continuation_failed")}
                      details={formatErrorDetails(failure().error)}
                    >
                      {t("expert_squad.diagnostics_continuation_hint")}
                    </Feedback>
                  )}
                </Show>
                <Show when={catalogDiagnostics()?.next_cursor}>
                  <Button
                    ref={(node) => {
                      refs.diagnosticsMoreButton = node
                    }}
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    data-ui="expert-squad-diagnostics-more"
                    aria-disabled={diagnosticActionBusy() || undefined}
                    aria-busy={diagnosticActionBusy() || undefined}
                    onClick={() => void runDiagnosticAction()}
                  >
                    {t(
                      diagnosticContinuationFailure()
                        ? "expert_squad.refresh_catalog"
                        : "expert_squad.load_more_diagnostics",
                    )}
                  </Button>
                </Show>
              </Disclosure.Content>
            </Disclosure.Root>
          </Show>
          <Show when={actionError()}>
            <Feedback
              tone="error"
              data-ui="expert-squad-action-error"
              actions={
                <Button type="button" variant="outline" size="md" tone="neutral" onClick={() => setActionError("")}>
                  {t("common.dismiss")}
                </Button>
              }
            >
              {t("expert_squad.action_failed", {
                directory: catalogDirectoryLabel(),
                error: actionError(),
              })}
            </Feedback>
          </Show>

          <Show
            when={!loading() || (catalogIdentity() === currentScopeIdentity() && squads().length > 0)}
            fallback={<div class="loading-hint">{t("expert_squad.loading")}</div>}
          >
            <Show when={scopeStatus()}>
              {(status) => (
                <div class="expert-squad-recovery" data-ui="expert-squad-scope-state" data-status={status().status}>
                  <Icon name="info-circle" size="medium" />
                  <div class="expert-squad-recovery-content">
                    <span class="expert-squad-recovery-title">{status().title}</span>
                    <span class="expert-squad-recovery-body">{status().body}</span>
                    <Show when={currentScope().kind === "unavailable"}>
                      <div>
                        <SettingsProjectFolderButton picker={projectFolderPicker} primary />
                      </div>
                    </Show>
                  </div>
                </div>
              )}
            </Show>
            <Show when={!scopeStatus() && catalogError() && (marketLoading() || recoveryUpdates().length > 0)}>
              <div class="expert-squad-recovery" data-ui="expert-squad-catalog-recovery" data-status="failed">
                <Icon name="folder-open" size="medium" />
                <div class="expert-squad-recovery-content">
                  <span class="expert-squad-recovery-title">{t("expert_squad.catalog_recovery_title")}</span>
                  <span class="expert-squad-recovery-body">{t("expert_squad.catalog_recovery_body")}</span>
                  <Show when={marketLoading()}>
                    <span class="expert-squad-recovery-body">{t("expert_squad.loading")}</span>
                  </Show>
                  <For each={recoveryUpdates()}>
                    {({ item, installation }) => (
                      <Button
                        type="button"
                        variant="outline"
                        size="md"
                        tone="neutral"
                        data-ui="expert-squad-catalog-update"
                        data-market-id={item.id}
                        disabled={!writableScopeAvailable()}
                        aria-disabled={isMarketInstallationBusy(item.id, installation.installation_scope) || undefined}
                        aria-busy={
                          isMarketActionBusy(`update-market:${item.id}:${installation.installation_scope}`) || undefined
                        }
                        data-installation-scope={installation.installation_scope}
                        onClick={() => {
                          if (!isMarketInstallationBusy(item.id, installation.installation_scope)) {
                            void updateMarketItem(item, installation)
                          }
                        }}
                      >
                        {isMarketActionBusy(`update-market:${item.id}:${installation.installation_scope}`)
                          ? t("expert_squad.updating")
                          : t("expert_squad.catalog_update_candidate", {
                              id: item.id,
                              installed: installation.installed_version ?? t("expert_squad.version_unknown"),
                              available: item.version,
                            })}
                      </Button>
                    )}
                  </For>
                </div>
              </div>
            </Show>
            <Show when={!scopeStatus() && !catalogError() && squads().length === 0}>
              <div class="empty-hint">{t("expert_squad.none")}</div>
            </Show>
            <Show when={!scopeStatus() && squads().length > 0}>
              <div
                ref={(node) => {
                  refs.installedLayout = node
                }}
                class="expert-squad-layout"
                data-ui="expert-squad-panel"
                onKeyDown={(event) => {
                  if (detailOpen()) {
                    handleInlineFormEscape(
                      event,
                      returnToInstalledCatalog,
                      Boolean(activeBusy() || configurationSaving()),
                    )
                  }
                }}
              >
                <InstalledList model={input.model} />
                <InstalledDetail model={input.model} />
              </div>
            </Show>
          </Show>
        </SettingsGroup>
      </SettingsPanel>
    </>
  )
}
