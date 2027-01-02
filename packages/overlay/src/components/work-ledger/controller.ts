import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { WorkLedgerOrganization, WorkLedgerSort } from "@opencorvus-ai/transport-protocol"
import {
  loadWorkLedger, refreshWorkLedgerSession, setWorkLedgerRuntimeRows, retireWorkLedgerProjection, setWorkLedgerProjectPinned,
  workLedgerConversationOrdinals, workLedgerPresentationStatus, type WorkLedgerCursor, type WorkLedgerItemRow,
  type WorkLedgerProjectRow, type WorkLedgerRow,
} from "../../services/work-ledger"
import { markWorkLedgerRowSeen, syncWorkLedgerUnreadBaseline } from "../../services/work-ledger-unread"
import { dialogStore } from "../../store/dialog"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import {
  ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority,
} from "../../services/api"
import { appStore } from "../../store/app"
import { activeProjectDirectory } from "../../services/project-directory"
import { cancelMissionBoardLoad, missionBoardStore, reloadMissionBoard } from "../../services/mission-board"
import { MISSION_BOARD_LANES, missionBoardCounts } from "../../services/mission"
import { createPersistedSelectionOwner } from "../../services/persisted-selection-owner"
import type { PersistedOverlaySettings } from "../../services/persisted-overlay-settings"
import { saveSettings, settingsStore, setSettingsStore } from "../../store/settings"
import { t } from "../../utils/i18n"
import { projectDirectoryHints, projectDirectoryKey } from "../../utils/project-directory"
import { buildDisambiguatedTitleParts, type DisambiguatedTitleParts } from "../../utils/task-display-title"
import { createProjectLedgerGroupCollapseState } from "../ProjectLedgerGroup"
import {
  type WorkLedgerGroup, type RenderWorkLedgerTopLevelItemRow, type WorkLedgerProps, type WorkLedgerController,
  ledgerRowKey, projectDisplayName, isPinnedProjectGroup, groupLedgerRows,
} from "./model"
import { ledgerActions, type PendingArchiveFocus } from "./row-actions"

const WORK_LEDGER_PAGE_SIZE = 80
const PROJECTION_REFRESH_DELAY_MS = 120

function projectGroupControl(region: HTMLElement | null | undefined, directory: string): HTMLElement | null {
  const key = projectDirectoryKey(directory)
  const group = Array.from(region?.querySelectorAll<HTMLElement>(".project-group[data-project-directory]") ?? [])
    .find((element) => projectDirectoryKey(element.dataset.projectDirectory ?? "") === key)
  return group?.querySelector<HTMLElement>('[data-ui="project-group-select"]') ?? null
}

function workLedgerRowControl(region: HTMLElement | null | undefined, key: string): HTMLElement | null {
  const row = Array.from(region?.querySelectorAll<HTMLElement>('[data-ui="work-ledger-row"]') ?? [])
    .find((element) => element.dataset.rowKey === key)
  return row?.querySelector<HTMLElement>(".work-row-main") ?? null
}

function focusLedgerControl(target: HTMLElement | null): boolean {
  if (
    !target?.isConnected ||
    target.matches(":disabled") ||
    target.getClientRects().length === 0 ||
    target.closest('[hidden], [inert], [aria-hidden="true"]')
  ) return false
  target.focus()
  return target.ownerDocument.activeElement === target
}

