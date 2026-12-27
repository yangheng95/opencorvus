import { t } from "../utils/i18n"
import type {
  ExpertSquadCatalog,
  ExpertSquadCatalogPage,
  ExpertSquadInspection,
  ExpertSquadOption,
} from "./expert-squad"
import type { MissionSkillCatalogResponse } from "@opencorvus-ai/sdk"
import type { ConversationCapabilitySettings } from "./conversation-capability"
import type { GlobalComposerReferencesResponse } from "./global-composer-references"

export interface ComposerExpertSquadPackage {
  readonly name: string
  readonly revision: ExpertSquadCatalog["active"]["package_revision"]
}

interface ComposerSkillOption {
  name: string
  description?: string
}

interface ComposerReferenceCatalogProblem {
  source:
    | "load"
    | "expert-squads"
    | "squad-page"
    | "active-inspection"
    | "skills"
    | "mission-skills"
    | "chat-skills"
    | "squad-search"
  kind: "request-failed" | "catalog-issue"
  message: string
}

export interface ComposerExpertSquadSearch {
  query: string
  status: "pending" | "ready" | "failed"
  matchingIDs: readonly string[]
  nextCursor?: string
  loadingMoreExpertSquads?: boolean
}

export interface ComposerExpertSquadCatalogSnapshot {
  requestKey: string
  squads: ExpertSquadOption[]
  search: ComposerExpertSquadSearch
  skills: ComposerSkillOption[]
  chatSkills: ComposerSkillOption[]
  missionSkills: ComposerSkillOption[]
  activeID: string
  activePackage: ComposerExpertSquadPackage | null
  problems: readonly ComposerReferenceCatalogProblem[]
}

const EMPTY_COMPOSER_EXPERT_SQUAD_CATALOG: ComposerExpertSquadCatalogSnapshot = {
  requestKey: "",
  squads: [],
  search: { query: "", status: "pending", matchingIDs: [] },
  skills: [],
  chatSkills: [],
  missionSkills: [],
  activeID: "",
  activePackage: null,
  problems: [],
}

function requestProblem(
  source: ComposerReferenceCatalogProblem["source"],
  reason: unknown,
): ComposerReferenceCatalogProblem {
  return { source, kind: "request-failed", message: reason instanceof Error ? reason.message : String(reason) }
}

export function composerReferenceCatalogError(snapshot: ComposerExpertSquadCatalogSnapshot): string {
  return snapshot.problems.map(({ source, message }) =>
    t("chat.reference.problem", { source: t(`chat.reference.source.${source}`), message }),
  ).join("\n")
}

function activeCatalogFacts(catalog: ExpertSquadCatalog) {
  const uniqueSkills = new Map<string, ComposerSkillOption>()
  for (const grant of catalog.active_skill_projection.production_grants) {
    if (uniqueSkills.has(grant.skill.name)) continue
    uniqueSkills.set(grant.skill.name, { name: grant.skill.name, description: grant.skill.description })
  }
  return {
    activeID: catalog.active.effective.trim(),
    activePackage: { name: catalog.active.name, revision: { ...catalog.active.package_revision } },
    skills: [...uniqueSkills.values()],
  }
}

