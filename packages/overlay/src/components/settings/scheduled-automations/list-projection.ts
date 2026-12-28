import { createMemo, createSignal } from "solid-js"
import { parseAutomationRecurrence } from "../../../services/automation-recurrence"
import { type AutomationRunView, type AutomationView } from "../../../services/automations"
import { localeTag, t } from "../../../utils/i18n"
import { buildDisambiguatedTitleParts, type DisambiguatedTitleParts } from "../../../utils/task-display-title"
import { formatLocalizedSessionTitle } from "../../../utils/session-title"
import { projectDirectoryHints } from "../../../utils/project-directory"
import { matchesSearchTerms } from "../../../services/text-search"
import {
  type AutomationFilter, type AutomationScopeFilter, type ScheduledAutomationsController,
  recurrenceSummary,
} from "./model"

export function createAutomationListProjection(
  automations: () => AutomationView[],
  projectsByID: ScheduledAutomationsController["projectsByID"],
  projectRead: ScheduledAutomationsController["projectRead"],
) {
  const projectHints = createMemo(() => projectDirectoryHints([...projectsByID().values()]))
  const projectListFormat = createMemo(() => new Intl.ListFormat(localeTag(), { style: "short" }))
  const [search, setSearch] = createSignal("")
  const [filter, setFilter] = createSignal<AutomationFilter>("all")
  const [scopeFilter, setScopeFilter] = createSignal<AutomationScopeFilter>("all")
  const scopedAutomations = createMemo(() => automations().filter((automation) =>
    (filter() === "all" || automation.status === filter()) &&
    (scopeFilter() === "all" || automation.target.scope === scopeFilter()),
  ))
  const searchQuery = () => search().trim()
  const projectSearchIncomplete = () => Boolean(searchQuery()) && projectRead().status !== "ready" &&
    scopedAutomations().some(({ target }) => target.scope === "project")
  const sessionTitles = createMemo(() => {
    const owners = new Map<string, Set<string>>()
    for (const { targetSession } of automations()) {
      if (!targetSession) continue
      const localized = targetSession.title ? formatLocalizedSessionTitle(targetSession.title) : ""
      const matches = owners.get(localized) ?? new Set<string>()
      matches.add(targetSession.id)
      owners.set(localized, matches)
    }
    return owners
  })
  const displayNamePartsByID = createMemo(() =>
    buildDisambiguatedTitleParts(automations().map((item) => ({ id: item.id, title: item.name }))),
  )
  function displayNameParts(automation: AutomationView): DisambiguatedTitleParts {
    return displayNamePartsByID().get(automation.id) ?? { base: automation.name, full: automation.name }
  }
  function displayName(automation: AutomationView): string {
    return displayNameParts(automation).full
  }
  const filteredAutomations = createMemo(() => {
    const query = searchQuery()
    if (!query) return scopedAutomations()
    return scopedAutomations().filter((automation) => {
      const { name, prompt, recurrence, target, targetSession } = automation
      const parsed = parseAutomationRecurrence(recurrence)
      const wallTime = parsed.preset === "custom" ? undefined : parsed.time
      const resolvedDisplayName = displayName(automation)
      const fields = [name, resolvedDisplayName, prompt, recurrenceSummary(parsed), recurrence, wallTime]
      if (target.scope === "session") {
        const localizedTitle = targetSession?.title ? formatLocalizedSessionTitle(targetSession.title) : undefined
        fields.push(target.sessionId, targetSession?.title, localizedTitle, targetSession?.directory)
      } else if (target.scope === "project") {
        for (const id of target.projectIds) {
          const project = projectsByID().get(id)
          fields.push(id, project?.name, project?.directory)
        }
      }
      return matchesSearchTerms(query, fields)
    })
  })
  function projectTargetLabel(id: string): string {
    const project = projectsByID().get(id)
    if (!project) return id
    const hint = projectHints().get(project.directory)
    return hint ? t("automations.project_target_with_hint", { name: project.name, directory: hint }) : project.name
  }

  function targetLabel({ target, targetSession }: AutomationView): string {
    if (target.scope === "session") {
      if (!targetSession) return t("automations.session_target_with_id", {
        name: t("automations.session_target_unavailable"), session: target.sessionId,
      })
      const rawTitle = targetSession.title
      if (!rawTitle.trim()) return t("automations.session_target_exact", { session: target.sessionId })
      const title = formatLocalizedSessionTitle(rawTitle)
      return (sessionTitles().get(title)?.size ?? 0) > 1
        ? t("automations.session_target_with_id", { name: title, session: target.sessionId }) : title
    }
    if (target.scope === "global") return t("automations.scope.global")
    return projectListFormat().format(target.projectIds.map(projectTargetLabel))
  }

  function runProjectLabel(run: AutomationRunView): string | undefined {
    return run.targetScope === "project" && run.targetProjectId
      ? projectTargetLabel(run.targetProjectId)
      : undefined
  }
  function deletionLabel(automation: AutomationView): string {
    const name = displayName(automation)
    return automation.target.scope === "global"
      ? t("automations.delete_named", { name })
      : t("automations.delete_named_in_target", { name, target: targetLabel(automation) })
  }
  const filtersActive = createMemo(() => Boolean(searchQuery()) || filter() !== "all" || scopeFilter() !== "all")

  return {
    filteredAutomations, filtersActive, search, setSearch, filter, setFilter, scopeFilter, setScopeFilter,
    displayName, displayNameParts, targetLabel, runProjectLabel, deletionLabel, projectSearchIncomplete,
  }
}
