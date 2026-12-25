import { PanelFeedback } from "./PanelFeedback"
import { Disclosure } from "../../ui/Disclosure"
import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { guardNativeFormEnter } from "../../../utils/keyboard"
import { formatErrorDetails } from "../../../services/diagnostics"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { TextField } from "../../ui/TextField"
import { Icon } from "../../ui/Icon"
import { SearchField } from "../../ui/SearchField"
import { SelectField } from "../../ui/SelectField"
import { SettingsEmpty, SettingsGroup, SettingsRow, SettingsSurface } from "../layout"
import { handleInlineFormEscape } from "../inline-form-escape"
import { SettingsProjectFolderButton } from "../SettingsProjectFolderButton"
import { SettingsProjectScope } from "../SettingsProjectScope"
import { type SkillModel } from "./skill-controller"
import { type SkillItem, type FormSelectOption } from "./model"
import { type SkillLoadIssue } from "../../../services/extensions"
import { skillSourceBadge, skillRemoveKind, skillRemovable, isRemoteUrl, runPanelAction } from "./presentation"

function skillIssueScopeLabel(scope: "builtin" | "canonical" | "project" | "global"): string {
  switch (scope) {
    case "builtin":
      return t("skill.issue_scope.builtin")
    case "canonical":
      return t("skill.issue_scope.canonical")
    case "project":
      return t("skill.issue_scope.project")
    case "global":
      return t("skill.issue_scope.global")
  }
}

function formatSkillIssueDetail(issue: SkillLoadIssue): string {
  switch (issue.kind) {
    case "duplicate_external_skill":
      if (issue.skillName && issue.locations?.length) {
        return t("skill.issue_message.duplicate_external_skill", {
          name: issue.skillName,
          locations: issue.locations.join(t("skill.issue_list_separator")),
        })
      }
      return issue.message
    case "duplicate_explicit_skill":
      if (issue.skillName && issue.locations?.length) {
        return t("skill.issue_message.duplicate_explicit_skill", {
          name: issue.skillName,
          locations: issue.locations.join(t("skill.issue_list_separator")),
        })
      }
      return issue.message
    case "external_skill_shadowed":
      if (issue.skillName && issue.authoritative && issue.authoritativeScope) {
        return t("skill.issue_message.external_skill_shadowed", {
          name: issue.skillName,
          path: issue.path,
          scope: skillIssueScopeLabel(issue.authoritativeScope),
          authoritative: issue.authoritative,
        })
      }
      return issue.message
    case "explicit_skill_shadowed":
      if (issue.skillName && issue.authoritative && issue.authoritativeScope) {
        return t("skill.issue_message.explicit_skill_shadowed", {
          name: issue.skillName,
          path: issue.path,
          scope: skillIssueScopeLabel(issue.authoritativeScope),
          authoritative: issue.authoritative,
        })
      }
      return issue.message
    case "invalid_external_skill":
      if (issue.detail) {
        return t("skill.issue_message.invalid_external_skill", { path: issue.path, detail: issue.detail })
      }
      return issue.message
    case "invalid_explicit_skill":
      if (issue.detail) {
        return t("skill.issue_message.invalid_explicit_skill", { path: issue.path, detail: issue.detail })
      }
      return issue.message
    case "external_skill_scan_failed":
      if (issue.scanScope && issue.detail) {
        return t("skill.issue_message.external_skill_scan_failed", {
          scope: skillIssueScopeLabel(issue.scanScope),
          path: issue.path,
          detail: issue.detail,
        })
      }
      return issue.message
    case "explicit_skill_scan_failed":
      if (issue.sourceKind === "configured_not_dir") {
        return t("skill.issue_message.explicit_skill_not_directory", { path: issue.path })
      }
      if (issue.sourceKind === "remote" && issue.detail) {
        return t("skill.issue_message.remote_skill_scan_failed", { path: issue.path, detail: issue.detail })
      }
      if (issue.detail) {
        return t("skill.issue_message.explicit_skill_scan_failed", { path: issue.path, detail: issue.detail })
      }
      return issue.message
    case "skill_source_failed":
      if (issue.detail) {
        return t("skill.issue_message.skill_source_failed", { path: issue.path, detail: issue.detail })
      }
      return issue.message
    default:
      return issue.message
  }
}

