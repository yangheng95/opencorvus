// Native child surfaces such as the Browser preview are operating-system-level
// windows and therefore sit above host Hypertext Markup Language (HTML). This
// service is the single owner-aware lifecycle for occluding them behind HTML
// Settings and dialog surfaces.

export type NativeSurfaceOcclusionHooks = {
  hide: () => Promise<void>
  restore: () => Promise<void>
}

const surfaceHooks = new Set<NativeSurfaceOcclusionHooks>()
const hiddenSurfaces = new Set<NativeSurfaceOcclusionHooks>()
const activeOwners = new Set<string>()
let restorationOwner: string | undefined
let transitionTail = Promise.resolve()

function requireOwner(owner: string): string {
  const value = owner.trim()
  if (!value) throw new Error("Native surface occlusion owner is required")
  return value
}

function runTransition<T>(operation: () => Promise<T>): Promise<T> {
  const previous = transitionTail
  let release: () => void = () => undefined
  transitionTail = new Promise<void>((resolve) => {
    release = resolve
  })
  return previous.then(operation).finally(release)
}

async function restorePending(): Promise<void> {
  if (!restorationOwner) return
  const errors: unknown[] = []
  for (const hooks of [...hiddenSurfaces].reverse()) {
    if (!surfaceHooks.has(hooks)) continue
    try {
      await hooks.restore()
      hiddenSurfaces.delete(hooks)
    } catch (error) {
      if (surfaceHooks.has(hooks)) errors.push(error)
    }
  }
  if (!hiddenSurfaces.size) restorationOwner = undefined
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, "Native surface restore failed")
}

export function retryNativeSurfaceRestoration(): Promise<void> {
  return runTransition(restorePending)
}

async function hideSurface(hooks: NativeSurfaceOcclusionHooks) {
  if (hiddenSurfaces.has(hooks) || !surfaceHooks.has(hooks)) return
  await hooks.hide()
  if (surfaceHooks.has(hooks)) hiddenSurfaces.add(hooks)
}

export function registerNativeSurfaceOcclusionHooks(hooks: NativeSurfaceOcclusionHooks): () => void {
  surfaceHooks.add(hooks)
  if (activeOwners.size > 0) {
    void runTransition(async () => {
      if (activeOwners.size) await hideSurface(hooks)
    }).catch((error) => console.error("Native surface hide failed", error))
  }
  return () => {
    surfaceHooks.delete(hooks)
    hiddenSurfaces.delete(hooks)
    if (!hiddenSurfaces.size) restorationOwner = undefined
  }
}

export function occludeNativeSurfaces(owner: string): Promise<void> {
  const identity = requireOwner(owner)
  return runTransition(async () => {
    await restorePending()
    try {
      for (const hooks of surfaceHooks) await hideSurface(hooks)
      activeOwners.add(identity)
    } catch (error) {
      if (!activeOwners.size) {
        restorationOwner = identity
        try {
          await restorePending()
        } catch (rollback) {
          throw new AggregateError([error, rollback], "Native surface hide and rollback failed")
        }
      }
      throw error
    }
  })
}

export function revealNativeSurfaces(owner: string): Promise<void> {
  const identity = requireOwner(owner)
  return runTransition(async () => {
    if (restorationOwner === identity) return restorePending()
    if (!activeOwners.delete(identity) || activeOwners.size) return
    restorationOwner = identity
    await restorePending()
  })
}
