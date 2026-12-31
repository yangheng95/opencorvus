import { isApiAuthorityCurrent, type ApiAuthority } from "./api-state"
import {
  clearRightDockPersistenceSuspension,
  isRightDockPersistenceSuspendedFor,
} from "../store/right-dock"
import {
  loadPersistedRightDockProjectState, rightDockPersistenceProjectKey, savePersistedRightDockProjectState,
  type PersistedRightDockProjectState, type PersistedRightDockTab,
} from "./right-dock-persistence"

// A decoded frame can precede the matching tab metadata. Once bound, the
// displayed document stays eligible across frames only for that occurrence.
export function displayedFrameDocument<Owner extends { tabId: string }, Frame extends { tabId: string }>(
  current: Owner | undefined,
  displayed: Owner | undefined,
  frame: Frame | undefined,
  loaded: Frame | undefined,
): Owner | undefined {
  if (!current || !frame || frame.tabId !== current.tabId) return
  if (displayed ? current === displayed : frame === loaded) return current
}

type Project = { serverUrl: string; directory: string; authority: ApiAuthority }
type FileTab = Extract<PersistedRightDockTab, { kind: "file" }>
type Dock = {
  canRestore(): boolean
  openTab(tab: Exclude<PersistedRightDockTab, FileTab>, scope: Project): string | null
  openFile(tab: FileTab, scope: Project): Promise<boolean>
  registerFile(tab: FileTab): string | null
  restoreLayout(state: PersistedRightDockProjectState, active?: string, split?: string): void
}

export function createRightDockController(
  dock: Dock,
  load = loadPersistedRightDockProjectState,
  save = savePersistedRightDockProjectState,
) {
  let owner: (Project & { key: string; ready: boolean; restoring: boolean }) | undefined
  let observedLayout: string | undefined
  let pending: { timer: ReturnType<typeof setTimeout>; write: () => Promise<void> } | undefined
  let inFlightSave: Promise<void> = Promise.resolve()

  function flush(): Promise<void> {
    const captured = pending
    pending = undefined
    if (captured) {
      clearTimeout(captured.timer)
      const next = captured.write().catch(() => {})
      inFlightSave = inFlightSave.then(() => next, () => next)
    }
    return inFlightSave
  }

  function dispose() {
    void flush()
    owner = undefined
    observedLayout = undefined
  }

  async function select(project?: Project) {
    const key = project ? rightDockPersistenceProjectKey(project.serverUrl, project.directory) : ""
    if (project && owner?.key === key && owner.authority.revision === project.authority.revision) return
    const switchingProjects = owner !== undefined && owner.key !== key
    // schedule rejects teardown snapshots at admission. Anything pending was
    // accepted for the departing project before suspension, under its authority.
    const flushed = flush()
    owner = undefined
    clearRightDockPersistenceSuspension()
    if (!project || !isApiAuthorityCurrent(project.authority)) return flushed
    const scope = { ...project, key, ready: false, restoring: false }
    owner = scope
    // The directory-free launcher is an active workspace without a storage key.
    if (!key) return flushed
    const current = () => owner === scope && isApiAuthorityCurrent(scope.authority)
    let loaded = false
    try {
      await flushed
      if (!current()) return
      const saved = await load(scope.serverUrl, scope.directory)
      loaded = true
      if (!current() || scope.ready || !saved || !dock.canRestore() || (!saved.tabs.length && !saved.open)) return
      scope.restoring = true
      const ids = new Map<number, string>()
      for (const [index, item] of saved.tabs.entries()) {
        if (!current()) return
        if (item.kind !== "file") {
          const id = dock.openTab(item, scope)
          if (id) ids.set(index, id)
          continue
        }
        try {
          if (await dock.openFile(item, scope) !== true || !current()) continue
        } catch {
          // Deleted or unreadable files leave a hole in the saved layout.
          continue
        }
        const id = dock.registerFile(item)
        if (id) ids.set(index, id)
      }
      if (!current()) return
      const active = ids.get(saved.activeTabIndex) ?? ids.values().next().value
      const split = saved.splitTabIndex === undefined ? undefined : ids.get(saved.splitTabIndex)
      // A project switch targets the main workspace. Keep its tools alongside it
      // without overwriting the project's full-width preference on restoration.
      const layout = switchingProjects && saved.expanded ? { ...saved, expanded: false } : saved
      dock.restoreLayout(layout, active, split !== active ? split : undefined)
    } finally {
      scope.restoring = false
      scope.ready = loaded && current()
    }
  }

  function schedule(project: Project | undefined, snapshot: PersistedRightDockProjectState) {
    const scope = owner
    if (!scope?.key || !project || scope.authority.revision !== project.authority.revision ||
      scope.key !== rightDockPersistenceProjectKey(project.serverUrl, project.directory)) return
    if (isRightDockPersistenceSuspendedFor(project.directory, project.authority.revision)) return
    // A connection change replays the current page's layout with a fresh timestamp.
    // Track passive restoration too, so a reconnect cannot overwrite another page's edit.
    const layout = JSON.stringify([scope.key, scope.authority.revision, { ...snapshot, updatedAt: 0 }])
    if (layout === observedLayout) return
    observedLayout = layout
    if (scope.restoring) return
    // A user-opened tab can claim the dock while the saved layout is loading.
    // In that case select skips restoration and no later layout event is guaranteed.
    if (!scope.ready) {
      if (dock.canRestore()) return
      scope.ready = true
    }
    if (pending) clearTimeout(pending.timer)
    pending = {
      timer: setTimeout(() => {
        void flush()
      }, 250),
      write() {
        if (!isApiAuthorityCurrent(scope.authority)) return Promise.resolve()
        return Promise.resolve(save(scope.serverUrl, scope.directory, snapshot))
      },
    }
  }

  return { select, schedule, dispose, restoring: () => owner?.restoring === true }
}
