import { createEffect, createSignal, onCleanup } from "solid-js"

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

export function trackUnsavedExitGuard(key: string, dirty: () => boolean): void {
  createEffect(() => setUnsavedExitGuardState(key, dirty()))
  onCleanup(() => setUnsavedExitGuardState(key, false))
}

export function hasUnsavedSettingsDrafts(): boolean {
  return [...dirtyGuardKeys()].some(key => key.startsWith("settings:"))
}

export function hasUnsavedPageChanges(hasDirtyFiles: boolean): boolean {
  return hasDirtyFiles || dirtyGuardKeys().size > 0
}

export function activeUnsavedExitGuardKeys(): readonly string[] {
  return [...dirtyGuardKeys()].sort()
}

export function resetUnsavedExitGuardForTest(): void {
  setDirtyGuardKeys(new Set<string>())
}
