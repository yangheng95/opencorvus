import { isApiAuthorityCurrent, type ApiAuthority } from "./api-state"
import {
  clearRightDockPersistenceSuspension,
  isRightDockPersistenceSuspendedFor,
} from "../store/right-dock"
import {
  loadPersistedRightDockProjectState, rightDockPersistenceProjectKey, savePersistedRightDockProjectState,
  type PersistedRightDockProjectState, type PersistedRightDockTab,
} from "./right-dock-persistence"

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
  }

  async function select(project?: Project) {
    const key = project && rightDockPersistenceProjectKey(project.serverUrl, project.directory)
    if (project && key && owner?.key === key && owner.authority.revision === project.authority.revision) return
    const suspendedDeparting = Boolean(
      owner && isRightDockPersistenceSuspendedFor(owner.directory, owner.authority.revision),
    )
    let flushed: Promise<void>
    if (suspendedDeparting) {
      // Discard any teardown-triggered dirty snapshot scheduled while departing
      // this project so its clean saved layout (including open editors) stays intact (R6-11).
      if (pending) {
        clearTimeout(pending.timer)
        pending = undefined
      }
      flushed = inFlightSave
    } else {
      flushed = flush()
    }
    owner = undefined
    clearRightDockPersistenceSuspension()
    if (!project || !key || !isApiAuthorityCurrent(project.authority)) return
    const scope = { ...project, key, ready: false, restoring: false }
    owner = scope
    const current = () => owner === scope && isApiAuthorityCurrent(scope.authority)
    let loaded = false
    try {
      await flushed
      if (!current()) return
      const saved = await load(scope.serverUrl, scope.directory)
      loaded = true
      if (!current() || !saved || !dock.canRestore() || (!saved.tabs.length && !saved.open)) return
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
      dock.restoreLayout(saved, active, split !== active ? split : undefined)
    } finally {
      scope.restoring = false
      scope.ready = loaded && current()
    }
  }

  function schedule(project: Project | undefined, snapshot: PersistedRightDockProjectState) {
    const scope = owner
    if (!scope?.ready || !project || scope.authority.revision !== project.authority.revision ||
      scope.key !== rightDockPersistenceProjectKey(project.serverUrl, project.directory)) return
    if (isRightDockPersistenceSuspendedFor(project.directory, project.authority.revision)) return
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
