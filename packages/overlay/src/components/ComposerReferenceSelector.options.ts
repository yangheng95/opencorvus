import { createMemo } from "solid-js"
import type { VisibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import type { ExpertSquadOption } from "../services/expert-squad"
import type { ComposerExpertSquadSearch } from "../services/composer-expert-squad-catalog"
import type { ComposerMentionKind } from "../services/composer-mention"
import { fuzzySearch } from "../services/fuzzy-search"
import { matchesSearchTerms } from "../services/text-search"
import { localeTag, t } from "../utils/i18n"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { missionSkillDescription } from "../utils/mission-skill-description"

export interface ComposerReferenceSkillOption {
  name: string
  description?: string
}

export interface ComposerReferenceOption {
  key: string
  kind: ComposerMentionKind
  id: string
  label: string
  description?: string
  sourceDescription?: string
  typeLabel: string
  systemRole?: "expert_squad_generator"
  outsideSearch?: boolean
  uninstalled?: boolean
}

export interface ComposerReferenceGroup {
  kind: "skills" | "expert-squads"
  label: string
  options: ComposerReferenceOption[]
}

export interface ReferenceOptionsInput {
  skills: readonly ComposerReferenceSkillOption[]
  missionSkills: readonly ComposerReferenceSkillOption[]
  expertSquads: readonly ExpertSquadOption[]
  expertSquadSearch: ComposerExpertSquadSearch
  launchReferences: VisibleComposerReferences
}

export function createReferenceOptions(props: ReferenceOptionsInput, query: () => string) {
  const skillOptions = createMemo<ComposerReferenceOption[]>(() => [
    ...props.skills.map((skill) => ({
      key: `skill:${skill.name}`,
      kind: "skill" as const,
      id: skill.name,
      label: skill.name,
      description: skill.description,
      typeLabel: t("chat.references.skill"),
    })),
    ...props.missionSkills.map((skill) => ({
      key: `mission-skill:${skill.name}`,
      kind: "mission-skill" as const,
      id: skill.name,
      label: skill.name,
      description: missionSkillDescription(skill),
      sourceDescription: skill.description,
      typeLabel: t("mission_skill.label"),
    })),
  ])
  const squadOptions = createMemo<ComposerReferenceOption[]>(() =>
    props.expertSquads.map((squad) => ({
      key: `squad:${squad.id}`,
      kind: "squad" as const,
      id: squad.id,
      label: squad.name,
      description: expertSquadDescription(squad),
      typeLabel: t("chat.references.expert_squad"),
      systemRole: squad.system_role,
    })),
  )
  const selectedKeys = createMemo(() => {
    const references = props.launchReferences
    return new Set([
      ...references.skillNames.map((name) => `skill:${name}`),
      ...references.missionSkillNames.map((name) => `mission-skill:${name}`),
      ...references.expertSquadIDs.map((id) => `squad:${id}`),
    ])
  })
  const selectedCount = createMemo(() => selectedKeys().size)
  const selectedCountText = createMemo(() => new Intl.NumberFormat(localeTag()).format(selectedCount()))
  const filteredSkillOptions = createMemo(() => {
    const options = skillOptions()
    const text = query()
    const nameMatches = fuzzySearch(options, text, (option) => option.label)
    if (!text.trim()) return nameMatches
    const descriptionMatches = options.filter((option) =>
      option.kind === "mission-skill" &&
      !nameMatches.includes(option) &&
      matchesSearchTerms(text, [option.description, option.sourceDescription]),
    )
    return [...nameMatches, ...descriptionMatches]
  })
  const squadSearchCurrent = () => props.expertSquadSearch.query === query().trim()
  const squadSearchLoading = () => !squadSearchCurrent() || props.expertSquadSearch.status === "pending"
  const squadSearchReady = () => squadSearchCurrent() && props.expertSquadSearch.status === "ready"
  const matchingSquadIDs = () => squadSearchReady() ? props.expertSquadSearch.matchingIDs : []
  const retainedSquadIDs = createMemo<readonly string[]>(() => {
    const matching = new Set(matchingSquadIDs())
    return props.launchReferences.expertSquadIDs.filter((id) => !matching.has(id))
  }, [], {
    // Changing a selected value must not rebuild the listbox collection of matching options.
    equals: (previous, next) => previous.length === next.length && previous.every((id, index) => id === next[index]),
  })
  const filteredSquadOptions = createMemo<ComposerReferenceOption[]>(() => {
    const options = squadOptions()
    const byID = new Map(options.map((option) => [option.id, option]))
    const retained = new Set(retainedSquadIDs())
    const catalogLoaded = props.expertSquads.length > 0 && squadSearchReady()
    const missingRetained: ComposerReferenceOption[] = catalogLoaded
      ? retainedSquadIDs()
          .filter((id) => !byID.has(id))
          .map((id) => ({
            key: `squad:${id}`,
            kind: "squad" as const,
            id,
            label: id,
            description: t("chat.references.uninstalled_description"),
            typeLabel: t("chat.references.expert_squad"),
            uninstalled: true,
          }))
      : []
    return [
      ...missingRetained,
      ...matchingSquadIDs().flatMap((id) => {
        const option = byID.get(id)
        return option ? [option] : []
      }),
      ...options
        .filter((option) => retained.has(option.id))
        .map((option) => ({
          ...option,
          outsideSearch: squadSearchReady(),
        })),
    ]
  })
  const editableGroups = createMemo<ComposerReferenceGroup[]>(() => [
    ...(filteredSkillOptions().length > 0
      ? [{ kind: "skills" as const, label: t("chat.references.skills"), options: filteredSkillOptions() }]
      : []),
    ...(filteredSquadOptions().length > 0
      ? [
          {
            kind: "expert-squads" as const,
            label: t("chat.references.expert_squads"),
            options: filteredSquadOptions(),
          },
        ]
      : []),
  ])
  const visibleReferenceOptions = createMemo(() => editableGroups().flatMap((group) => group.options))
  const selectedVisibleKeys = createMemo(() =>
    visibleReferenceOptions()
      .filter((option) => selectedKeys().has(option.key))
      .map((option) => option.key),
  )
  const readOnlyOptions = createMemo<ComposerReferenceOption[]>(() => {
    const byKey = new Map([...skillOptions(), ...squadOptions()].map((option) => [option.key, option]))
    return [...selectedKeys()].map(
      (key) =>
        byKey.get(key) ?? {
          key,
          kind: key.slice(0, key.indexOf(":")) as ComposerMentionKind,
          id: key.slice(key.indexOf(":") + 1),
          label: key.slice(key.indexOf(":") + 1),
          typeLabel: key.startsWith("squad:")
            ? t("chat.references.expert_squad")
            : key.startsWith("mission-skill:")
              ? t("mission_skill.label")
              : t("chat.references.skill"),
        },
    )
  })

  return {
    skillOptions, squadOptions, selectedKeys, selectedCount, selectedCountText, filteredSkillOptions,
    squadSearchLoading, retainedSquadIDs, filteredSquadOptions, editableGroups, visibleReferenceOptions, selectedVisibleKeys, readOnlyOptions,
  }
}