function skillIssueKindLabel(kind: string): string {
  switch (kind) {
    case "invalid_external_skill":
      return t("skill.issue_kind.invalid_external_skill")
    case "duplicate_external_skill":
      return t("skill.issue_kind.duplicate_external_skill")
    case "external_skill_shadowed":
      return t("skill.issue_kind.external_skill_shadowed")
    case "external_skill_scan_failed":
      return t("skill.issue_kind.external_skill_scan_failed")
    case "invalid_explicit_skill":
      return t("skill.issue_kind.invalid_explicit_skill")
    case "duplicate_explicit_skill":
      return t("skill.issue_kind.duplicate_explicit_skill")
    case "explicit_skill_shadowed":
      return t("skill.issue_kind.explicit_skill_shadowed")
    case "explicit_skill_scan_failed":
      return t("skill.issue_kind.explicit_skill_scan_failed")
    case "skill_source_failed":
      return t("skill.issue_kind.skill_source_failed")
    default:
      return kind
  }
}

export function InstalledSkills(input: { model: SkillModel }) {
  const {
    refs,
    marketNumber,
    loading,
    selectedDirectory,
    skillPanelActive,
    canOpenRemoteUrl,
    canPickSkillDirectory,
    skillSourceOptions,
    skillPolicyOptions,
    skillDragActive,
    setSkillDragActive,
    currentSkillRead,
    skillReadPending,
    skillReloadLabel,
    skillInventoryCurrent,
    poolSkills,
    installedSkillQuery,
    setInstalledSkillQuery,
    mountingSkillNames,
    matchingInstalledSkills,
    installedSkillSearchHintID,
    hasInstalledSkillResults,
    hasInstalledSkillQuery,
    installedSkillNavigation,
    currentMatrix,
    isSkillMountedInActiveSquad,
    handleMountSkillToActiveSquad,
    handleRemoveSkill,
    handleUpdateSkill,
    skillOpenLabel,
    handleOpenSkill,
    showAddSkill,
    openSkillInstallForm,
    skillInstallPending,
    skillForm,
    setSkillForm,
    skillUrlError,
    setSkillUrlError,
    clearSkillInstallNotice,
    closeSkillInstallForm,
    handleAddSkill,
    handleDroppedSkillDrop,
    handleBrowseFolder,
    handleReloadSkills,
    skillProjectPicker,
  } = input.model
  return (
    <Show
      when={skillPanelActive() && selectedDirectory()}
      fallback={
        <Show when={skillPanelActive()}>
          <SettingsGroup
            class="extension-settings-group"
            title={t("skill.installed_title")}
            onDragOver={(event) => {
              event.preventDefault()
              if (event.dataTransfer) event.dataTransfer.dropEffect = "none"
            }}
            onDrop={(event) => event.preventDefault()}
          >
            <Feedback tone="info" actions={<SettingsProjectFolderButton picker={skillProjectPicker} primary />}>
              {t("skill.workspace_required")}
            </Feedback>
          </SettingsGroup>
        </Show>
      }
    >
      <SettingsGroup
        class="extension-settings-group"
        data-skill-drop-active={skillDragActive() ? "true" : "false"}
        title={t("skill.installed_title")}
        actions={
          <div class="extension-settings-actions">
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              data-ui="tool-panel-action"
              title={t("skill.install")}
              aria-label={t("skill.install")}
              aria-expanded={showAddSkill()}
              aria-disabled={skillInstallPending() || undefined}
              ref={(element) => (refs.skillInstallTrigger = element)}
              onClick={() => {
                if (skillInstallPending()) return
                if (showAddSkill()) closeSkillInstallForm(true)
                else openSkillInstallForm()
              }}
            >
              <Icon name="plus" />
              <span class="tool-panel-action-label">{t("skill.install")}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="tool-panel-action"
              title={skillReloadLabel()}
              aria-label={skillReloadLabel()}
              aria-disabled={skillReadPending() || undefined}
              aria-busy={skillReadPending() || undefined}
              ref={(node) => {
                refs.skillReloadButton = node
              }}
              onClick={() => runPanelAction(t("common.reload"), handleReloadSkills)}
            >
              <Icon name="refresh" />
              <span class="tool-panel-action-label">{skillReloadLabel()}</span>
            </Button>
          </div>
        }
        onDragEnter={(event) => {
          event.preventDefault()
          setSkillDragActive(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
          setSkillDragActive(true)
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          setSkillDragActive(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setSkillDragActive(false)
          void handleDroppedSkillDrop(event)
        }}
      >
        <div class="extension-settings-body">
          <Show when={selectedDirectory()} keyed>
            {(directory) => (
              <SettingsProjectScope
                class="skill-project-scope"
                directory={directory}
                triggerRef={(element) => (refs.skillProjectScopeTrigger = element)}
              />
            )}
          </Show>
          <div class="skill-drop-zone" data-active={skillDragActive() ? "true" : "false"}>
            <span class="skill-drop-zone__icon" aria-hidden="true">
              <Icon name="upload" />
            </span>
            <span class="skill-drop-zone__copy">
              <strong>{t("skill.drop_title")}</strong>
              <span>{t("skill.drop_hint")}</span>
            </span>
          </div>

          {/* Add Skill inline form */}
          <Show when={showAddSkill()}>
            <form
              class="config-inline-form"
              spellcheck={false}
              noValidate
              ref={(element) => (refs.skillInstallForm = element)}
              onKeyDown={(event) => {
                if (guardNativeFormEnter(event)) return
                handleInlineFormEscape(event, () => closeSkillInstallForm(true), skillInstallPending())
              }}
              onSubmit={(event) => {
                event.preventDefault()
                void handleAddSkill()
              }}
            >
              <TextField.Root>
                <TextField.Label>{t("skill.source_type")}</TextField.Label>
                <SelectField<FormSelectOption>
                  value={skillForm.type}
                  options={skillSourceOptions()}
                  disabled={skillInstallPending()}
                  ariaLabel={t("skill.source_type")}
                  onChange={(value) => {
                    if (value === "path" || value === "url" || value === "git") {
                      setSkillUrlError(false)
                      clearSkillInstallNotice()
                      setSkillForm("type", value)
                    }
                  }}
                  optionData={(option) => ({ "data-value": option.value })}
                />
              </TextField.Root>
              <TextField.Root as="label" invalid={skillForm.type === "url" && skillUrlError()}>
                <TextField.Label>{t(`skill.source_field.${skillForm.type}.label`)}</TextField.Label>
                <TextField.Root variant="group">
                  <TextField.Input
                    ref={(element) => (refs.skillInstallValueInput = element)}
                    class="mcp-mono-input"
                    data-ui="skill-install-value"
                    type={skillForm.type === "url" ? "url" : "text"}
                    autocomplete="off"
                    autocapitalize="off"
                    value={skillForm.value}
                    readOnly={skillInstallPending()}
                    placeholder={t(`skill.source_field.${skillForm.type}.placeholder`)}
                    onInput={(e) => {
                      setSkillUrlError(false)
                      clearSkillInstallNotice()
                      setSkillForm("value", e.currentTarget.value)
                    }}
                  />
                  <Show when={skillForm.type === "path" && canPickSkillDirectory()}>
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      disabled={skillInstallPending()}
                      title={t("skill.browse_folder")}
                      aria-label={t("skill.browse_folder")}
                      onClick={handleBrowseFolder}
                    >
                      {t("skill.browse_folder")}
                    </Button>
                  </Show>
                </TextField.Root>
                <Show when={skillForm.type === "url" && skillUrlError()}>
                  <TextField.ErrorMessage role="alert" data-ui="skill-install-url-error">
                    {t("skill.source_url_invalid")}
                  </TextField.ErrorMessage>
                </Show>
              </TextField.Root>
              <TextField.Root>
                <TextField.Label>{t("skill.policy")}</TextField.Label>
                <SelectField<FormSelectOption>
                  value={skillForm.policy}
                  options={skillPolicyOptions()}
                  disabled={skillInstallPending()}
                  ariaLabel={t("skill.policy")}
                  onChange={(value) => {
                    if (value === "allow" || value === "deny") setSkillForm("policy", value)
                  }}
                  optionData={(option) => ({ "data-value": option.value })}
                />
              </TextField.Root>
              <PanelFeedback model={input.model} location="skill-install" />
              <div class="dialog-actions compact">
                <Show when={skillInstallPending()}>
                  <Badge tone="accent" role="status">
                    {t("skill.installing")}
                  </Badge>
                </Show>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  title={t("common.cancel")}
                  aria-label={t("common.cancel")}
                  aria-disabled={skillInstallPending() || undefined}
                  onClick={() => {
                    if (!skillInstallPending()) closeSkillInstallForm(true)
                  }}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="submit"
                  variant="solid"
                  size="md"
                  tone="accent"
                  data-ui="skill-install-submit"
                  disabled={!skillForm.value.trim()}
                  aria-disabled={skillInstallPending() || undefined}
                  aria-busy={skillInstallPending() || undefined}
                >
                  {t("skill.install")}
                </Button>
              </div>
            </form>
          </Show>
          <div
            class="extension-list"
            id="skillList"
            ref={(element) => {
              refs.installedSkillList = element
            }}
          >
            <Show when={currentSkillRead()?.matrix.failure}>
              {(failure) => (
                <Feedback tone="error" details={formatErrorDetails(failure().error)}>
                  {t("skill.matrix_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={currentSkillRead()?.inventory.failure}>
              {(failure) => (
                <Feedback
                  tone="error"
                  ref={(node) => {
                    refs.skillInventoryFeedback = node
                  }}
                  details={formatErrorDetails(failure().error)}
                >
                  {t(skillInventoryCurrent() ? "skill.inventory_read_failed_previous" : "skill.inventory_read_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={currentSkillRead()?.discovery.failure}>
              {(failure) => (
                <Feedback
                  tone="error"
                  ref={(node) => {
                    refs.skillDiscoveryFeedback = node
                  }}
                  details={formatErrorDetails(failure().error)}
                >
                  {t(
                    currentSkillRead()?.discovery.issues?.length
                      ? "skill.discovery_read_failed_previous"
                      : "skill.discovery_read_failed",
                  )}
                </Feedback>
              )}
            </Show>
            <Show
              when={
                currentSkillRead()?.inventory.pending &&
                !skillInventoryCurrent() &&
                !currentSkillRead()?.inventory.failure
              }
            >
              <div class="empty-hint" role="status">
                {t("skill.inventory_read_pending")}
              </div>
            </Show>
            <Show
              when={
                currentSkillRead()?.discovery.pending &&
                !currentSkillRead()?.discovery.issues &&
                !currentSkillRead()?.discovery.failure
              }
            >
              <div class="empty-hint" role="status">
                {t("skill.discovery_read_pending")}
              </div>
            </Show>
            <For each={currentSkillRead()?.discovery.issues}>
              {(issue) => (
                <Feedback
                  tone="warning"
                  class="skill-load-issue"
                  data-ui="skill-load-issue"
                  title={
                    <span class="skill-load-issue__head">
                      <span class="skill-load-issue__kind">{skillIssueKindLabel(issue.kind)}</span>
                      <Show when={issue.path}>
                        <code class="skill-load-issue__path" title={issue.path}>
                          {issue.path}
                        </code>
                      </Show>
                    </span>
                  }
                >
                  {t("skill.load_issue", {
                    error: formatSkillIssueDetail(issue),
                  })}
                </Feedback>
              )}
            </For>
            <Show
              when={poolSkills().length > 0}
              fallback={
                <Show when={skillInventoryCurrent()}>
                  <div class="empty-hint">{t("skill.none_custom")}</div>
                </Show>
              }
            >
              <SearchField
                value={installedSkillQuery()}
                placeholder={t("skill.installed_search_placeholder")}
                ariaLabel={t("skill.installed_search_label")}
                ariaDescribedBy={
                  hasInstalledSkillResults() && hasInstalledSkillQuery() ? installedSkillSearchHintID : undefined
                }
                ariaKeyShortcuts={hasInstalledSkillResults() ? "ArrowUp ArrowDown" : undefined}
                inputRef={(element) => {
                  refs.installedSkillSearchInput = element
                }}
                onValueChange={setInstalledSkillQuery}
                clearable
                resultFocusTarget={installedSkillNavigation.resultFocusTarget}
              />
              <Show when={hasInstalledSkillResults() && hasInstalledSkillQuery()}>
                <p id={installedSkillSearchHintID} class="settings-search-keyboard-hint">
                  {t("settings.search_paged_keyboard_hint")}
                </p>
              </Show>
              <Show when={matchingInstalledSkills().length === 0}>
                <div role="status">
                  <SettingsEmpty>{t("skill.installed_search_empty")}</SettingsEmpty>
                </div>
              </Show>
              <Show when={matchingInstalledSkills().length > 0}>
                <SettingsSurface class="skill-installed-list">
                  <For each={matchingInstalledSkills()}>
                    {(item) => {
                      const badge = () => skillSourceBadge(item)
                      const mergedLocations = () =>
                        (item as SkillItem & { merged_locations?: string[] }).merged_locations ?? []
                      const mounting = () => mountingSkillNames().has(item.name)
                      const mounted = () => isSkillMountedInActiveSquad(item.name)
                      return (
                        <Disclosure.Root
                          class="skill-installed-item"
                          data-ui="skill-installed-item"
                          data-skill-name={item.name}
                          data-skill-ecosystem={
                            (item as SkillItem & { external_ecosystem?: string }).external_ecosystem ||
                            (item.builtin ? "builtin" : "custom")
                          }
                        >
                          <Disclosure.Trigger
                            indicatorPosition="end"
                            aria-keyshortcuts={
                              hasInstalledSkillQuery()
                                ? "ArrowUp ArrowDown PageUp PageDown Escape"
                                : "ArrowUp ArrowDown PageUp PageDown"
                            }
                            on:keydown={installedSkillNavigation.handleResultKeyDown}
                          >
                            <span class="skill-installed-copy">
                              <strong>{item.name}</strong>
                              <span class="skill-installed-preview">{item.description}</span>
                            </span>
                            <Badge tone={badge().tone}>{badge().label}</Badge>
                          </Disclosure.Trigger>
                          <Disclosure.Content>
                            <SettingsRow
                              class="extension-settings-row"
                              desc={
                                <div class="skill-detail-desc-stack">
                                  <span>{item.description || ""}</span>
                                  <Show when={item.compatibility}>
                                    {(note) => (
                                      <span class="skill-compatibility-note">
                                        {t("skill.compatibility_label", { note: note() })}
                                      </span>
                                    )}
                                  </Show>
                                </div>
                              }
                              meta={
                                <div class="skill-location-stack">
                                  <small>{item.location || ""}</small>
                                  <Show when={mergedLocations().length > 0}>
                                    <span class="skill-merged-locations-caption">
                                      {t("skill.merged_locations_label", {
                                        count: marketNumber(mergedLocations().length),
                                      })}
                                    </span>
                                    <For each={mergedLocations()}>{(loc) => <small>{loc}</small>}</For>
                                  </Show>
                                </div>
                              }
                              actions={
                                <div class="extension-settings-actions">
                                  <Show when={!item.builtin && selectedDirectory()}>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone={mounted() ? "neutral" : "accent"}
                                      data-ui="skill-mount-to-squad"
                                      disabled={!currentMatrix() || loading() || mounting() || mounted()}
                                      aria-busy={mounting() || undefined}
                                      onClick={() => void handleMountSkillToActiveSquad(item)}
                                    >
                                      <Icon
                                        name={mounting() ? "loading" : mounted() ? "check" : "expert-squad"}
                                        size="compact"
                                      />
                                      {mounting()
                                        ? t("skill.mounting_to_squad")
                                        : mounted()
                                          ? t("skill.mounted_to_squad")
                                          : t("skill.mount_to_squad")}
                                    </Button>
                                  </Show>
                                  <Show when={item.builtin}>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="neutral"
                                      data-ui="skill-update-builtin"
                                      disabled={loading()}
                                      aria-busy={loading() || undefined}
                                      onClick={() => void handleUpdateSkill(item, "builtin")}
                                    >
                                      {t("skill.update_builtin")}
                                    </Button>
                                  </Show>
                                  <Show when={!item.builtin && item.writable}>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="neutral"
                                      data-ui="skill-update-server"
                                      disabled={loading()}
                                      aria-busy={loading() || undefined}
                                      onClick={() => void handleUpdateSkill(item, "server")}
                                    >
                                      {t("skill.update_server")}
                                    </Button>
                                  </Show>
                                  <Show when={skillRemovable(item)}>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="danger"
                                      disabled={loading()}
                                      aria-busy={loading() || undefined}
                                      title={t("skill.delete_button_title")}
                                      aria-label={t("skill.delete_button_title")}
                                      onClick={() =>
                                        void handleRemoveSkill(item.source || "", skillRemoveKind(item), item.name)
                                      }
                                    >
                                      {t("common.delete")}
                                    </Button>
                                  </Show>
                                  <Show
                                    when={
                                      item.location &&
                                      item.location !== "builtin" &&
                                      (isRemoteUrl(item.location) ? canOpenRemoteUrl() : true)
                                    }
                                  >
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="neutral"
                                      title={skillOpenLabel(item.location!)}
                                      aria-label={skillOpenLabel(item.location!)}
                                      onClick={() => handleOpenSkill(item.location!)}
                                    >
                                      {skillOpenLabel(item.location!)}
                                    </Button>
                                  </Show>
                                </div>
                              }
                            />
                          </Disclosure.Content>
                        </Disclosure.Root>
                      )
                    }}
                  </For>
                </SettingsSurface>
              </Show>
            </Show>
          </div>
        </div>
      </SettingsGroup>
    </Show>
  )
}