export function createComposerReferenceCatalogSnapshotFromSettled(
  requestKey: string,
  previous: ComposerExpertSquadCatalogSnapshot,
  results: {
    catalog: PromiseSettledResult<ExpertSquadCatalog>
    squads: PromiseSettledResult<ExpertSquadCatalogPage>
    missionSkills: PromiseSettledResult<MissionSkillCatalogResponse>
    chatCapability: PromiseSettledResult<ConversationCapabilitySettings>
    activeInspection: PromiseSettledResult<ExpertSquadInspection>
  },
): ComposerExpertSquadCatalogSnapshot {
  const key = requestKey.trim()
  if (!key) throw new Error("composer reference catalog requires a request key")
  const current = previous.requestKey === key ? previous : { ...EMPTY_COMPOSER_EXPERT_SQUAD_CATALOG, requestKey: key }
  const problems: ComposerReferenceCatalogProblem[] = []
  let squads = current.squads
  let skills = current.skills
  let activeID = current.activeID
  let activePackage: ComposerExpertSquadPackage | null = null
  let missionSkills = current.missionSkills
  let chatSkills = current.chatSkills

  if (results.catalog.status === "fulfilled") {
    try {
      const catalog = results.catalog.value
      const facts = activeCatalogFacts(catalog)
      activePackage = facts.activePackage
      skills = facts.skills
      activeID = facts.activeID
      squads = mergeComposerExpertSquadOptions(
        results.squads.status === "fulfilled" ? results.squads.value.entries : [],
        results.activeInspection.status === "fulfilled" ? [results.activeInspection.value] : [],
        [activeID],
      )
    } catch (error) {
      squads = []
      skills = []
      activeID = ""
      activePackage = null
      problems.push(requestProblem("expert-squads", error))
    }
  } else {
    squads = []
    skills = []
    activeID = ""
    activePackage = null
    problems.push(requestProblem("expert-squads", results.catalog.reason))
  }
  if (results.squads.status === "rejected") problems.push(requestProblem("squad-page", results.squads.reason))
  if (results.catalog.status === "fulfilled" && results.activeInspection.status === "rejected") {
    problems.push(requestProblem("active-inspection", results.activeInspection.reason))
  }

  if (results.missionSkills.status === "fulfilled") {
    missionSkills = results.missionSkills.value.mission_skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
    }))
    problems.push(
      ...results.missionSkills.value.issues.map(
        (issue): ComposerReferenceCatalogProblem => ({
          source: "mission-skills",
          kind: "catalog-issue",
          message: issue.message,
        }),
      ),
    )
  } else {
    missionSkills = []
    problems.push(requestProblem("mission-skills", results.missionSkills.reason))
  }

  if (results.chatCapability.status === "fulfilled") {
    const blockedSources = new Set(["explicit_disabled", "policy_denied", "incompatible"])
    const blockedRefs = new Set(
      results.chatCapability.value.skills.items
        .filter((item) => item.override === "disabled" || blockedSources.has(item.source))
        .map((item) => item.ref),
    )
    chatSkills = results.chatCapability.value.skills.installed
      .filter((skill) => !blockedRefs.has(skill.name))
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
      }))
  } else {
    chatSkills = []
    problems.push(requestProblem("chat-skills", results.chatCapability.reason))
  }

  return {
    requestKey: key,
    squads,
    search: {
      query: "",
      status: activePackage && results.squads.status === "fulfilled" ? "ready" : "failed",
      nextCursor: results.squads.status === "fulfilled" ? results.squads.value.next_cursor ?? undefined : undefined,
      matchingIDs:
        results.squads.status === "fulfilled"
          ? results.squads.value.entries
              .filter((entry) => squads.some((squad) => squad.id === entry.id))
              .map((entry) => entry.id)
          : [],
    },
    skills,
    chatSkills,
    missionSkills,
    activeID,
    activePackage,
    problems,
  }
}

export function mergeExpertSquadPage(
  page: ExpertSquadCatalogPage,
  current: readonly ExpertSquadOption[],
  selectedIDs: readonly string[],
  previousMatches: readonly string[] = [],
) {
  const previous = new Set(previousMatches)
  const matches = new Map(current.filter(option => previous.has(option.id)).map(option => [option.id, option]))
  for (const entry of page.entries) matches.set(entry.id, entry)
  return {
    options: mergeComposerExpertSquadOptions([...matches.values()], current, selectedIDs),
    matchingIDs: [...matches.keys()],
    nextCursor: page.next_cursor ?? undefined,
  }
}

export function hasMoreExpertSquads(search: ComposerExpertSquadSearch, query: string) {
  return search.status === "ready" && search.query === query.trim() && !!search.nextCursor
}

export function beginComposerExpertSquadSearch(
  snapshot: ComposerExpertSquadCatalogSnapshot,
  requestKey: string,
  query: string,
  cursor?: string,
): ComposerExpertSquadCatalogSnapshot {
  if (snapshot.requestKey !== requestKey) return snapshot
  if (cursor && (!hasMoreExpertSquads(snapshot.search, query) || snapshot.search.nextCursor !== cursor ||
    snapshot.search.loadingMoreExpertSquads)) return snapshot
  return {
    ...snapshot,
    search: cursor ? { ...snapshot.search, loadingMoreExpertSquads: true }
      : { query: query.trim(), status: "pending", matchingIDs: [] },
    problems: snapshot.problems.filter((problem) => problem.source !== "squad-search"),
  }
}

