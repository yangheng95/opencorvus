import type { ExpertSquadConfiguration } from "../../../services/expert-squad"
import { setUnsavedExitGuardState } from "../../../services/unsaved-exit-guard"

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
      if (typeof value === "boolean" && value !== field.value) updates[field.key] = value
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

export function shouldRestoreSquadConfigurationFocus(state: {
  hadTriggerFocus: boolean
  activeTag: string | null
  activeConnected: boolean
  activeDisabled: boolean
}): boolean {
  if (!state.hadTriggerFocus) return false
  const tag = state.activeTag?.toUpperCase() ?? null
  return !tag || tag === "BODY" || tag === "HTML" || !state.activeConnected || state.activeDisabled
}

export interface RetainedSquadConfigDraft {
  revision: number
  edits: Record<string, { type: ConfigurationField["type"]; value: string | boolean | undefined; clear: boolean }>
}

export function retainSquadConfigurationEdits(
  fields: readonly ConfigurationField[],
  values: Record<string, string | boolean | undefined>,
  clears: Record<string, boolean>,
  revision: number,
): RetainedSquadConfigDraft | undefined {
  const updates = collectSquadConfigurationUpdates(fields, values, clears)
  const edits = fields.filter(field => Object.hasOwn(updates, field.key)).map(({ key, type }) =>
    [key, { type, value: values[key], clear: Boolean(clears[key]) }] as const)
  return edits.length ? { revision, edits: Object.fromEntries(edits) } : undefined
}

export function mergeSquadConfigurationDraft(
  fields: readonly ConfigurationField[],
  retained?: RetainedSquadConfigDraft,
) {
  const values: Record<string, string | boolean | undefined> = {}
  const clears: Record<string, boolean> = {}
  for (const field of fields) {
    const edit = retained?.edits[field.key]
    const saved = field.value ?? (field.type === "boolean" ? undefined : "")
    values[field.key] = edit?.type === field.type ? edit.value : saved
    if (edit?.type === field.type && edit.clear) clears[field.key] = true
  }
  return { values, clears }
}

const retainedSquadConfigDrafts = new Map<string, RetainedSquadConfigDraft>()

function syncSquadConfigExitGuard(): void {
  setUnsavedExitGuardState("settings:expert-squad-config", retainedSquadConfigDrafts.size > 0)
}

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
    syncSquadConfigExitGuard()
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
  retainedSquadConfigDrafts.set(retainedSquadConfigDraftKey(identity, selection), draft)
  syncSquadConfigExitGuard()
}

export function clearRetainedSquadConfigDraft(identity: string, selection: string): void {
  if (!identity || !selection) return
  retainedSquadConfigDrafts.delete(retainedSquadConfigDraftKey(identity, selection))
  syncSquadConfigExitGuard()
}

export function clearAllRetainedSquadConfigDrafts(): void {
  retainedSquadConfigDrafts.clear()
  syncSquadConfigExitGuard()
}

export function hasRetainedSquadConfigDrafts(revision?: number): boolean {
  if (revision !== undefined) {
    let pruned = false
    for (const [key, entry] of retainedSquadConfigDrafts.entries()) {
      if (entry.revision !== revision) {
        retainedSquadConfigDrafts.delete(key)
        pruned = true
      }
    }
    if (pruned) syncSquadConfigExitGuard()
  }
  return retainedSquadConfigDrafts.size > 0
}