export function createWorkLedgerController(props: WorkLedgerProps): WorkLedgerController {
  const [missionSummaryOpen, setMissionSummaryOpen] = createSignal(false)
  const [documentVisible, setDocumentVisible] = createSignal(
    typeof document === "undefined" || document.visibilityState !== "hidden",
  )
  const boardInUse = createMemo(() => documentVisible() && (props.primarySurface === "mission-board" || missionSummaryOpen()))
  const missionCounts = createMemo(() => missionBoardCounts(missionBoardStore.records))
  // A hover hint reports what is happening, not what is not: empty lanes stay silent so the
  // Mission Board row collapses to the same two-line explainer every other shortcut shows.
  const busyMissionLanes = createMemo(() => MISSION_BOARD_LANES.filter((lane) => missionCounts()[lane] > 0))
  const [groups, setGroups] = createStore<WorkLedgerGroup[]>([])
  const [oneListGroups, setOneListGroups] = createStore<WorkLedgerGroup[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal("")
  const [windowActive, setWindowActive] = createSignal(
    typeof document === "undefined"
      ? true
      : document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus()),
  )
  const directoryCollapse = createProjectLedgerGroupCollapseState()
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const syncWindowActive = () => {
      setDocumentVisible(document.visibilityState !== "hidden")
      setWindowActive(
        document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus()),
      )
    }
    document.addEventListener("visibilitychange", syncWindowActive)
    window.addEventListener("focus", syncWindowActive)
    window.addEventListener("blur", syncWindowActive)
    onCleanup(() => {
      document.removeEventListener("visibilitychange", syncWindowActive)
      window.removeEventListener("focus", syncWindowActive)
      window.removeEventListener("blur", syncWindowActive)
    })
  }
  let controller: AbortController | null = null
  let loadSequence = 0
  let loadedRows: WorkLedgerRow[] = []
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  let reloadPending: Promise<void> | null = null
  let reloadPendingAuthorityRevision: number | null = null
  let reloadQueued: { authority: ApiAuthority; sessionID?: string } | undefined
  let startGlobalChatAfterCreateMenuClose = false
  const refs: WorkLedgerController["refs"] = {}
  let disposed = false
  let projectPinFocusSequence = 0
  const [projectPinFocus, setProjectPinFocus] = createSignal<{
    sequence: number
    authority: ApiAuthority
    projectID: string
    directory: string
    pinned: boolean
    organization: WorkLedgerOrganization
    phase: "saving" | "refreshing"
  } | null>(null)
  const organizationPreferenceOwner = createPersistedSelectionOwner<WorkLedgerOrganization, PersistedOverlaySettings>({
    read: () => settingsStore.workLedgerOrganization,
    write: (value) => setSettingsStore("workLedgerOrganization", value),
    confirmedValue: (settings) => settings.workLedgerOrganization,
    persist: (snapshot, onFailure) =>
      saveSettings({
        overrides: { workLedgerOrganization: snapshot },
        onFailure,
      }),
    onCurrentFailure: (error) =>
      reportError({
        id: "work-ledger:organization",
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      }),
  })
  const sortPreferenceOwner = createPersistedSelectionOwner<WorkLedgerSort, PersistedOverlaySettings>({
    read: () => settingsStore.workLedgerSort,
    write: (value) => setSettingsStore("workLedgerSort", value),
    confirmedValue: (settings) => settings.workLedgerSort,
    persist: (snapshot, onFailure) =>
      saveSettings({
        overrides: { workLedgerSort: snapshot },
        onFailure,
      }),
    onCurrentFailure: (error) =>
      reportError({
        id: "work-ledger:sort",
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      }),
  })

  let pendingArchiveFocus: PendingArchiveFocus | undefined

  function focusArchiveTargetIfUsable(el: HTMLElement | null | undefined): boolean {
    if (
      el?.isConnected &&
      el.getClientRects().length > 0 &&
      !el.closest('[hidden], [inert], [aria-hidden="true"]')
    ) {
      el.focus({ preventScroll: true })
      return el.ownerDocument.activeElement === el
    }
    return false
  }

  function flushPendingArchiveFocus(): void {
    const pending = pendingArchiveFocus
    if (!pending) return
    if (disposed || !isApiAuthorityCurrent(pending.authority)) {
      pendingArchiveFocus = undefined
      return
    }
    queueMicrotask(() => {
      if (disposed || pendingArchiveFocus !== pending || !isApiAuthorityCurrent(pending.authority)) return
      const container = refs.projectsScrollRef ?? document.getElementById("workLedgerProjectsScroll")
      const stillPresent = Boolean(
        container?.querySelector(`[data-ui="work-ledger-row"][data-row-key="${CSS.escape(pending.archivedKey)}"]`),
      )
      if (stillPresent) return
      pendingArchiveFocus = undefined
      const active = document.activeElement
      const lostFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected ||
        (pending.rowEl != null && pending.rowEl.contains(active))
      if (!lostFocus) return
      if (container) {
        for (const key of pending.preferredKeys) {
          const candidate = container.querySelector<HTMLButtonElement>(
            `[data-ui="work-ledger-row"][data-row-key="${CSS.escape(key)}"] .work-row-main`,
          )
          if (focusArchiveTargetIfUsable(candidate)) return
        }
        const anyRow = Array.from(
          container.querySelectorAll<HTMLButtonElement>('[data-ui="work-ledger-row"] .work-row-main'),
        ).find((btn) => {
          const key = btn.closest<HTMLElement>('[data-ui="work-ledger-row"]')?.dataset.rowKey
          return key !== pending.archivedKey
        })
        if (focusArchiveTargetIfUsable(anyRow)) return
      }
      if (focusArchiveTargetIfUsable(pending.projectHeading)) return
      const fallback = document.querySelector<HTMLElement>('[data-ui="work-ledger-new-chat"]')
      focusArchiveTargetIfUsable(fallback)
    })
  }

  function renderGroups(): void {
    const sort = settingsStore.workLedgerSort
    const active = refs.projectsScrollRef?.ownerDocument.activeElement
    const focusedControl = active instanceof HTMLElement && refs.projectsScrollRef.contains(active) &&
      active.matches('[data-ui="ledger-row-main"], [data-ui="work-row-actions-menu-trigger"], [data-ui="project-group-select"]')
      ? { element: active, authority: untrack(captureApiAuthority) }
      : undefined
    const { nextGroups, oneListGroups } = groupLedgerRows(loadedRows, sort)
    batch(() => {
      setGroups(reconcile(nextGroups, { key: "renderKey", merge: true }))
      setOneListGroups(reconcile(oneListGroups, { key: "renderKey", merge: true }))
    })
    if (pendingArchiveFocus) {
      flushPendingArchiveFocus()
    }
    if (focusedControl) queueMicrotask(() => {
      const { element, authority } = focusedControl
      const owner = element.ownerDocument
      if (!disposed && isApiAuthorityCurrent(authority) && owner.activeElement === owner.body) {
        if (element.isConnected) {
          focusLedgerControl(element)
        } else {
          const firstRow = refs.projectsScrollRef?.querySelector<HTMLButtonElement>('[data-ui="work-ledger-row"] .work-row-main')
          focusArchiveTargetIfUsable(firstRow ?? document.querySelector<HTMLElement>('[data-ui="work-ledger-new-chat"]'))
        }
      }
    })
  }

  function clearReloadTimer(): void {
    if (reloadTimer !== null) {
      clearTimeout(reloadTimer)
      reloadTimer = null
    }
  }

  function resetReloadLifecycle(): void {
    clearReloadTimer()
    reloadQueued = undefined
    reloadPending = null
    reloadPendingAuthorityRevision = null
    loadSequence += 1
    controller?.abort()
    controller = null
  }

  function queueReload(authority: ApiAuthority, sessionID?: string) {
    // A full invalidation or changes for different owners need a fresh list.
    if (reloadQueued && reloadQueued.sessionID !== sessionID) sessionID = undefined
    reloadQueued = { authority, sessionID }
  }

  function takeQueuedReload() {
    const queued = reloadQueued
    reloadQueued = undefined
    return queued
  }

  async function reload(authority: ApiAuthority = captureApiAuthority(), addedDirectory?: string, sessionID?: string): Promise<void> {
    if (!isApiAuthorityCurrent(authority)) return
    clearReloadTimer()
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      queueReload(authority, sessionID)
      return reloadPending
    }
    controller?.abort()
    const sequence = ++loadSequence
    reloadPendingAuthorityRevision = authority.revision
    const run = (async () => {
      let currentAuthority = authority
      let retriedTimeout = false
      setLoading(true)
      try {
        do {
          const nextController = new AbortController()
          controller = nextController
          const ownsLoad = () =>
            sequence === loadSequence && controller === nextController && isApiAuthorityCurrent(currentAuthority)
          try {
            const target = sessionID
            sessionID = undefined
            const directory = addedDirectory
            addedDirectory = undefined
            let rows = target
              ? await refreshWorkLedgerSession(loadedRows, target, currentAuthority, nextController.signal)
              : undefined
            if (!ownsLoad()) return
            if (!rows) {
              const merged = new Map<string, WorkLedgerRow>()
              if (directory) for (const row of loadedRows) merged.set(ledgerRowKey(row), row)
              let cursor: WorkLedgerCursor | null = null
              do {
                const result = await loadWorkLedger({
                  directory,
                  limit: WORK_LEDGER_PAGE_SIZE,
                  cursor,
                  signal: nextController.signal,
                  authority: currentAuthority,
                })
                if (!ownsLoad()) return
                for (const row of result.rows) merged.set(ledgerRowKey(row), row)
                cursor = result.nextCursor
              } while (cursor)
              rows = [...merged.values()]
            }
            if (!ownsLoad()) return
            if (refs.listRetryButton && refs.listRetryButton.ownerDocument.activeElement === refs.listRetryButton) refs.projectsHeading?.focus()
            batch(() => {
              loadedRows = rows
              syncWorkLedgerUnreadBaseline(loadedRows)
              setWorkLedgerRuntimeRows(loadedRows, currentAuthority)
              renderGroups()
              setError("")
            })
          } catch (error) {
            if (!ownsLoad() || disposed || nextController.signal.aborted || error instanceof ApiAuthorityChangedError) return
            if (error instanceof DOMException && error.name === "AbortError") return
            // A failed read must not consume a newer refresh queued while it was in flight.
            if (appStore.connectionStatus !== "online") return
            if (error instanceof DOMException && error.name === "TimeoutError" && !retriedTimeout) {
              retriedTimeout = true
              continue
            }
            setError(formatErrorDetails(error) || String(error))
          }
          const queued = takeQueuedReload()
          if (queued && !disposed && appStore.connectionStatus === "online") {
            if (!isApiAuthorityCurrent(queued.authority)) break
            currentAuthority = queued.authority
            sessionID = error() ? undefined : queued.sessionID
          } else {
            break
          }
        } while (true)
      } finally {
        if (sequence === loadSequence) {
          reloadPending = null
          reloadPendingAuthorityRevision = null
          setLoading(false)
        }
      }
    })()
    reloadPending = run
    return run
  }

  createEffect((previousKey: string | undefined) => {
    const authority = captureApiAuthority()
    const connectionStatus = appStore.connectionStatus
    const { revision, addedDirectory, sessionID } = props.refreshToken
    const key = `${authority.revision}:${connectionStatus}:${revision}`
    if (key === previousKey) return key
    if (!previousKey?.startsWith(`${authority.revision}:`)) {
      if (previousKey) retireWorkLedgerProjection()
      resetReloadLifecycle()
      loadedRows = []
      renderGroups()
      setError("")
    }
    if (connectionStatus !== "online") {
      resetReloadLifecycle()
      setError("")
      setLoading(connectionStatus === "connecting")
      return key
    }
    // Keep the last consumed revision while hidden. Re-entry can narrow one
    // change, but a gap must reconcile the full membership of the list.
    if (loadedRows.length && !documentVisible()) return previousKey
    const consecutive = previousKey === `${authority.revision}:online:${revision - 1}` && !untrack(error)
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      queueReload(authority, consecutive ? sessionID : undefined)
      return key
    }
    if (reloadTimer === null) {
      if ((addedDirectory || sessionID) && consecutive) {
        void reload(authority, addedDirectory, sessionID)
        return key
      }
      reloadTimer = setTimeout(() => {
        reloadTimer = null
        if (disposed || !isApiAuthorityCurrent(authority) || appStore.connectionStatus !== "online") return
        void reload(authority)
      }, PROJECTION_REFRESH_DELAY_MS)
    }
    return key
  })

  createEffect(() => {
    const authority = captureApiAuthority()
    const connectionStatus = appStore.connectionStatus
    const directory = activeProjectDirectory().trim()
    if (connectionStatus !== "online" || !directory) return
    const key = projectDirectoryKey(directory)
    const alreadyPresent = untrack(() => groups.some((group) => projectDirectoryKey(group.directory) === key))
    if (alreadyPresent) return
    if (reloadTimer !== null) {
      clearTimeout(reloadTimer)
      reloadTimer = null
    }
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      queueReload(authority)
      return
    }
    void reload(authority)
  })

  let scheduledBoardRead: { sessionID?: string } | undefined
  createEffect((previousKey: string | undefined) => {
    const authority = captureApiAuthority()
    const connectionStatus = appStore.connectionStatus
    const { revision, sessionID } = props.missionBoardRefreshToken
    const key = `${authority.revision}:${connectionStatus}:${revision}`
    if (connectionStatus !== "online") {
      scheduledBoardRead = undefined
      cancelMissionBoardLoad(connectionStatus === "connecting")
      return undefined
    }
    if (!boardInUse()) {
      // A scheduled read is cancelled by effect cleanup. Never mark its
      // revision as consumed, even if the next change has the same owner.
      const current = !scheduledBoardRead && previousKey === key
      scheduledBoardRead = undefined
      return current ? key : undefined
    }
    if (previousKey === key) return key
    if (!previousKey) {
      void reloadMissionBoard(authority)
      return key
    }
    const consecutive = previousKey === `${authority.revision}:online:${revision - 1}`
    const sameOwner = !scheduledBoardRead || scheduledBoardRead.sessionID === sessionID
    scheduledBoardRead = { sessionID: consecutive && sameOwner ? sessionID : undefined }
    const timer = setTimeout(() => {
      const target = scheduledBoardRead?.sessionID
      scheduledBoardRead = undefined
      if (isApiAuthorityCurrent(authority)) void reloadMissionBoard(authority, target)
    }, PROJECTION_REFRESH_DELAY_MS)
    onCleanup(() => clearTimeout(timer))
    return key
  })

  onCleanup(() => {
    disposed = true
    resetReloadLifecycle()
    organizationPreferenceOwner.invalidate()
    sortPreferenceOwner.invalidate()
  })

  createEffect(() => {
    settingsStore.workLedgerSort
    renderGroups()
  })

  const pinnedProjects = createMemo(() => groups.filter(isPinnedProjectGroup))

  const unpinnedGroups = createMemo(() => groups.filter((group) => !isPinnedProjectGroup(group)))

  const directoryHints = createMemo(() =>
    projectDirectoryHints(groups.map((group) => ({ directory: group.directory, name: projectDisplayName(group) }))),
  )

  // This presentation intent belongs to the parent that survives a Project's
  // move between lists. The current projection remains the sole pin authority.
  createEffect(() => {
    const request = projectPinFocus()
    if (!request) return
    if (!isApiAuthorityCurrent(request.authority) || settingsStore.workLedgerOrganization !== request.organization) {
      setProjectPinFocus(null)
      return
    }
    if (request.phase === "saving" || loading()) return
    const group = groups.find((item) => item.project?.id === request.projectID)
    setProjectPinFocus(null)
    if (error() || !group || group.project?.pinned !== request.pinned) return
    if (projectDirectoryKey(group.directory) !== projectDirectoryKey(request.directory)) return
    if (document.activeElement !== document.body) return

    const ordinaryList = refs.projectsScrollRef?.querySelector<HTMLElement>('[data-ui="ledger-list"]')
    let target: HTMLElement | null = null
    if (request.pinned || request.organization === "by-project") {
      target = projectGroupControl(refs.projectsScrollRef, group.directory)
    } else {
      const itemKeys = new Set(group.items.map(ledgerRowKey))
      const row = Array.from(ordinaryList?.querySelectorAll<HTMLElement>('[data-ui="work-ledger-row"]') ?? [])
        .find((element) => itemKeys.has(element.dataset.rowKey ?? ""))
      target = row?.querySelector<HTMLElement>(".work-row-main") ?? null
    }
    if (!target) {
      if (request.organization === "by-project" || group.items.length > 0) {
        target = ordinaryList?.querySelector<HTMLElement>(
          ':scope > [data-ui="ledger-progressive-list"] > [data-ui="progressive-list-toggle"]',
        ) ?? null
      }
      target ??= refs.projectsScrollRef?.querySelector<HTMLElement>('[data-ui="work-ledger-organize-trigger"]') ?? null
    }
    focusLedgerControl(target)
  })
  const recentGroup = createMemo<WorkLedgerGroup>(() => {
    const visibleInExpandedProjects = new Set<string>()
    if (settingsStore.workLedgerOrganization === "by-project") {
      for (const group of groups) {
        if (!directoryCollapse.isCollapsed(group.directory)) {
          for (const item of group.items) visibleInExpandedProjects.add(ledgerRowKey(item))
        }
      }
    }
    return {
      renderKey: "recent",
      directory: "",
      latest: 0,
      items: groups
        .flatMap((group) => group.items)
        .filter((item) => !visibleInExpandedProjects.has(ledgerRowKey(item)))
        .sort((a, b) => b.updated - a.updated)
        .slice(0, 8),
    }
  })
  const conversationOrdinals = createMemo(() => workLedgerConversationOrdinals(groups.flatMap((group) => group.items)))
  const itemDisplayTitleParts = createMemo(() => {
    const allTasks: Array<{ id: string; title: string }> = []
    const allMissions: Array<{ id: string; title: string }> = []
    for (const group of groups) {
      for (const item of group.items) {
        if (item.kind === "task") allTasks.push(item)
        else if (item.kind === "mission") {
          allMissions.push(item)
          for (const task of item.tasks) allTasks.push(task)
        }
      }
    }
    const parts = new Map<string, DisambiguatedTitleParts>()
    for (const [id, entry] of buildDisambiguatedTitleParts(allTasks)) parts.set(`task:${id}`, entry)
    for (const [id, entry] of buildDisambiguatedTitleParts(allMissions)) parts.set(`mission:${id}`, entry)
    return parts
  })

  function selected(row: WorkLedgerItemRow): boolean {
    if (props.primarySurface !== "conversation") return false
    if (row.kind === "task") return props.selectedTaskID === row.id
    return props.selectedSessionID === row.id || ("sessionID" in row && props.selectedSessionID === row.sessionID)
  }

  createEffect(() => {
    if (props.primarySurface !== "conversation" || dialogStore.config.open || !windowActive()) return
    for (const group of groups) {
      for (const row of group.items) {
        if (selected(row) && workLedgerPresentationStatus(row) === "inactive") {
          markWorkLedgerRowSeen(row)
        }
        if (row.kind === "mission") {
          for (const task of row.tasks) {
            if (selected(task) && workLedgerPresentationStatus(task) === "inactive") {
              markWorkLedgerRowSeen(task)
            }
          }
        }
      }
    }
  })

  const currentLocation = createMemo(() => {
    for (const group of groups) {
      for (const row of group.items) {
        const child = row.kind === "mission" ? row.tasks.find(selected) : undefined
        if (child || selected(row)) {
          return {
            directory: group.directory,
            parentRowKey: ledgerRowKey(row),
            rowKey: ledgerRowKey(child ?? row),
            pinned: isPinnedProjectGroup(group),
          }
        }
      }
    }
    if (props.primarySurface === "conversation" && (props.selectedTaskID || props.selectedSessionID)) return null
    const directory = activeProjectDirectory()
    const group = groups.find((item) => projectDirectoryKey(item.directory) === projectDirectoryKey(directory))
    if (!group) return null
    if (!isPinnedProjectGroup(group) && settingsStore.workLedgerOrganization === "one-list") return null
    return {
      directory: group.directory,
      parentRowKey: undefined,
      rowKey: undefined,
      pinned: isPinnedProjectGroup(group),
    }
  })
  const locationContext = () =>
    JSON.stringify([
      captureApiAuthority().revision,
      activeProjectDirectory(),
      props.primarySurface,
      props.selectedTaskID,
      props.selectedSessionID,
      settingsStore.workLedgerOrganization,
      settingsStore.workLedgerSort,
    ])
  const [locateRequest, setLocateRequest] = createSignal<{
    context: string
    authority: ApiAuthority
    target: NonNullable<ReturnType<typeof currentLocation>>
    origin: HTMLButtonElement
  } | null>(null)

  createEffect(() => {
    const request = locateRequest()
    if (!request) return
    const target = currentLocation()
    if (
      loading() ||
      error() ||
      request.context !== locationContext() ||
      !target ||
      target.directory !== request.target.directory ||
      target.rowKey !== request.target.rowKey ||
      target.pinned !== request.target.pinned
    )
      setLocateRequest(null)
  })

  function finishLocate(): void {
    const request = locateRequest()
    if (!request || disposed) return
    if (
      !isApiAuthorityCurrent(request.authority) ||
      request.context !== locationContext() ||
      loading() ||
      error() ||
      (document.activeElement !== request.origin && document.activeElement !== document.body)
    ) {
      setLocateRequest(null)
      return
    }
    const region = refs.projectsScrollRef?.querySelector<HTMLElement>(
      request.target.pinned ? '[data-ui="work-ledger-pinned-groups"]' : '[data-ui="ledger-list"]',
    )
    const target = request.target.rowKey
      ? workLedgerRowControl(region, request.target.rowKey)
      : projectGroupControl(region, request.target.directory)
    if (focusLedgerControl(target)) setLocateRequest(null)
  }

  function focusFirstExpandedProject(group: WorkLedgerGroup): void {
    if (settingsStore.workLedgerOrganization !== "by-project") return
    const region = refs.projectsScrollRef?.querySelector<HTMLElement>('[data-ui="ledger-list"]')
    focusLedgerControl(projectGroupControl(region, group.directory))
  }

  function locateCurrentWork(origin: HTMLButtonElement): void {
    const target = currentLocation()
    if (!target || loading() || error()) return
    setLocateRequest({ target, origin, authority: captureApiAuthority(), context: locationContext() })
    directoryCollapse.expand(target.directory)
    queueMicrotask(finishLocate)
  }

  const revealGroup = () => {
    const request = locateRequest()
    if (!request || request.target.pinned) return undefined
    return settingsStore.workLedgerOrganization === "by-project"
      ? unpinnedGroups().find(
          (group) => projectDirectoryKey(group.directory) === projectDirectoryKey(request.target.directory),
        )
      : oneListGroups[0]
  }

  function revealRow(group: WorkLedgerGroup): RenderWorkLedgerTopLevelItemRow | undefined {
    const request = locateRequest()
    if (!request?.target.parentRowKey) return undefined
    return group.items.find((row) => ledgerRowKey(row) === request.target.parentRowKey)
  }

  function selectRow(row: WorkLedgerItemRow): void {
    if (workLedgerPresentationStatus(row) === "inactive") markWorkLedgerRowSeen(row)
    if (row.kind === "mission") void props.onSelectMission(row)
    else if (row.kind === "chat") void props.onSelectChat(row)
    else void props.onSelectTask(row)
  }

  function startMulticaImportInCurrentDirectory(): void {
    const directory = activeProjectDirectory()
    if (!directory) return
    void props.onStartMulticaImport(directory)
  }

  function startGlobalChat(): void {
    if (disposed) return
    const authority = captureApiAuthority()
    void Promise.resolve()
      .then(() => {
        if (!disposed && isApiAuthorityCurrent(authority)) return props.onCreateGlobalChat()
      })
      .catch((nextError) => {
        if (disposed || !isApiAuthorityCurrent(authority) || nextError instanceof ApiAuthorityChangedError) return
        if (nextError instanceof DOMException && nextError.name === "AbortError") return
        reportError({
          id: "work-ledger:new-chat",
          title: t("common.error"),
          message: nextError instanceof Error ? nextError.message : String(nextError),
          details: formatErrorDetails(nextError),
        })
      })
  }

  function prepareStartFromScratch(): void {
    startGlobalChatAfterCreateMenuClose = true
  }

  function finishCreateMenuClose(): void {
    if (!startGlobalChatAfterCreateMenuClose) return
    startGlobalChatAfterCreateMenuClose = false
    startGlobalChat()
  }

  async function updateProjectPinned(project: WorkLedgerProjectRow, pinned: boolean): Promise<void> {
    if (disposed) return
    const authority = captureApiAuthority()
    const request = {
      sequence: ++projectPinFocusSequence,
      authority,
      projectID: project.id,
      directory: project.directory,
      pinned,
      organization: settingsStore.workLedgerOrganization,
      phase: "saving" as const,
    }
    const ownsFocus = () => !disposed && projectPinFocus()?.sequence === request.sequence
    setProjectPinFocus(request)
    try {
      await setWorkLedgerProjectPinned({ projectID: project.id, pinned, authority })
      if (disposed || !isApiAuthorityCurrent(authority)) {
        if (ownsFocus()) setProjectPinFocus(null)
        return
      }
      await batch(() => {
        const refresh = reload(authority)
        if (ownsFocus()) setProjectPinFocus({ ...request, phase: "refreshing" })
        return refresh
      })
    } catch (error) {
      if (ownsFocus()) setProjectPinFocus(null)
      throw error
    }
  }

  async function updateWorkLedgerOrganization(next: WorkLedgerOrganization): Promise<void> {
    await organizationPreferenceOwner.select(next)
  }

  async function updateWorkLedgerSort(next: WorkLedgerSort): Promise<void> {
    await sortPreferenceOwner.select(next)
  }

  const canLocate = () => Boolean(currentLocation())
  function focusExpandedRow(row: WorkLedgerItemRow, list: HTMLElement): void {
    focusLedgerControl(workLedgerRowControl(list, ledgerRowKey(row)))
  }
  const createRowActions = ledgerActions(
    props,
    reload,
    (row) => itemDisplayTitleParts().get(ledgerRowKey(row))?.full,
    (pending) => {
      pendingArchiveFocus = pending
      flushPendingArchiveFocus()
    },
  )

  return {
    refs, missionCounts, setMissionSummaryOpen, busyMissionLanes, oneListGroups, loading, error, directoryCollapse, reload,
    pinnedProjects, unpinnedGroups, directoryHints, recentGroup, conversationOrdinals, itemDisplayTitleParts, selected, canLocate,
    finishLocate, focusFirstExpandedProject, focusExpandedRow, locateCurrentWork, revealGroup, revealRow,
    selectRow, createRowActions, startMulticaImportInCurrentDirectory, startGlobalChat, prepareStartFromScratch,
    finishCreateMenuClose, updateProjectPinned, updateWorkLedgerOrganization, updateWorkLedgerSort,
  }
}
