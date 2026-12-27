import { Feedback } from "../ui/Feedback"
import type { MissionSkillSettingsResponse } from "@opencorvus-ai/sdk"
import { For, Show, createMemo, createUniqueId } from "solid-js"
import { matchesSearchTerms } from "../../services/text-search"
import { appStore } from "../../store/app"
import { formatNumber, t } from "../../utils/i18n"
import { missionSkillDescription } from "../../utils/mission-skill-description"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SettingsEmpty, SettingsGroup, SettingsRow, SettingsSurface, SettingsToolbar } from "./layout"
import { type createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"

export type MissionSkillSettingsItem = MissionSkillSettingsResponse["mission_skills"][number]
export type MissionSkillSource = MissionSkillSettingsItem["source"]
export type MissionSkillFilter = "all" | MissionSkillSource

const catalogIssueLabels = {
  invalid_mission_skill: "mission_skill.issue.invalid",
  duplicate_mission_skill: "mission_skill.issue.duplicate",
  mission_skill_shadowed: "mission_skill.issue.shadowed",
  mission_skill_scan_failed: "mission_skill.issue.scan_failed",
} satisfies Record<MissionSkillSettingsResponse["issues"][number]["kind"], string>

export function sourceLabel(source: MissionSkillSource): string {
  if (source === "built_in") return t("mission_skill.source.built_in")
  if (source === "project") return t("mission_skill.source.project")
  return t("mission_skill.source.global")
}

function filterLabel(filter: MissionSkillFilter): string {
  return filter === "all" ? t("mission_skill.filter.all") : sourceLabel(filter)
}

export function MissionSkillCatalog(props: {
  scopedCatalog: () => MissionSkillSettingsResponse | null
  skills: () => readonly MissionSkillSettingsItem[]
  scopeUnavailable: () => boolean
  loading: () => boolean
  readFailure: () => { cause: unknown } | undefined
  projectPicker: ReturnType<typeof createSettingsProjectFolderPicker>
  query: () => string
  setQuery: (value: string) => void
  filter: () => MissionSkillFilter
  setFilter: (value: MissionSkillFilter) => void
  openDetail: (name: string) => void
  panel: () => HTMLDivElement | undefined
  searchInput: () => HTMLInputElement | undefined
  inputRef: (element: HTMLInputElement) => void
}) {
  const {
    scopedCatalog, skills, scopeUnavailable, loading, readFailure, projectPicker, query, setQuery,
    filter, setFilter, openDetail,
  } = props
  const catalogIssues = createMemo(() => scopedCatalog()?.issues ?? [])
  const filteredSkills = createMemo(() => {
    const term = query().trim()
    const source = filter()
    return skills().filter((skill) => {
      if (source !== "all" && skill.source !== source) return false
      return !term || matchesSearchTerms(term, [
        skill.name, missionSkillDescription(skill), skill.description, sourceLabel(skill.source), ...skill.required_tools,
      ])
    })
  })
  const hasNavigableSkills = () => !scopeUnavailable() && filteredSkills().length > 0
  const skillNavigation = createSearchResultNavigation(() => {
    const panel = props.panel()
    if (!hasNavigableSkills() || !panel) return []
    return Array.from(panel.querySelectorAll<HTMLButtonElement>('button[data-ui="mission-skill-item"]:enabled'))
  }, {
    returnToSearch: props.searchInput,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
  })
  const searchKeyboardHintID = `mission-skill-search-keyboard-hint-${createUniqueId()}`
  const scopeStatus = createMemo(() => {
    if (!scopeUnavailable()) return ""
    return t(appStore.connected ? "mission_skill.scope_unavailable" : "mission_skill.scope_disconnected")
  })

  return (
    <>
      <Show when={catalogIssues().length > 0}>
        <Feedback
          tone="warning"
          title={t("mission_skill.issues_title")}
          data-ui="mission-skill-catalog-issues"
          details={catalogIssues().map((issue) => issue.message).join("\n\n")}
        >
          <ul class="mission-skill-catalog-issues">
            <For each={catalogIssues()}>
              {(issue) => (
                <li data-ui="mission-skill-catalog-issue">
                  {t(catalogIssueLabels[issue.kind])}
                  <span>{sourceLabel(issue.source)} · <code>{issue.path}</code></span>
                </li>
              )}
            </For>
          </ul>
        </Feedback>
      </Show>

      <SettingsGroup
        title={t("mission_skill.catalog_title")}
        contentInset
        actions={
          scopedCatalog() ? (
            <Badge tone={filteredSkills().length > 0 ? "accent" : "neutral"}>
              {t("mission_skill.count", { count: formatNumber(filteredSkills().length) })}
            </Badge>
          ) : undefined
        }
      >
        <SettingsSurface class="mission-skill-catalog-surface">
          <SettingsToolbar>
            <SearchField
              clearable
              class="mission-skill-search"
              dataUI="mission-skill-search"
              inputDataUI="mission-skill-search-input"
              clearDataUI="mission-skill-search-clear"
              inputRef={props.inputRef}
              value={query()}
              disabled={scopeUnavailable()}
              placeholder={t("mission_skill.search_placeholder")}
              ariaDescribedBy={hasNavigableSkills() ? searchKeyboardHintID : undefined}
              ariaKeyShortcuts={hasNavigableSkills() ? "ArrowUp ArrowDown" : undefined}
              onValueChange={setQuery}
              resultFocusTarget={skillNavigation.resultFocusTarget}
            />
            <div class="mission-skill-filters" role="toolbar" aria-label={t("mission_skill.filter_label")}>
              <For each={["all", "built_in", "project", "global"] as MissionSkillFilter[]}>
                {(value) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="mission-skill-filter"
                    data-ui="mission-skill-filter"
                    data-filter={value}
                    data-selected={filter() === value ? "true" : undefined}
                    disabled={scopeUnavailable()}
                    aria-pressed={filter() === value}
                    onClick={() => setFilter(value)}
                  >
                    {filterLabel(value)}
                  </Button>
                )}
              </For>
            </div>
            <Show when={hasNavigableSkills()}>
              <p id={searchKeyboardHintID} class="mission-skill-search-hint">{t("settings.search_paged_keyboard_hint")}</p>
            </Show>
          </SettingsToolbar>

          <Show
            when={!scopeStatus()}
            fallback={
              <Feedback
                tone={appStore.connected ? "info" : "warning"}
                title={t("mission_skill.scope_unavailable_title")}
                actions={appStore.connected ? <SettingsProjectFolderButton picker={projectPicker} primary /> : undefined}
              >
                {scopeStatus()}
              </Feedback>
            }
          >
            <Show when={!loading() || scopedCatalog()} fallback={
              <Show when={!readFailure()}><SettingsEmpty>{t("common.loading")}</SettingsEmpty></Show>
            }>
              <Show
                when={skills().length > 0}
                fallback={
                  <Show when={scopedCatalog()}>
                    <SettingsEmpty>{t("mission_skill.empty")}</SettingsEmpty>
                  </Show>
                }
              >
                <Show
                  when={filteredSkills().length > 0}
                  fallback={<SettingsEmpty>{t("mission_skill.no_results")}</SettingsEmpty>}
                >
                  <div class="mission-skill-browser">
                    <SettingsSurface class="mission-skill-list">
                      <For each={filteredSkills()}>
                        {(skill) => (
                          <SettingsRow
                            as="button"
                            class="mission-skill-item"
                            data-ui="mission-skill-item"
                            data-skill-name={skill.name}
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            interactive
                            leading={<Icon name="workflow" />}
                            title={skill.name}
                            desc={missionSkillDescription(skill)}
                            meta={
                              <>
                                <Badge tone="neutral" size="sm">
                                  {sourceLabel(skill.source)}
                                </Badge>
                              </>
                            }
                            actions={<Icon name="chevron" />}
                            onKeyDown={skillNavigation.handleResultKeyDown}
                            onClick={() => openDetail(skill.name)}
                          />
                        )}
                      </For>
                    </SettingsSurface>
                  </div>
                </Show>
              </Show>
            </Show>
          </Show>
        </SettingsSurface>
      </SettingsGroup>
    </>
  )
}