export function updateComposerExpertSquadSearch(
  snapshot: ComposerExpertSquadCatalogSnapshot,
  requestKey: string,
  query: string,
  result: PromiseSettledResult<ExpertSquadCatalogPage>,
  selectedExpertSquadIDs: readonly string[] = [],
  cursor?: string,
): ComposerExpertSquadCatalogSnapshot {
  if (snapshot.requestKey !== requestKey || snapshot.search.query !== query.trim()) return snapshot
  if (cursor && (!snapshot.search.loadingMoreExpertSquads || snapshot.search.nextCursor !== cursor)) return snapshot
  const problems = snapshot.problems.filter((problem) => problem.source !== "squad-search")
  if (result.status === "rejected") {
    return {
      ...snapshot,
      search: cursor ? { ...snapshot.search, loadingMoreExpertSquads: false }
        : { query: query.trim(), status: "failed", matchingIDs: [] },
      problems: [...problems, requestProblem("squad-search", result.reason)],
    }
  }
  const { options, ...page } = mergeExpertSquadPage(
    result.value, snapshot.squads, [snapshot.activeID, ...selectedExpertSquadIDs],
    cursor ? snapshot.search.matchingIDs : [],
  )
  return {
    ...snapshot,
    search: { query: query.trim(), status: "ready", ...page },
    squads: options,
    problems,
  }
}

export function shouldSyncComposerReferenceSquadSearch(
  search: ComposerExpertSquadSearch,
  query: string,
): boolean {
  return search.query !== query.trim()
}

export function shouldResetComposerExpertSquadSearch(
  previousQuery: string,
  search: ComposerExpertSquadSearch,
): boolean {
  return previousQuery.trim().length > 0 && (search.query !== "" || search.status === "pending")
}

export function mergeComposerExpertSquadOptions(
  page: readonly ExpertSquadOption[],
  current: readonly ExpertSquadOption[],
  preservedIDs: readonly string[],
): ExpertSquadOption[] {
  const preserved = new Set(preservedIDs.map((id) => id.trim()).filter(Boolean))
  const merged = new Map(page.map((entry) => [entry.id, entry]))
  for (const entry of current) {
    if (preserved.has(entry.id) && !merged.has(entry.id)) merged.set(entry.id, entry)
  }
  return [...merged.values()]
}

export function createGlobalComposerReferenceCatalogSnapshot(
  requestKey: string,
  catalog: GlobalComposerReferencesResponse,
): ComposerExpertSquadCatalogSnapshot {
  const key = requestKey.trim()
  if (!key) throw new Error("global composer reference catalog requires a request key")
  const skills = catalog.skills.skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
  }))
  return {
    requestKey: key,
    squads: catalog.expert_squads.page.entries,
    search: {
      query: "", status: "ready", matchingIDs: catalog.expert_squads.page.entries.map((entry) => entry.id),
      nextCursor: catalog.expert_squads.page.next_cursor ?? undefined,
    },
    skills,
    chatSkills: skills,
    missionSkills: catalog.mission_skills.mission_skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
    })),
    activeID: "",
    activePackage: null,
    problems: [
      ...catalog.skills.issues.map(
        (issue): ComposerReferenceCatalogProblem => ({
          source: "skills",
          kind: "catalog-issue",
          message: issue.message,
        }),
      ),
      ...catalog.mission_skills.issues.map(
        (issue): ComposerReferenceCatalogProblem => ({
          source: "mission-skills",
          kind: "catalog-issue",
          message: issue.message,
        }),
      ),
    ],
  }
}

export function failedComposerReferenceCatalogSnapshot(
  requestKey: string,
  error: string,
): ComposerExpertSquadCatalogSnapshot {
  const key = requestKey.trim()
  if (!key) throw new Error("composer reference catalog failure requires a request key")
  return {
    requestKey: key,
    squads: [],
    search: { query: "", status: "failed", matchingIDs: [] },
    skills: [],
    chatSkills: [],
    missionSkills: [],
    activeID: "",
    activePackage: null,
    problems: [requestProblem("load", error.trim() || "Composer reference catalog unavailable")],
  }
}

export function composerExpertSquadCatalogForRequest(
  snapshot: ComposerExpertSquadCatalogSnapshot,
  requestKey: string,
): ComposerExpertSquadCatalogSnapshot {
  const key = requestKey.trim()
  return key && snapshot.requestKey === key ? snapshot : EMPTY_COMPOSER_EXPERT_SQUAD_CATALOG
}

export function emptyComposerExpertSquadCatalog(): ComposerExpertSquadCatalogSnapshot {
  return EMPTY_COMPOSER_EXPERT_SQUAD_CATALOG
}
