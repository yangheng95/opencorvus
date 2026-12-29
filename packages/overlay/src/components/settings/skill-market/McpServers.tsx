import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { t, tc } from "../../../utils/i18n"
import { formatErrorDetails } from "../../../services/diagnostics"
import {
  externalMcpScanError, ecosystemDisplayLabel, isExternalMcpScanning, isExternalMcpTargetBusy, scanExternalMcp,
} from "../../../services/external-mcp-discovery"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import {
  mcpConnectionStatusOrDisabledLabel, mcpConnectionStatusOrDisabledTone,
} from "../../../utils/settings-status-labels"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Icon } from "../../ui/Icon"
import { SettingsDetailSection, SettingsGroup, SettingsRow } from "../layout"
import { SettingsProjectFolderButton } from "../SettingsProjectFolderButton"
import { SettingsProjectScope } from "../SettingsProjectScope"
import { type McpModel } from "./mcp-controller"
import {
  formatMcpConnectionError, mcpActionLabels, mcpConnectionAction, externalMcpStatusBadgeTone, runPanelAction,
} from "./presentation"
import { McpConnectionForm } from "./McpConnectionForm"

export function McpServers(input: { model: McpModel }) {
  const {
    props, refs, marketNumber, loading, selectedDirectory, mcpPanelActive, showAddMcp, mcpStatusCurrent,
    mcpEntries, mcpDiscovery, expandedMcpToolServers, toggleMcpToolsExpanded, canBrowseMcpActions,
    mcpConnectionNavigation, mcpReadFailure, externalMcpItems, actionableExternalMcpItems,
    handleImportDiscoveredMcp, handleDeleteAllMcp, handleDeleteSingleMcp, handleEditMcp, handleMcpConnection,
    handleMcpAuthorization, mcpProjectPicker, mcpAddFormID, mcpForm, toggleMcpAddForm,
  } = input.model
  const editing = () => mcpForm().editingOriginalName !== undefined
  const formLabel = () => editing()
    ? `${t("common.edit")} · ${displayMcpName(mcpForm().editingOriginalName!)}`
    : t("mcp.add_action")
  const discoveryFailure = () => {
    const discovery = mcpDiscovery()
    return discovery?.status === "failed" ? discovery : undefined
  }
  return (
    <Show
      when={mcpPanelActive() && selectedDirectory()}
      fallback={
        <Show when={mcpPanelActive()}>
          <Feedback
            tone="info"
            title={t("mcp.project_required_title")}
            actions={<SettingsProjectFolderButton picker={mcpProjectPicker} primary />}
          >
            {t("mcp.project_required_body")}
          </Feedback>
        </Show>
      }
    >
      <>
        <Show when={selectedDirectory()} keyed>
          {(directory) => (
            <SettingsProjectScope
              class="mcp-project-scope"
              directory={directory}
              triggerRef={(element) => (refs.mcpProjectScopeTrigger = element)}
            />
          )}
        </Show>
        <SettingsGroup
          class="extension-settings-group"
          title={t("mcp.resource_management_title")}
          description={
            <>
              <div>{t("mcp.resource_management_intro")}</div>
              <Show when={props.onOpenMcpAssignment}>
                {(openAssignment) => (
                  <div class="s-toolbar mcp-assignment-navigation">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      onClick={() => openAssignment()("chat")}
                    >
                      {t("mcp.open_product_assignment", { product: t("chat.composer_mode_code") })}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      onClick={() => openAssignment()("work")}
                    >
                      {t("mcp.open_product_assignment", { product: t("settings.section.work") })}
                    </Button>
                  </div>
                )}
              </Show>
            </>
          }
        contentInset
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="mcp-scan-external"
              title={t("mcp.discovery.scan_title")}
              aria-label={t("mcp.discovery.scan_title")}
              aria-disabled={isExternalMcpScanning() || undefined}
              aria-busy={isExternalMcpScanning() || undefined}
              onClick={() => {
                if (!isExternalMcpScanning()) void scanExternalMcp({ refresh: true, directory: selectedDirectory() })
              }}
            >
              <Icon name={isExternalMcpScanning() ? "loading" : "inspect"} />
              <span class="tool-panel-action-label">
                {t(isExternalMcpScanning() ? "mcp.discovery.scanning" : "mcp.discovery.scan_button")}
              </span>
            </Button>
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              data-ui="tool-panel-action"
              title={formLabel()}
              aria-label={formLabel()}
              aria-expanded={showAddMcp()}
              aria-controls={showAddMcp() ? mcpAddFormID : undefined}
              aria-disabled={loading() || undefined}
              aria-busy={loading() || undefined}
              ref={(node) => {
                refs.mcpAddTrigger = node
              }}
              onClick={() => runPanelAction(formLabel(), toggleMcpAddForm)}
            >
              <Icon name={editing() ? "edit" : "plus"} />
              <span class="tool-panel-action-label">{formLabel()}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="danger"
              data-ui="tool-panel-action"
              title={t("mcp.delete_all")}
              aria-label={t("mcp.delete_all")}
              aria-disabled={loading() || mcpEntries().length === 0 || undefined}
              aria-busy={loading() || undefined}
              onClick={(event) => void handleDeleteAllMcp(event.currentTarget)}
            >
              <Icon name="cancel" />
              <span class="tool-panel-action-label">{t("mcp.delete_all")}</span>
            </Button>
          </>
        }
      >
        <div class="extension-settings-body">
          {/* One project-owned draft for adding or editing a connection. */}
          <Show when={showAddMcp()}>
            <McpConnectionForm model={input.model} editing={editing} formLabel={formLabel} />
          </Show>
          <Show when={externalMcpScanError()}>
            {(issue) => (
              <Feedback tone="error" details={issue()}>
                {t("mcp.discovery.scan_failed")}
              </Feedback>
            )}
          </Show>
          <Show when={externalMcpItems().length > 0}>
            <SettingsDetailSection
              class="extension-list mcp-external-discovery-section"
              data-ui="mcp-external-discovery-section"
              title={t("mcp.discovery.section_title")}
              description={t("mcp.discovery.section_description", { count: marketNumber(externalMcpItems().length) })}
              actions={
                <Show
                  when={actionableExternalMcpItems().length > 1}
                  fallback={<Badge tone="neutral">{marketNumber(externalMcpItems().length)}</Badge>}
                >
                  <Button
                    type="button"
                    variant="solid"
                    size="sm"
                    tone="accent"
                    data-ui="mcp-discovery-import-all"
                    aria-disabled={isExternalMcpTargetBusy() || undefined}
                    aria-busy={isExternalMcpTargetBusy() || undefined}
                    onClick={() => {
                      if (!isExternalMcpTargetBusy()) void handleImportDiscoveredMcp(actionableExternalMcpItems())
                    }}
                  >
                    <Icon name={isExternalMcpTargetBusy() ? "loading" : "plus"} size="compact" />
                    {isExternalMcpTargetBusy()
                      ? t("discovery.mcp.action_importing")
                      : t("mcp.discovery.import_all", { count: marketNumber(actionableExternalMcpItems().length) })}
                  </Button>
                </Show>
              }
            >
              <div class="mcp-external-discovery-list" data-ui="mcp-external-discovery-list">
                <For each={externalMcpItems()}>
                  {(item) => {
                    const busy = () => isExternalMcpTargetBusy(item.id)
                    const actionable = () => item.status === "importable" || item.status === "name_conflict"
                    return (
                      <SettingsRow
                        class="extension-settings-row mcp-external-discovery-row"
                        data-ui="mcp-external-discovery-row"
                        data-discovery-status={item.status}
                        data-ecosystem={item.ecosystem}
                        title={
                          <span class="mcp-discovery-title-line">
                            <span class="mcp-connection-name">{item.name}</span>
                            <Badge size="sm" tone="neutral">
                              {ecosystemDisplayLabel(item.ecosystem)}
                            </Badge>
                            <Badge size="sm" tone="muted">
                              {t(
                                item.sourceScope === "project"
                                  ? "mcp.discovery.scope_project"
                                  : "mcp.discovery.scope_global",
                              )}
                            </Badge>
                          </span>
                        }
                        desc={
                          <div class="mcp-discovery-desc-stack">
                            <code class="skill-market-code">{item.summary}</code>
                            <Show when={item.status === "native_equivalent" && item.nativeEquivalent}>
                              <span class="mcp-discovery-native-note">
                                {t("mcp.discovery.native_covered_by", { target: item.nativeEquivalent!.title })}
                              </span>
                            </Show>
                            <Show when={item.missingEnvVars.length > 0}>
                              <span class="mcp-discovery-env-note">
                                {t("mcp.discovery.missing_env_vars", { vars: item.missingEnvVars.join(", ") })}
                              </span>
                            </Show>
                            <Show when={item.missingEnvVars.length === 0 && item.envVarNames.length > 0}>
                              <span class="mcp-discovery-env-note">
                                {t("mcp.discovery.env_vars", { vars: item.envVarNames.join(", ") })}
                              </span>
                            </Show>
                          </div>
                        }
                        meta={<small>{item.sourceLabel}</small>}
                        actions={
                          <div class="extension-settings-actions">
                            <Badge tone={externalMcpStatusBadgeTone(item.status)}>
                              {t(`mcp.discovery.status.${item.status}`)}
                            </Badge>
                            <Show when={actionable()}>
                              <Button
                                type="button"
                                variant={item.status === "importable" ? "solid" : "outline"}
                                size="sm"
                                tone={item.status === "importable" ? "accent" : "neutral"}
                                aria-disabled={busy() || undefined}
                                aria-busy={busy() || undefined}
                                data-ui="mcp-discovery-import-item"
                                onClick={() => {
                                  if (!busy()) void handleImportDiscoveredMcp([item])
                                }}
                              >
                                <Icon name={busy() ? "loading" : "plus"} size="compact" />
                                {busy()
                                  ? t("discovery.mcp.action_importing")
                                  : item.status === "name_conflict"
                                    ? t("mcp.discovery.import_as_alias", { name: item.suggestedTargetName })
                                    : t("mcp.discovery.import_one")}
                              </Button>
                            </Show>
                          </div>
                        }
                      />
                    )
                  }}
                </For>
              </div>
            </SettingsDetailSection>
          </Show>
          <SettingsDetailSection
            class="extension-list"
            title={
              <span
                ref={(node) => {
                  refs.mcpStatusHeading = node
                }}
                tabIndex={-1}
              >
                {t("mcp.configured_status")}
              </span>
            }
            description={
              <>
                {t("mcp.configured_status_help")}
                <Show when={canBrowseMcpActions()}>
                  <p class="settings-search-keyboard-hint">{t("mcp.connection_keyboard_hint")}</p>
                </Show>
              </>
            }
            actions={
              <Show
                when={loading()}
                fallback={
                  <Show when={mcpStatusCurrent()}>
                    <Badge tone="neutral">{marketNumber(mcpEntries().length)}</Badge>
                  </Show>
                }
              >
                <Badge tone="neutral">{t("common.loading")}</Badge>
              </Show>
            }
          >
            <Show when={mcpReadFailure()}>
              {(failure) => (
                <Feedback
                  tone="error"
                  ref={(node) => {
                    refs.mcpReadFeedback = node
                  }}
                  details={formatErrorDetails(failure().error)}
                >
                  {t("mcp.status_read_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={discoveryFailure()}>
              {(failure) => (
                <Feedback tone="error" details={formatErrorDetails(failure().error)}>
                  {t("file.load_failed", { name: t("project_runtime.category_tools") })}
                </Feedback>
              )}
            </Show>
            <div
              id="mcpList"
              ref={(node) => {
                refs.mcpList = node
              }}
            >
              <Show
                when={mcpEntries().length > 0}
                fallback={
                  <Show when={!loading() && mcpStatusCurrent()}>
                    <div class="empty-hint">{t("mcp.none")}</div>
                  </Show>
                }
              >
                <Key each={mcpEntries()} by={(entry) => entry[0]}>
                  {(entry) => {
                    const name = () => entry()[0]
                    const displayName = () => displayMcpName(name())
                    const connection = () => entry()[1]
                    const status = () => connection()?.status
                    const label = () => mcpConnectionStatusOrDisabledLabel(status(), connection())
                    const rawError = () => {
                      const value = connection()
                      return value && "error" in value ? value.error : undefined
                    }
                    const detail = () => formatMcpConnectionError(rawError())
                    const discoveredTools = () => {
                      const discovery = mcpDiscovery()
                      if (status() !== "connected" || discovery?.status !== "ready") return undefined
                      return Object.hasOwn(discovery.tools, name()) ? discovery.tools[name()] : []
                    }
                    const toolsExpanded = () => !!discoveredTools() && expandedMcpToolServers().has(name())
                    return (
                      <div class="mcp-connection-entry" data-ui="mcp-connection-entry" data-mcp-name={name()}>
                        <SettingsRow
                          class="extension-settings-row"
                          title={<span class="mcp-connection-name">{displayName()}</span>}
                          desc={
                            detail() ? (
                              <div class="mcp-connection-error-copy">
                                <span>{detail()}</span>
                                <Show when={rawError() && rawError() !== detail() ? rawError() : undefined}>
                                  {(raw) => (
                                    <Disclosure.Root class="mcp-connection-error-details">
                                      <Disclosure.Trigger>{t("common.details")}</Disclosure.Trigger>
                                      <Disclosure.Content>
                                        <code>{raw()}</code>
                                      </Disclosure.Content>
                                    </Disclosure.Root>
                                  )}
                                </Show>
                              </div>
                            ) : undefined
                          }
                          interactive
                          actions={
                            <>
                              <Show when={discoveredTools()}>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  tone="neutral"
                                  data-ui="mcp-tools-toggle"
                                  aria-expanded={toolsExpanded()}
                                  onClick={() => toggleMcpToolsExpanded(name())}
                                >
                                  <Icon name={toolsExpanded() ? "chevron-down" : "chevron"} size="compact" />
                                  {tc("mcp.discovered_tools_count", discoveredTools()!.length)}
                                </Button>
                              </Show>
                              <Badge tone={mcpConnectionStatusOrDisabledTone(status())}>{label()}</Badge>
                              <Show when={mcpConnectionAction(connection())}>
                                {(action) => (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    tone="neutral"
                                    data-ui="mcp-connection-action"
                                    aria-disabled={loading() || undefined}
                                    aria-busy={loading() || undefined}
                                    aria-label={t(mcpActionLabels[action()], { name: displayName() })}
                                    aria-keyshortcuts={
                                      canBrowseMcpActions() ? "ArrowUp ArrowDown PageUp PageDown" : undefined
                                    }
                                    onKeyDown={mcpConnectionNavigation.handleResultKeyDown}
                                    onClick={(event) => {
                                      if (action() === "mcp.authorize") {
                                        void handleMcpAuthorization(name(), displayName(), event.currentTarget)
                                      } else {
                                        void handleMcpConnection(name(), action() === "mcp.disconnect", event.currentTarget)
                                      }
                                    }}
                                  >
                                    {t(action())}
                                  </Button>
                                )}
                              </Show>
                              <Button type="button" variant="ghost" size="sm" tone="neutral"
                                data-ui="mcp-connection-edit" aria-disabled={loading() || undefined}
                                aria-label={`${t("common.edit")} · ${displayName()}`}
                                onClick={() => void handleEditMcp(name())}>
                                {t("common.edit")}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                tone="danger"
                                data-ui="mcp-connection-remove"
                                aria-disabled={loading() || undefined}
                                aria-busy={loading() || undefined}
                                title={t("mcp.delete_one_button", { name: displayName() })}
                                aria-label={t("mcp.delete_one_button", { name: displayName() })}
                                onClick={(event) => void handleDeleteSingleMcp(name(), displayName(), event.currentTarget)}
                              >
                                {t("common.delete")}
                              </Button>
                            </>
                          }
                        />
                        <Show when={toolsExpanded()}>
                          <div class="mcp-discovered-tools" data-ui="mcp-discovered-tools-list">
                            <Show
                              when={discoveredTools()!.length > 0}
                              fallback={<div class="empty-hint">{t("mcp.discovered_tools_empty")}</div>}
                            >
                              <ul class="mcp-discovered-tools__list">
                                <For each={discoveredTools()}>
                                  {(tool) => (
                                    <li class="mcp-discovered-tools__item">
                                      <code class="mcp-discovered-tools__name">{tool.name}</code>
                                      <Show when={tool.description}>
                                        {(desc) => <span class="mcp-discovered-tools__desc">{desc()}</span>}
                                      </Show>
                                    </li>
                                  )}
                                </For>
                              </ul>
                            </Show>
                          </div>
                        </Show>
                      </div>
                    )
                  }}
                </Key>
              </Show>
            </div>
          </SettingsDetailSection>
        </div>
      </SettingsGroup>
      </>
    </Show>
  )
}
