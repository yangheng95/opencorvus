import type { ExpertSquadConfiguration } from "../../../services/expert-squad"

type ConfigurationField = ExpertSquadConfiguration["fields"][number]

export function collectSquadConfigurationUpdates(
  fields: readonly ConfigurationField[],
  values: Readonly<Record<string, string | boolean | undefined>>,
  clears: Readonly<Record<string, boolean | undefined>>,
): Record<string, string | boolean | null> {
  const updates: Record<string, string | boolean | null> = {}
  for (const field of fields) {
    const value = values[field.key]
    if (clears[field.key]) {
      updates[field.key] = null
    } else if (field.type === "secret") {
      if (typeof value === "string" && value.trim().length > 0) updates[field.key] = value
    } else if (field.type === "boolean") {
      const next = Boolean(value)
      const saved = field.value === true
      if (next !== saved) updates[field.key] = next
    } else {
      const next = typeof value === "string" ? value : ""
      const saved = typeof field.value === "string" ? field.value : ""
      if (next.trim() !== saved.trim()) {
        updates[field.key] = next.trim().length > 0 ? next : null
      }
    }
  }
  return updates
}

export function isSquadConfigurationInvalid(
  configuration: Pick<ExpertSquadConfiguration, "fields"> | null | undefined,
  values: Readonly<Record<string, string | boolean | undefined>>,
  clears: Readonly<Record<string, boolean | undefined>>,
): boolean {
  if (!configuration) return true
  return configuration.fields.some((field) => {
    if (!field.required || field.type === "boolean") return false
    if (clears[field.key] === true) return false
    const value = values[field.key]
    const empty = typeof value !== "string" || value.trim() === ""
    if (field.type === "secret") return !field.configured && empty
    return empty
  })
}

export function canSaveSquadConfiguration(
  configuration: Pick<ExpertSquadConfiguration, "fields"> | null | undefined,
  values: Readonly<Record<string, string | boolean | undefined>>,
  clears: Readonly<Record<string, boolean | undefined>>,
  busy: boolean,
): boolean {
  if (busy || !configuration) return false
  if (isSquadConfigurationInvalid(configuration, values, clears)) return false
  return Object.keys(collectSquadConfigurationUpdates(configuration.fields, values, clears)).length > 0
}

export interface RetainedSquadConfigDraft {
  revision: number
  values: Record<string, string | boolean>
  clears: Record<string, boolean>
}

const retainedSquadConfigDrafts = new Map<string, RetainedSquadConfigDraft>()

function retainedSquadConfigDraftKey(identity: string, selection: string): string {
  return `${identity}\u0000${selection}`
}

export function getRetainedSquadConfigDraft(
  identity: string,
  selection: string,
  revision: number,
): RetainedSquadConfigDraft | undefined {
  if (!identity || !selection) return undefined
  const key = retainedSquadConfigDraftKey(identity, selection)
  const entry = retainedSquadConfigDrafts.get(key)
  if (!entry) return undefined
  if (entry.revision !== revision) {
    retainedSquadConfigDrafts.delete(key)
    return undefined
  }
  return entry
}

export function setRetainedSquadConfigDraft(
  identity: string,
  selection: string,
  draft: RetainedSquadConfigDraft,
): void {
  if (!identity || !selection) return
  retainedSquadConfigDrafts.set(retainedSquadConfigDraftKey(identity, selection), {
    revision: draft.revision,
    values: { ...draft.values },
    clears: { ...draft.clears },
  })
}

export function clearRetainedSquadConfigDraft(identity: string, selection: string): void {
  if (!identity || !selection) return
  retainedSquadConfigDrafts.delete(retainedSquadConfigDraftKey(identity, selection))
}

export function clearAllRetainedSquadConfigDrafts(): void {
  retainedSquadConfigDrafts.clear()
}
