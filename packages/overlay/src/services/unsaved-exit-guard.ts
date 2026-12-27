import { createSignal } from "solid-js"

const [dirtyGuardKeys, setDirtyGuardKeys] = createSignal<ReadonlySet<string>>(new Set())

/**
 * Register or clear a named unsaved-draft source for the browser page exit
 * (`beforeunload`) guard.
 */
export function setUnsavedExitGuardState(key: string, dirty: boolean): void {
  const normalized = key.trim()
  if (!normalized) return
  setDirtyGuardKeys((previous) => {
    const hasKey = previous.has(normalized)
    if (dirty === hasKey) return previous
    const next = new Set(previous)
    if (dirty) next.add(normalized)
    else next.delete(normalized)
    return next
  })
}

export function hasUnsavedSettingsDrafts(): boolean {
  return dirtyGuardKeys().size > 0
}

export function hasUnsavedPageChanges(hasDirtyFiles: boolean): boolean {
  return hasDirtyFiles || hasUnsavedSettingsDrafts()
}

export function activeUnsavedExitGuardKeys(): readonly string[] {
  return [...dirtyGuardKeys()].sort()
}

export function resetUnsavedExitGuardForTest(): void {
  setDirtyGuardKeys(new Set<string>())
}
