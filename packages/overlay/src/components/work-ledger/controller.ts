import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { WorkLedgerOrganization, WorkLedgerSort } from "@opencorvus-ai/transport-protocol"
import {
  loadWorkLedger,
  setWorkLedgerItemPinned,
  setWorkLedgerRuntimeRows,
  retireWorkLedgerProjection,
  setWorkLedgerProjectPinned,
  workLedgerActionFailureText,
  workLedgerConversationOrdinals,
  workLedgerPresentationStatus,
  workLedgerProject,
  workLedgerTaskCanStop,
  conversationStopTarget,
  ownsConversationStop,
  type WorkLedgerCursor,
  type WorkLedgerItemRow,
  type WorkLedgerProjectRow,
  type WorkLedgerRow,
} from "../../services/work-ledger"
import { markWorkLedgerRowSeen, syncWorkLedgerUnreadBaseline } from "../../services/work-ledger-unread"
import { dialogStore } from "../../store/dialog"
import { showAppDialog } from "../../services/app-dialog"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import {
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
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
import { createProjectLedgerGroupCollapseState } from "../ProjectLedgerGroup"
import {
  type WorkLedgerGroup,
  type RenderWorkLedgerTopLevelItemRow,
  type WorkLedgerProps,
  type WorkLedgerRenamePresentation,
  type WorkLedgerController,
  ledgerRowKey,
  rowTitle,
  projectDisplayName,
  kindLabel,
  missionHasVisibleStoppableTask,
  isPinnedProjectGroup,
  groupLedgerRows,
} from "./model"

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
  let reloadQueued = false
  let reloadQueuedAuthority: ApiAuthority | null = null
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

  function renderGroups(): void {
    const sort = settingsStore.workLedgerSort
    const active = refs.projectsScrollRef?.ownerDocument.activeElement
    const focusedControl = active instanceof HTMLElement && refs.projectsScrollRef.contains(active) &&
      active.matches('[data-ui="ledger-row-main"], [data-ui="work-row-actions-menu-trigger"]')
      ? { element: active, authority: untrack(captureApiAuthority) }
      : undefined
    const { nextGroups, oneListGroups } = groupLedgerRows(loadedRows, sort)
    batch(() => {
      setGroups(reconcile(nextGroups, { key: "renderKey", merge: true }))
    setOneListGroups(reconcile(oneListGroups, { key: "renderKey", merge: true }))
    })
    if (focusedControl) queueMicrotask(() => {
      const { element, authority } = focusedControl
      const owner = element.ownerDocument
      if (!disposed && isApiAuthorityCurrent(authority) && owner.activeElement === owner.body) {
        focusLedgerControl(element)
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
    reloadQueued = false
    reloadQueuedAuthority = null
    reloadPending = null
    reloadPendingAuthorityRevision = null
    loadSequence += 1
    controller?.abort()
    controller = null
  }

  async function reload(authority: ApiAuthority = captureApiAuthority()): Promise<void> {
    if (!isApiAuthorityCurrent(authority)) return
    clearReloadTimer()
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      reloadQueued = true
      reloadQueuedAuthority = authority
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
          reloadQueued = false
          reloadQueuedAuthority = null
          const nextController = new AbortController()
          controller = nextController
          const ownsLoad = () =>
            sequence === loadSequence && controller === nextController && isApiAuthorityCurrent(currentAuthority)
          try {
            const merged = new Map<string, WorkLedgerRow>()
            let cursor: WorkLedgerCursor | null = null
            do {
              const result = await loadWorkLedger({
                limit: WORK_LEDGER_PAGE_SIZE,
                cursor,
                signal: nextController.signal,
                authority: currentAuthority,
              })
              if (!ownsLoad()) return
              for (const row of result.rows) merged.set(ledgerRowKey(row), row)
              cursor = result.nextCursor
            } while (cursor)
            if (!ownsLoad()) return
            if (refs.listRetryButton && refs.listRetryButton.ownerDocument.activeElement === refs.listRetryButton) refs.projectsHeading?.focus()
            batch(() => {
              loadedRows = [...merged.values()]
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
          if (reloadQueued && !disposed && appStore.connectionStatus === "online") {
            const nextAuthority = reloadQueuedAuthority ?? captureApiAuthority()
            if (!isApiAuthorityCurrent(nextAuthority)) break
            currentAuthority = nextAuthority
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
    const key = `${authority.revision}:${connectionStatus}:${props.refreshToken ?? 0}`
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
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      reloadQueued = true
      reloadQueuedAuthority = authority
      return key
    }
    if (reloadTimer === null) {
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
    props.missionBoardRefreshToken
    if (connectionStatus !== "online") {
      cancelMissionBoardLoad(connectionStatus === "connecting")
      return
    }
    const timer = setTimeout(() => {
      if (isApiAuthorityCurrent(authority)) void reloadMissionBoard(authority)
    }, PROJECTION_REFRESH_DELAY_MS)
    onCleanup(() => clearTimeout(timer))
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

  const createRowActions: WorkLedgerController["createRowActions"] = (row, getMainButton, closeMenu) => {
    const [busy, setBusy] = createSignal(false)

    const canStop = () => {
      const current = row()
      if (current.kind === "mission") return current.interruptible && !missionHasVisibleStoppableTask(current)
      if (current.kind === "task") return workLedgerTaskCanStop(current)
      return !!conversationStopTarget(current)
    }

    let actionGeneration = 0
    createEffect(() => {
      captureApiAuthority()
      row()
      actionGeneration += 1
      setBusy(false)
      closeMenu()
    })
    onCleanup(() => {
      actionGeneration += 1
    })

    async function runAction(actionName: string, action: () => void | Promise<void>) {
      if (busy()) return
      const authority = captureApiAuthority()
      const generation = ++actionGeneration
      const current = row()
      const ownsAction = () => generation === actionGeneration && isApiAuthorityCurrent(authority) && row() === current
      setBusy(true)
      try {
        await action()
        if (!ownsAction()) return
        void reload()
      } catch (error) {
        if (!ownsAction() || error instanceof ApiAuthorityChangedError) return
        const details = formatErrorDetails(error)
        reportError({
          id: `work-ledger:${current.kind}:${actionName}:${current.id}`,
          title: t("common.error"),
          message: error instanceof Error ? error.message : String(error),
          details,
        })
        await showAppDialog({
          ...workLedgerActionFailureText(actionName, error, rowTitle(current)),
          details,
          kind: "error",
          openingGuard: ownsAction,
          returnFocusTarget: () => ownsAction() ? getMainButton() ?? null : null,
        }).catch((cause) => {
          if (ownsAction()) reportError({ title: t("common.error"), details: formatErrorDetails(cause) })
        })
      } finally {
        if (ownsAction()) setBusy(false)
      }
    }

    function renameCurrentRow() {
      return runAction("rename", () => {
        const current = row()
        const authority = captureApiAuthority()
        const ownsTarget = () => isApiAuthorityCurrent(authority) && row().id === current.id &&
          row().kind === current.kind && row().directory === current.directory
        const presentation: WorkLedgerRenamePresentation = {
          openingGuard: () => ownsTarget() && getMainButton()?.isConnected === true,
          returnFocusTarget: () => ownsTarget() ? getMainButton() ?? null : null,
        }
        if (current.kind === "task") return props.onRenameTask(current, presentation)
        if (current.kind === "mission") return props.onRenameMission(current, presentation)
        return props.onRenameChat(current, presentation)
      })
    }

    const chatStop = createMemo(() => {
      const current = row()
      return current.kind === "chat" ? conversationStopTarget(current) : undefined
    }, undefined, {
      equals: (previous, next) => previous === next || !!previous && !!next && ownsConversationStop(previous, row()),
    })
    const confirmationScope = createMemo(() => {
      const target = chatStop()
      if (!target) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      return { target, signal: controller.signal }
    })

    async function confirmAndStopCurrentRow(): Promise<void> {
      const current = row()
      const authority = captureApiAuthority()
      const confirmationScopeAtOpen = confirmationScope()
      const target = confirmationScopeAtOpen?.target
      if (current.kind === "chat" && !target) return
      const background = target?.stopKind === "background"
      const { id, kind, directory } = current
      const ownsTarget = () => isApiAuthorityCurrent(authority) && row().id === id &&
        row().kind === kind && row().directory === directory && confirmationScopeAtOpen === confirmationScope()
      const description = t(background ? "coding_assistant.background_stop_confirm.message"
        : "work_ledger.stop_confirm.message", { title: rowTitle(current) })
      const project = projectDisplayName({
        directory: current.directory,
        project: workLedgerProject(current.directory),
      })
      const projectContext = [project, current.directory].filter(Boolean).join("\n")
      const confirmation = await showAppDialog({
        signal: confirmationScopeAtOpen?.signal,
        title: background ? t("coding_assistant.background_stop_confirm.title")
          : t("work_ledger.stop_confirm.title", { kind: kindLabel(current) }),
        message: [description, projectContext].join("\n\n"),
        cancel: true,
        okLabel: t(background ? "coding_assistant.background_stop_confirm.action" : "work_ledger.stop_confirm.action"),
        okTone: "danger",
        openingGuard: () => ownsTarget() && canStop(),
        returnFocusTarget: () => ownsTarget() ? getMainButton() ?? null : null,
      })
      if (
        !ownsTarget() ||
        !confirmation.confirmed ||
        !canStop()
      )
        return
      if (current.kind === "mission") return props.onAbortMission(current)
      if (current.kind === "chat") return props.onStopChat(target!)
      return props.onCancelTask(current)
    }

    return {
      busy,
      canStop,
      canFork: () => Boolean(props.onForkChat),
      stop: () => runAction("stop", confirmAndStopCurrentRow),
      rename: renameCurrentRow,
      download: () => runAction("download", () => {
        const current = row()
        if (current.kind === "mission") return props.onDownloadMission(current)
        if (current.kind === "task") return props.onDownloadTask(current)
      }),
      fork: (isolation) => runAction(isolation === "shared" ? "fork" : "fork-worktree", () => {
        const current = row()
        if (current.kind === "chat") return props.onForkChat?.(current, isolation)
      }),
      togglePin: () => runAction("pin", () => setWorkLedgerItemPinned({ row: row(), pinned: !row().pinned })),
      archive: () => runAction("archive", () => {
        const current = row()
        if (current.kind === "mission") return props.onArchiveMission(current)
        if (current.kind === "chat") return props.onArchiveChat(current)
        return props.onArchiveTask(current)
      }),
    }
  }

  return {
    refs, missionCounts, busyMissionLanes, oneListGroups, loading, error, directoryCollapse, reload,
    pinnedProjects, unpinnedGroups, directoryHints, recentGroup, conversationOrdinals, selected, canLocate,
    finishLocate, focusFirstExpandedProject, focusExpandedRow, locateCurrentWork, revealGroup, revealRow,
    selectRow, createRowActions, startMulticaImportInCurrentDirectory, startGlobalChat, prepareStartFromScratch,
    finishCreateMenuClose, updateProjectPinned, updateWorkLedgerOrganization, updateWorkLedgerSort,
  }
}
