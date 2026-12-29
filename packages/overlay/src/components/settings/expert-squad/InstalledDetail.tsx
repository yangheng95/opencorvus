import { formatErrorDetails } from "../../../services/diagnostics"
import { Feedback } from "../../ui/Feedback"
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import { formatNumber, localeTag, t } from "../../../utils/i18n"
import { workLedgerProjects } from "../../../services/work-ledger"
import { disambiguatedProjectLabel } from "../../../utils/project-directory"
import { expertSquadAgentCopy, expertSquadDescription } from "../../../utils/expert-squad-description"
import { squadAgentVisual } from "../../../utils/squad-visual"
import { Button } from "../../ui/Button"
import { Badge } from "../../ui/Badge"
import { Disclosure } from "../../ui/Disclosure"
import { DropdownMenu } from "../../ui/DropdownMenu"
import { Icon } from "../../ui/Icon"
import { Tab, TabList, TabPanel, Tabs } from "../../ui/Tabs"
import { type ExpertSquadModel } from "./actions"
import { ConfigurationEditor } from "./ConfigurationEditor"
import {
  markdownHtml,
  sourceLabel,
  hasBuiltinMarketSource,
  canManageInstalledSquadPackage,
  hasAvailablePackageActions,
  installedPackageScope,
  generationTrace,
  generationMethodLabel,
} from "./presentation"
import {
  skillCapabilityItems,
  toolCapabilityItems,
  mcpCapabilityItems,
  AgentCapabilityGroup,
  projectionRows,
} from "./AgentCapabilities"

