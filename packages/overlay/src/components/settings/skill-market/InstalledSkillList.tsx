import { Disclosure } from "../../ui/Disclosure"
import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { builtinSkillDescription } from "../../../utils/builtin-skill-description"
import { formatErrorDetails } from "../../../services/diagnostics"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { SearchField } from "../../ui/SearchField"
import { SettingsEmpty, SettingsRow, SettingsSurface } from "../layout"
import { type SkillModel } from "./skill-controller"
import { type SkillItem } from "./model"
import { type SkillLoadIssue } from "../../../services/extensions"
import { skillSourceBadge, skillRemoveKind, skillRemovable, isRemoteUrl } from "./presentation"

function formatSkillIssueDetail(issue: SkillLoadIssue): string {
  const kind = issue.kind
  const path = issue.path
  switch (kind) {
    case "duplicate_external_skill":
    case "duplicate_explicit_skill":
      if (issue.skillName && issue.locations?.length) return t(`skill.issue_message.${kind}`, {
        name: issue.skillName, locations: issue.locations.join(t("skill.issue_list_separator")),
      })
      break
    case "external_skill_shadowed":
    case "explicit_skill_shadowed":
      if (issue.skillName && issue.authoritative && issue.authoritativeScope) return t(`skill.issue_message.${kind}`, {
        name: issue.skillName, path, scope: t(`skill.issue_scope.${issue.authoritativeScope}`), authoritative: issue.authoritative,
      })
      break
    case "external_skill_scan_failed":
      if (issue.scanScope) return t("skill.issue_message.external_skill_scan_failed", {
        path, scope: t(`skill.issue_scope.${issue.scanScope}`),
      })
      break
    case "explicit_skill_scan_failed":
      if (issue.sourceKind === "configured_not_dir") return t("skill.issue_message.explicit_skill_not_directory", { path })
      if (issue.sourceKind === "remote") return t("skill.issue_message.remote_skill_scan_failed", { path })
      return t("skill.issue_message.explicit_skill_scan_failed", { path })
    case "invalid_external_skill":
    case "invalid_explicit_skill":
    case "skill_source_failed":
      return t(`skill.issue_message.${kind}`, { path })
    default:
      return kind satisfies never
  }
  return t("skill.issue_incomplete", { path })
}

export function InstalledSkillList(input: { model: SkillModel }) {
  const {
    refs,
    marketNumber,
    loading,
    selectedDirectory,
    canOpenRemoteUrl,
    currentSkillRead,
    skillInventoryCurrent,
    canMutateSkills,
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
    packageUpdateServerConfigured,
    skillOpenLabel,
    handleOpenSkill,
  } = input.model
  return (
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
            details={[issue.message, issue.detail, issue.sourceKind, issue.scanScope, issue.skillName,
              issue.authoritative, ...(issue.locations ?? [])].filter(Boolean).join("\n")}
            title={
              <span class="skill-load-issue__head">
                <span class="skill-load-issue__kind">{t(`skill.issue_kind.${issue.kind}`)}</span>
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
            <SettingsEmpty>
              {t(
                loading() || currentSkillRead()?.inventory.pending || !skillInventoryCurrent()
                  ? "skill.installed_search_reloading"
                  : "skill.installed_search_empty",
              )}
            </SettingsEmpty>
          </div>
        </Show>
        <Show when={matchingInstalledSkills().length > 0}>
          <SettingsSurface class="skill-installed-list">
            <For each={matchingInstalledSkills()}>
              {(item) => {
                const badge = () => skillSourceBadge(item)
                const policyDenied = () => item.policy === "deny"
                const mergedLocations = () =>
                  (item as SkillItem & { merged_locations?: string[] }).merged_locations ?? []
                const mounting = () => mountingSkillNames().has(item.name)
                const mounted = () => isSkillMountedInActiveSquad(item.name)
                const localizedDesc = () => builtinSkillDescription(item)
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
                        <span class="skill-installed-preview" lang={localizedDesc().lang}>
                          {localizedDesc().text}
                        </span>
                      </span>
                      <span style={{ display: "inline-flex", "align-items": "center", gap: "var(--ui-gap-xs)", "flex-shrink": "0" }}>
                        <Show when={policyDenied()}>
                          <Badge tone="bad">{t("settings.product.source_policy_denied")}</Badge>
                        </Show>
                        <Badge tone={badge().tone}>{badge().label}</Badge>
                      </span>
                    </Disclosure.Trigger>
                    <Disclosure.Content>
                      <SettingsRow
                        class="extension-settings-row"
                        desc={
                          <div class="skill-detail-desc-stack">
                            <span lang={localizedDesc().lang}>{localizedDesc().text || ""}</span>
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
                                disabled={!currentMatrix() || !canMutateSkills() || mounting() || mounted() || policyDenied()}
                                aria-busy={mounting() || undefined}
                                aria-label={`${
                                  mounting()
                                    ? t("skill.mounting_to_squad")
                                    : mounted()
                                      ? t("skill.mounted_to_squad")
                                      : t("skill.mount_to_squad")
                                }: ${item.name}`}
                                onClick={(event) => {
                                  const button = event.currentTarget
                                  const hadFocus = document.activeElement === button
                                  const skillName = item.name
                                  const focusSkillSummary = () => {
                                    if (!hadFocus) return
                                    const active = document.activeElement
                                    const lostFocus =
                                      !active ||
                                      active === document.body ||
                                      active === document.documentElement ||
                                      (active === button && button.disabled)
                                    if (!lostFocus) return
                                    const trigger = document.querySelector<HTMLElement>(
                                      `[data-ui="skill-installed-item"][data-skill-name="${CSS.escape(skillName)}"] > summary`,
                                    )
                                    if (trigger?.isConnected) {
                                      trigger.focus({ preventScroll: true })
                                    }
                                  }
                                  const request = handleMountSkillToActiveSquad(item)
                                  queueMicrotask(focusSkillSummary)
                                  void request.then(() => {
                                    queueMicrotask(focusSkillSummary)
                                  })
                                }}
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
                                disabled={!canMutateSkills()}
                                aria-disabled={!canMutateSkills() || undefined}
                                aria-busy={loading() || undefined}
                                aria-label={`${t("skill.update_builtin")}: ${item.name}`}
                                onClick={() => {
                                  if (canMutateSkills()) void handleUpdateSkill(item, "builtin")
                                }}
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
                                disabled={!canMutateSkills() || !packageUpdateServerConfigured()}
                                aria-disabled={!canMutateSkills() || !packageUpdateServerConfigured() || undefined}
                                aria-busy={loading() || undefined}
                                aria-label={`${t("skill.update_server")}: ${item.name}`}
                                title={
                                  packageUpdateServerConfigured()
                                    ? undefined
                                    : t("skill.update_server_not_configured")
                                }
                                onClick={() => {
                                  if (canMutateSkills() && packageUpdateServerConfigured()) {
                                    void handleUpdateSkill(item, "server")
                                  }
                                }}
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
                                disabled={!canMutateSkills()}
                                aria-busy={loading() || undefined}
                                title={t("skill.delete_button_title")}
                                aria-label={`${t("common.delete")}: ${item.name}`}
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
                                aria-label={`${skillOpenLabel(item.location!)}: ${item.name}`}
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
  )
}