export function InstalledDetail(input: { model: ExpertSquadModel }) {
  const tabLabelPrefix = createUniqueId()
  const tabLabelID = (section: "overview" | "agents" | "configuration" | "package") =>
    `${tabLabelPrefix}-tab-${section}`
  const {
    refs,
    detailOpen,
    configurationLoading,
    expandedAgentIDs,
    installedSquadSection,
    returnToInstalledCatalog,
    writableScopeAvailable,
    activeBusy,
    currentScope,
    currentScopeSessionID,
    scopedCatalog,
    scopedMarket,
    projectActiveID,
    sessionOverrideID,
    effectiveActiveID,
    isProjectActiveInstallation,
    isSessionOverrideInstallation,
    activeAgentProjection,
    currentDetailRead,
    selectedDetailKey,
    selectedDetailFailure,
    selectedDetailRetrying,
    currentSelectedSurface,
    currentSquad,
    isSelectableInstallation,
    fixedTaskID,
    canActivateProject,
    canActivateSession,
    canClearSessionOverride,
    loadSelectedDetail,
    setAgentExpanded,
    activateProject,
    activateSession,
    clearSessionOverride,
    exportCurrent,
    updateCurrent,
    uninstallCurrent,
    selectInstalledSquadSection,
  } = input.model
  const [packageMenuOpen, setPackageMenuOpen] = createSignal(false)
  const targetDirectory = createMemo(() => {
    const scope = currentScope()
    return scope.kind === "project" || scope.kind === "session" ? scope.directory : ""
  })
  const targetProjectLabel = createMemo(() =>
    disambiguatedProjectLabel({
      directory: targetDirectory(),
      projects: workLedgerProjects(),
      unknownName: t("task.project.unknown"),
      implicitProjectName: t("work_ledger.implicit_project_row"),
    }),
  )
  createEffect(() => {
    if (activeBusy() || !detailOpen()) setPackageMenuOpen(false)
  })
  return (
    <Show when={detailOpen()}>
      <Button
        ref={(node) => {
          refs.installedBackButton = node
        }}
        class="s-detail-back"
        type="button"
        variant="outline"
        size="sm"
        tone="neutral"
        onClick={returnToInstalledCatalog}
      >
        <Icon name="nav-back" />
        {t("settings.back_to_list")}
      </Button>
      <Show when={currentDetailRead()?.kind === "loading"}>
        <div class="loading-hint">{t("expert_squad.loading")}</div>
      </Show>
      <Show when={selectedDetailFailure()}>
        <Feedback
          tone="error"
          details={formatErrorDetails(selectedDetailFailure()?.error)}
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-disabled={selectedDetailRetrying() || undefined}
              aria-busy={selectedDetailRetrying() || undefined}
              onClick={(event) => loadSelectedDetail(event.currentTarget)}
            >
              {t(selectedDetailRetrying() ? "common.retrying" : "common.retry")}
            </Button>
          }
        >
          {t("expert_squad.selected_read_failed")}
        </Feedback>
      </Show>
      <Show when={selectedDetailKey()} keyed>
        {(_detailKey) => (
          <Show when={currentSquad()}>
            {(squad) => (
              <div class="expert-squad-detail" data-ui="expert-squad-detail">
                <header class="expert-squad-identity-head expert-squad-installed-identity">
                  <div class="expert-squad-identity-copy">
                    <h2
                      ref={(node) => {
                        refs.installedDetailHeading = node
                      }}
                      tabIndex={-1}
                    >
                      {squad().name}
                    </h2>
                    <div class="expert-squad-identity-meta">
                      <code>{squad().id}</code>
                      <span>{sourceLabel(squad())}</span>
                      <Show when={squad().version}>
                        <span>v{squad().version}</span>
                      </Show>
                    </div>
                    <Show when={squad().description}>
                      <p>{expertSquadDescription(squad())}</p>
                    </Show>
                    <div class="expert-squad-status-list">
                      <Show when={squad().system_role === "expert_squad_generator"}>
                        <Badge tone="accent">{t("expert_squad.system_generator")}</Badge>
                      </Show>
                      <Show when={isProjectActiveInstallation(squad())}>
                        <Badge tone="accent">{t("expert_squad.project_active")}</Badge>
                      </Show>
                      <Show when={isSessionOverrideInstallation(squad())}>
                        <Badge tone="ok">{t("expert_squad.session_override")}</Badge>
                      </Show>
                    </div>
                  </div>
                  <DropdownMenu.Root
                    open={packageMenuOpen()}
                    onOpenChange={(next) => setPackageMenuOpen(activeBusy() ? false : next)}
                    placement="bottom-end"
                    gutter={6}
                    fitViewport
                  >
                    <DropdownMenu.Trigger
                      ref={(node: HTMLButtonElement) => {
                        refs.packageActionsTrigger = node
                      }}
                      as={Button}
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      class="expert-squad-package-menu-trigger"
                      data-ui="expert-squad-package-actions"
                      disabled={!writableScopeAvailable() || !hasAvailablePackageActions(squad())}
                      aria-disabled={Boolean(activeBusy()) || undefined}
                      aria-busy={Boolean(activeBusy()) || undefined}
                    >
                      <span>{t("expert_squad.package_actions")}</span>
                      <Icon name="chevron-down" size="compact" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content class="expert-squad-package-menu">
                        <Show when={squad().configuration}>
                          <DropdownMenu.Item
                            as="button"
                            type="button"
                            data-ui="expert-squad-configure"
                            disabled={configurationLoading()}
                            onSelect={() => selectInstalledSquadSection("configuration")}
                          >
                            <Icon name={configurationLoading() ? "loading" : "config-general"} />
                            <span>{t("expert_squad.configure")}</span>
                          </DropdownMenu.Item>
                        </Show>
                        <Show when={canManageInstalledSquadPackage(squad())}>
                          <Show when={hasBuiltinMarketSource(squad(), scopedMarket())}>
                            <DropdownMenu.Item
                              as="button"
                              type="button"
                              data-ui="expert-squad-update-builtin"
                              onSelect={() => void updateCurrent("builtin")}
                            >
                              <Icon
                                name={
                                  activeBusy() === `update:${installedPackageScope(squad())}:${squad().id}:builtin`
                                    ? "loading"
                                    : "refresh"
                                }
                              />
                              <span>{t("expert_squad.update_builtin")}</span>
                            </DropdownMenu.Item>
                          </Show>
                          <DropdownMenu.Item
                            as="button"
                            type="button"
                            data-ui="expert-squad-update-server"
                            onSelect={() => void updateCurrent("server")}
                          >
                            <Icon
                              name={
                                activeBusy() === `update:${installedPackageScope(squad())}:${squad().id}:server`
                                  ? "loading"
                                  : "web-search"
                              }
                            />
                            <span>{t("expert_squad.update_server")}</span>
                          </DropdownMenu.Item>
                        </Show>
                        <DropdownMenu.Item
                          as="button"
                          type="button"
                          data-ui="expert-squad-export"
                          disabled={!canManageInstalledSquadPackage(squad())}
                          onSelect={exportCurrent}
                        >
                          <Icon name="download" />
                          <span>{t("expert_squad.export")}</span>
                        </DropdownMenu.Item>
                        <DropdownMenu.Separator />
                        <DropdownMenu.Item
                          as="button"
                          type="button"
                          class="expert-squad-danger-action"
                          data-ui="expert-squad-uninstall"
                          disabled={!canManageInstalledSquadPackage(squad())}
                          onSelect={uninstallCurrent}
                        >
                          <Icon name="delete" />
                          <span>{t("expert_squad.uninstall")}</span>
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </header>

                <div class="expert-squad-selection-actions" data-ui="expert-squad-actions">
                  <Show when={targetProjectLabel()}>
                    {(label) => (
                      <Badge
                        size="sm"
                        tone="neutral"
                        data-ui="expert-squad-target-project"
                        title={targetDirectory() || label()}
                      >
                        <Icon name="folder" size="compact" />
                        <span>{label()}</span>
                      </Badge>
                    )}
                  </Show>
                  <Show when={currentSelectedSurface() && !isSelectableInstallation(squad())}>
                    <Feedback tone="warning">
                      {t(
                        currentSelectedSurface()?.selection.effective_identity
                          ? "expert_squad.installation_shadowed"
                          : "expert_squad.installation_not_selectable",
                      )}
                    </Feedback>
                  </Show>
                  <Show when={fixedTaskID() && scopedCatalog()}>
                    <Feedback tone="info">
                      {t("expert_squad.task_assignment_fixed", {
                        name: scopedCatalog()?.active.name ?? "",
                        version: scopedCatalog()?.active.package_revision.version ?? "",
                      })}
                    </Feedback>
                  </Show>
                  <Show when={!isProjectActiveInstallation(squad())}>
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      data-ui="expert-squad-activate-project"
                      title={
                        targetProjectLabel()
                          ? `${t(fixedTaskID() ? "expert_squad.activate_project_future" : "expert_squad.activate_project")} · ${targetProjectLabel()}`
                          : undefined
                      }
                      aria-label={
                        targetProjectLabel()
                          ? `${t(fixedTaskID() ? "expert_squad.activate_project_future" : "expert_squad.activate_project")} · ${targetProjectLabel()}`
                          : undefined
                      }
                      disabled={
                        !scopedCatalog() ||
                        !writableScopeAvailable() ||
                        !isSelectableInstallation(squad()) ||
                        projectActiveID() === squad().id
                      }
                      aria-disabled={Boolean(activeBusy()) || undefined}
                      aria-busy={activeBusy() === "activate-project" || undefined}
                      onClick={() => {
                        if (canActivateProject()) void activateProject()
                      }}
                    >
                      <Icon name={isProjectActiveInstallation(squad()) ? "check" : "folder"} />
                      <span>
                        {isProjectActiveInstallation(squad())
                          ? t("expert_squad.project_active")
                          : t(fixedTaskID() ? "expert_squad.activate_project_future" : "expert_squad.activate_project")}
                      </span>
                    </Button>
                  </Show>
                  <Show when={currentScopeSessionID() && !fixedTaskID()}>
                    <Show when={!isSessionOverrideInstallation(squad())}>
                      <Button
                        type="button"
                        variant="outline"
                        size="md"
                        tone="neutral"
                        data-ui="expert-squad-activate-session"
                        title={
                          targetProjectLabel()
                            ? `${t("expert_squad.activate_session")} · ${targetProjectLabel()}`
                            : undefined
                        }
                        aria-label={
                          targetProjectLabel()
                            ? `${t("expert_squad.activate_session")} · ${targetProjectLabel()}`
                            : undefined
                        }
                        disabled={
                          !scopedCatalog() ||
                          !currentScopeSessionID() ||
                          Boolean(fixedTaskID()) ||
                          !writableScopeAvailable() ||
                          !isSelectableInstallation(squad()) ||
                          sessionOverrideID() === squad().id
                        }
                        aria-disabled={Boolean(activeBusy()) || undefined}
                        aria-busy={activeBusy() === "activate-session" || undefined}
                        onClick={() => {
                          if (canActivateSession()) void activateSession()
                        }}
                      >
                        <Icon name={isSessionOverrideInstallation(squad()) ? "check" : "message"} />
                        <span>
                          {isSessionOverrideInstallation(squad())
                            ? t("expert_squad.session_override")
                            : t("expert_squad.activate_session")}
                        </span>
                      </Button>
                    </Show>
                    <Show when={sessionOverrideID()}>
                      <Button
                        type="button"
                        variant="outline"
                        size="md"
                        tone="neutral"
                        data-ui="expert-squad-clear-session-override"
                        disabled={
                          !currentScopeSessionID() ||
                          Boolean(fixedTaskID()) ||
                          !writableScopeAvailable() ||
                          !sessionOverrideID()
                        }
                        aria-disabled={Boolean(activeBusy()) || undefined}
                        aria-busy={activeBusy() === "clear-session-override" || undefined}
                        onClick={() => {
                          if (canClearSessionOverride()) void clearSessionOverride()
                        }}
                      >
                        <Icon name="rewind" />
                        <span>{t("expert_squad.clear_session_override")}</span>
                      </Button>
                    </Show>
                  </Show>
                </div>

                <Tabs
                  class="expert-squad-detail-tabs"
                  value={installedSquadSection()}
                  onValueChange={selectInstalledSquadSection}
                >
                  <TabList
                    class="expert-squad-detail-tablist"
                    size="md"
                    tone="neutral"
                    aria-label={t("expert_squad.detail_sections")}
                  >
                    <Tab value="overview" size="md" tone="neutral">
                      <span id={tabLabelID("overview")}>{t("expert_squad.detail_overview")}</span>
                    </Tab>
                    <Tab value="agents" size="md" tone="neutral">
                      <span id={tabLabelID("agents")}>{t("expert_squad.detail_agents")}</span>
                    </Tab>
                    <Tab value="configuration" size="md" tone="neutral">
                      <span id={tabLabelID("configuration")}>{t("expert_squad.detail_configuration")}</span>
                    </Tab>
                    <Tab value="package" size="md" tone="neutral">
                      <span id={tabLabelID("package")}>{t("expert_squad.detail_package")}</span>
                    </Tab>
                  </TabList>

                  <TabPanel value="overview" aria-labelledby={tabLabelID("overview")} class="expert-squad-detail-panel">
                    <dl class="expert-squad-overview-list">
                      <div>
                        <dt>{t("expert_squad.detail_project_selection")}</dt>
                        <dd>
                          <code>{projectActiveID() || "-"}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>{t("expert_squad.detail_effective_selection")}</dt>
                        <dd>
                          <code>{effectiveActiveID() || "-"}</code>
                        </dd>
                      </div>
                    </dl>
                    <Disclosure.Root class="expert-squad-overview-note">
                      <Disclosure.Trigger>{t("expert_squad.detail_runtime_boundary")}</Disclosure.Trigger>
                      <Disclosure.Content>
                        <p>{t("expert_squad.detail_runtime_boundary_body")}</p>
                      </Disclosure.Content>
                    </Disclosure.Root>
                  </TabPanel>

                  <TabPanel value="agents" aria-labelledby={tabLabelID("agents")} class="expert-squad-detail-panel">
                    <section class="expert-squad-agent-access-section" data-ui="expert-squad-agent-access-section">
                      <Show
                        when={Object.keys(squad().capability_projection.agents).length > 0}
                        fallback={<div class="empty-hint">{t("expert_squad.no_projected_agents")}</div>}
                      >
                        <div class="expert-squad-agent-access-list">
                          <For each={Object.entries(squad().capability_projection.agents)}>
                            {([agentID, declaredProjection]) => {
                              const resolvedAccess = () => {
                                if (effectiveActiveID() !== squad().id) {
                                  return { entry: declaredProjection, source: "declared" as const }
                                }
                                const active = activeAgentProjection()
                                if (!active || active.source_expert_squad_id !== squad().id) return null
                                const agent = active.agents.find((candidate) => candidate.agent_id === agentID)
                                if (!agent) return null
                                return { entry: agent, source: "effective" as const }
                              }
                              return (
                                <Disclosure.Root
                                  class="expert-squad-agent-access"
                                  data-ui="expert-squad-agent-access"
                                  data-agent-id={agentID}
                                  open={expandedAgentIDs().has(agentID)}
                                  onOpenChange={(open) => setAgentExpanded(agentID, open)}
                                  variant="plain"
                                  size="md"
                                >
                                  <Disclosure.Trigger class="expert-squad-agent-access-head" indicatorPosition="end">
                                    <div class="expert-squad-agent-identity">
                                      {(() => {
                                        const visual = squadAgentVisual({ id: agentID })
                                        return (
                                          <span class="expert-squad-agent-icon" aria-hidden="true">
                                            <Icon name={visual.icon} size="compact" />
                                          </span>
                                        )
                                      })()}
                                      <div>
                                        <span class="expert-squad-agent-title">
                                          {expertSquadAgentCopy(squad(), { id: agentID, label: declaredProjection.label }).label}
                                        </span>
                                      </div>
                                    </div>
                                    <Show when={resolvedAccess()}>
                                      {(access) => (
                                        <Badge tone={access().source === "effective" ? "accent" : "neutral"}>
                                          {access().source === "effective"
                                            ? t("expert_squad.effective_access")
                                            : t("expert_squad.declared_access")}
                                        </Badge>
                                      )}
                                    </Show>
                                  </Disclosure.Trigger>
                                  <Disclosure.Content class="expert-squad-agent-access-content">
                                    <Show
                                      when={resolvedAccess()}
                                      fallback={
                                        <div class="expert-squad-agent-access-error">
                                          {t("expert_squad.access_projection_unavailable", { id: agentID })}
                                        </div>
                                      }
                                    >
                                      {(access) => (
                                        <div class="expert-squad-agent-capability-grid">
                                          <AgentCapabilityGroup
                                            kind="tools"
                                            title={t("expert_squad.tools")}
                                            icon="config-tool"
                                            items={toolCapabilityItems(access().entry, squad().capability_sets)}
                                          />
                                          <AgentCapabilityGroup
                                            kind="skills"
                                            title={t("expert_squad.skills")}
                                            icon="config-skill"
                                            items={skillCapabilityItems(access().entry, squad().capability_sets)}
                                          />
                                          <AgentCapabilityGroup
                                            kind="mcp"
                                            title={t("expert_squad.mcp")}
                                            icon="config-mcp"
                                            items={mcpCapabilityItems(access().entry, squad().capability_sets)}
                                          />
                                        </div>
                                      )}
                                    </Show>
                                  </Disclosure.Content>
                                </Disclosure.Root>
                              )
                            }}
                          </For>
                        </div>
                      </Show>
                    </section>
                  </TabPanel>

                  <TabPanel value="configuration" aria-labelledby={tabLabelID("configuration")} class="expert-squad-detail-panel">
                    <ConfigurationEditor model={input.model} />
                  </TabPanel>

                  <TabPanel value="package" aria-labelledby={tabLabelID("package")} class="expert-squad-detail-panel">
                    <div class="expert-squad-technical-body" data-ui="expert-squad-package-details">
                      <div class="expert-squad-source-grid">
                        <div>
                          <span class="expert-squad-technical-label">{t("expert_squad.source")}</span>
                          <span class="expert-squad-technical-value">{sourceLabel(squad())}</span>
                        </div>
                        <div>
                          <span class="expert-squad-technical-label">{t("expert_squad.declaration_hash")}</span>
                          <code>{squad().declaration_hash.slice(0, 12)}</code>
                        </div>
                        <div class="expert-squad-source-grid-agents">
                          <span class="expert-squad-technical-label">{t("expert_squad.projected_agents")}</span>
                          <Show when={Object.keys(squad().capability_projection.agents).length > 0} fallback={<code>-</code>}>
                            <div class="expert-squad-agent-chips">
                              <For each={Object.keys(squad().capability_projection.agents)}>
                                {(agentID) => <code>{agentID}</code>}
                              </For>
                            </div>
                          </Show>
                        </div>
                        <Show when={generationTrace(squad())} keyed>
                          {(generation) => (
                            <>
                              <div>
                                <span class="expert-squad-technical-label">{t("expert_squad.generated_by")}</span>
                                <code>{generation.generator_expert_squad_id}</code>
                              </div>
                              <div>
                                <span class="expert-squad-technical-label">{t("expert_squad.generation_method")}</span>
                                <span class="expert-squad-technical-value">{generationMethodLabel(generation.method)}</span>
                              </div>
                              <div>
                                <span class="expert-squad-technical-label">{t("expert_squad.generated_at")}</span>
                                <time dateTime={generation.generated_at} title={generation.generated_at}>
                                  {(() => {
                                    const parsed = new Date(generation.generated_at)
                                    return Number.isNaN(parsed.getTime())
                                      ? generation.generated_at
                                      : parsed.toLocaleString(localeTag())
                                  })()}
                                </time>
                              </div>
                              <div>
                                <span class="expert-squad-technical-label">{t("expert_squad.generation_task")}</span>
                                <code>{generation.task_id}</code>
                              </div>
                              <div class="expert-squad-source-grid-agents">
                                <span class="expert-squad-technical-label">{t("expert_squad.generation_session")}</span>
                                <code>{generation.session_id}</code>
                              </div>
                            </>
                          )}
                        </Show>
                      </div>

                      <div class="expert-squad-section">
                        <div class="expert-squad-section-head">
                          <h3>{t("expert_squad.readme_title")}</h3>
                          <Badge tone="accent">{t("expert_squad.orchestrator_append")}</Badge>
                        </div>
                        <div class="expert-squad-markdown md-content" innerHTML={markdownHtml(squad().readme.content)} />
                      </div>

                      <Show when={squad().selector}>
                        {(selector) => (
                          <div class="expert-squad-section">
                            <div class="expert-squad-section-head">
                              <h3>{t("expert_squad.selector_instructions_title")}</h3>
                              <code>{selector().ref}</code>
                            </div>
                            <div class="expert-squad-selector-summary">
                              <p>{selector().summary}</p>
                              <span class="expert-squad-selector-guidance">{selector().selection_guidance}</span>
                            </div>
                            <div
                              class="expert-squad-markdown md-content"
                              innerHTML={markdownHtml(selector().instructions)}
                            />
                          </div>
                        )}
                      </Show>

                      <div class="expert-squad-section">
                        <div class="expert-squad-section-head">
                          <h3>{t("expert_squad.scheduler_capability_declarations")}</h3>
                          <span class="expert-squad-section-meta">
                            {t("expert_squad.capability_reference_count", {
                              count: formatNumber(squad().capability_projection.scheduler.capability_refs.length),
                            })}
                          </span>
                        </div>
                        <div class="expert-squad-projection-grid">
                          <For each={projectionRows(squad().capability_projection.scheduler)}>
                            {([key, values]) => (
                              <div class="expert-squad-projection-row">
                                <code>{key}</code>
                                <code>{values.length ? values.join(", ") : "-"}</code>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                    </div>
                  </TabPanel>
                </Tabs>
              </div>
            )}
          </Show>
        )}
      </Show>
    </Show>
  )
}
