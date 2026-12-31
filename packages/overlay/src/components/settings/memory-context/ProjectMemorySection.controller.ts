import { batch, createEffect, createMemo, createSignal, createUniqueId, onCleanup, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { activeProjectDirectory } from "../../../services/project-directory"
import {
  captureProjectOrganization, deleteProjectRollout, rolloutScope, listProjectRollouts,
  organizeProjectMemory, readProjectRollout, refreshProjectMemory, shouldRefreshProjectMemoryForRollouts,
  type ProjectMemoryDocument, type ProjectRolloutDetail, type ProjectRolloutListItem,
} from "../../../services/project-memory"
import { loadWorkLedger, type WorkLedgerCursor } from "../../../services/work-ledger"
import { subscribeWorkLedgerChanges } from "../../../services/sse"
import { projectDirectoryHints, projectDirectoryKey, projectLedgerDisplayName } from "../../../utils/project-directory"
import { localeTag, t } from "../../../utils/i18n"
import { createVisibilityInterval } from "../../../utils/visibility-interval"
import { createSearchResultNavigation } from "../../ui/SearchField"

const PROJECT_MEMORY_REFRESH_MS = 15_000

export interface MemoryProjectOption {
  key: string
  directory: string
  customName?: string
}

interface ProjectListFailure {
  authority: ApiAuthority
  cause: unknown
  operation: "initial" | "refresh"
}

type ProjectDocumentState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; value: ProjectMemoryDocument }

type RolloutDetailState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; detail: ProjectRolloutDetail }

export function projectName(project: MemoryProjectOption): string {
  return projectLedgerDisplayName({
    directory: project.directory,
    customName: project.customName,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

export type ProjectMemorySectionProps = { refreshGlobal: () => void; number: (value: number) => string }

export function createProjectMemorySection(props: ProjectMemorySectionProps) {
  const number = props.number
  const directoryDescriptionID = createUniqueId()
  const [projects, setProjects] = createSignal<MemoryProjectOption[]>([])
  const projectOptions = createMemo(() => {
    const locale = localeTag()
    return projects().toSorted((left, right) =>
      projectName(left).localeCompare(projectName(right), locale) || left.directory.localeCompare(right.directory),
    )
  })
  const projectHints = createMemo(() => {
    const names = projectOptions().map((project) => ({ directory: project.directory, name: projectName(project) }))
    return projectDirectoryHints(names)
  })
  const [selectedProjectKey, setSelectedProjectKey] = createSignal<string | null>(null)
  const selectedProject = createMemo(() => projects().find((project) => project.key === selectedProjectKey()) ?? null)
  const selectedDirectory = createMemo(() => selectedProject()?.directory)
  const [projectRefreshToken, setProjectRefreshToken] = createSignal(0)
  const refreshProjects = () => setProjectRefreshToken((value) => value + 1)
  const [loadingProjects, setLoadingProjects] = createSignal(true)
  const memoryPanelActive = createMemo(() => !loadingProjects() || projects().length > 0)
  const [projectLoadError, setProjectLoadError] = createSignal<ProjectListFailure>()

  // Project MEMORY.MD state
  const [documentState, setDocumentState] = createSignal<ProjectDocumentState>()
  const [projectOperation, setProjectOperation] = createSignal<ReturnType<typeof captureProjectOrganization>["owner"]>()
  const organizingProject = () => !!projectOperation()
  const [projectOrganizeError, setProjectOrganizeError] = createSignal<unknown>()
  const documentValue = createMemo(() => {
    const state = documentState()
    return state?.status === "ready" ? state.value : undefined
  })
  const documentFailure = createMemo(() => {
    const state = documentState()
    return state?.status === "error" || state?.status === "retrying" ? state : undefined
  })

  // Project Session Rollout Summaries state
  const [acceptedRolloutOwner, setAcceptedRolloutOwner] = createSignal<ReturnType<typeof rolloutScope>>()
  const [rolloutRows, setRolloutRows] = createStore<ProjectRolloutListItem[]>([])
  const [rolloutSearchInput, setRolloutSearchInput] = createSignal("")
  const [submittedRolloutQuery, setSubmittedRolloutQuery] = createSignal("")
  const [loadingRollouts, setLoadingRollouts] = createSignal(false)
  const [rolloutListError, setRolloutListError] = createSignal<unknown>()
  const [rolloutRefreshToken, setRolloutRefreshToken] = createSignal(0)
  const [expandedRolloutID, setExpandedRolloutID] = createSignal<string | null>(null)
  const [rolloutDetails, setRolloutDetails] = createSignal<Record<string, RolloutDetailState>>({})
  const [deletingRollouts, setDeletingRollouts] = createSignal<ReadonlySet<string>>(new Set())

  const rolloutOwner = createMemo(() => rolloutScope(captureApiAuthority(), selectedDirectory(), submittedRolloutQuery()))
  const rollouts = () => acceptedRolloutOwner() === rolloutOwner() ? rolloutRows : []
  createEffect(() => {
    rolloutOwner()
    setAcceptedRolloutOwner(undefined)
    setRolloutRows([])
    setDeletingRollouts(new Set<string>())
  })

  let disposed = false
  let loadedProjectsAuthority: ApiAuthority | undefined
  let projectGroup: HTMLElement | undefined
  let projectInput: HTMLInputElement | undefined
  let retryTrigger: HTMLButtonElement | undefined
  let documentGroup: HTMLElement | undefined
  let retryDocument: ((trigger: HTMLButtonElement) => void) | undefined
  let rolloutSearchField: HTMLInputElement | undefined
  let rolloutListElement: HTMLDivElement | undefined
  onCleanup(() => {
    disposed = true
    retryTrigger = undefined
    retireDetail()
  })

  const canBrowseRollouts = () => Boolean(selectedDirectory()) && !loadingRollouts() && rollouts().length > 0
  const canEnterRollouts = () => canBrowseRollouts() && rolloutSearchInput().trim() === submittedRolloutQuery()
  const rolloutNavigation = createSearchResultNavigation(() => {
    if (!canBrowseRollouts() || !rolloutListElement) return []
    return Array.from(rolloutListElement.querySelectorAll<HTMLButtonElement>('[data-ui="rollout-row-main"]:enabled'))
  }, {
    returnToSearch: () => rolloutSearchField,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content") ?? rolloutListElement,
    pageRow: (action) => action.closest<HTMLElement>(".knowledge-item-row"),
  })

  onCleanup(
    subscribeWorkLedgerChanges((event) => {
      if (
        event.type === "work-ledger.connected" ||
        (event.type === "work-ledger.changed" && event.sourceType === "project.updated")
      ) {
        refreshProjects()
      }
    }),
  )

  createEffect(() => {
    projectRefreshToken()
    const authority = captureApiAuthority()
    const retainProjects = !!loadedProjectsAuthority && isApiAuthorityCurrent(loadedProjectsAuthority)
    const controller = new AbortController()
    const ownsLoad = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    const previousFailure = untrack(projectLoadError)
    batch(() => {
      setLoadingProjects(true)
      if (previousFailure && !isApiAuthorityCurrent(previousFailure.authority)) {
        retryTrigger = undefined
        setProjectLoadError(undefined)
      }
      if (!retainProjects) {
        loadedProjectsAuthority = undefined
        setProjects([])
        setSelectedProjectKey(null)
      }
    })
    onCleanup(() => controller.abort())
    void (async () => {
      try {
        const rows = new Map<string, MemoryProjectOption>()
        let cursor: WorkLedgerCursor | null = null
        do {
          const result = await loadWorkLedger({ cursor, signal: controller.signal, authority })
          if (!ownsLoad()) return
          for (const project of result.rows) {
            if (project.kind !== "project") continue
            const key = projectDirectoryKey(project.directory)
            rows.set(key, { key, directory: project.directory, customName: project.title })
          }
          cursor = result.nextCursor
        } while (cursor)
        const currentDirectory = activeProjectDirectory()
        const currentKey = currentDirectory ? projectDirectoryKey(currentDirectory) : ""
        if (currentDirectory && !rows.has(currentKey)) {
          rows.set(currentKey, { key: currentKey, directory: currentDirectory })
        }
        const options = [...rows.values()]
        const selectedKey = retainProjects ? untrack(selectedProjectKey) : currentKey
        batch(() => {
          loadedProjectsAuthority = authority
          setProjects(options)
          setSelectedProjectKey(options.find((project) => project.key === selectedKey)?.key ?? options[0]?.key ?? null)
        })
        if (retryTrigger && retryTrigger.ownerDocument.activeElement === retryTrigger) {
          const destination = options.length ? projectInput : projectGroup
          if (destination?.isConnected) destination.focus({ preventScroll: true })
        }
        retryTrigger = undefined
        setProjectLoadError(undefined)
      } catch (cause) {
        if (!ownsLoad()) return
        setProjectLoadError({ authority, cause, operation: retainProjects ? "refresh" : "initial" })
      } finally {
        if (ownsLoad()) setLoadingProjects(false)
      }
    })()
  })

  // Reset rollout UI filters when switching project directory
  createEffect(() => {
    selectedDirectory()
    captureApiAuthority()
    setProjectOperation(undefined)
    onCleanup(() => setProjectOperation(undefined))
    batch(() => {
      setRolloutSearchInput("")
      setSubmittedRolloutQuery("")
      setProjectOrganizeError(undefined)
    })
  })

  let documentRead: AbortController | undefined
  function retireDocumentRead() {
    documentRead?.abort()
    documentRead = undefined
  }

  // The app-wide cache only orders reads for the active project. The picker
  // can display another project, so every panel read shares this same owner.
  function acceptDocument(value: ProjectMemoryDocument, refreshSummaries = false) {
    const accepted = documentValue()
    if (accepted && value.revision < accepted.revision) return
    setDocumentState({ status: "ready", value })
    if (refreshSummaries || (accepted && (accepted.revision !== value.revision || accepted.rolloutCount !== value.rolloutCount))) {
      setRolloutRefreshToken((v) => v + 1)
    }
  }

  async function readDocument(retry?: { trigger: HTMLButtonElement; cause: unknown }) {
    const directory = selectedDirectory()
    if (!directory || disposed || organizingProject()) return
    const authority = captureApiAuthority()
    retireDocumentRead()
    const request = documentRead = new AbortController()
    const current = () => documentRead === request && !disposed && !request.signal.aborted &&
      isApiAuthorityCurrent(authority) && selectedDirectory() === directory && !organizingProject()
    const refreshing = !!documentValue()
    if (!refreshing) setDocumentState(retry ? { status: "retrying", cause: retry.cause } : { status: "loading" })
    try {
      const value = await refreshProjectMemory({ authority, directory, signal: request.signal })
      if (!current()) return
      const restoreFocus = retry && retry.trigger.ownerDocument.activeElement === retry.trigger
      acceptDocument(value)
      if (restoreFocus && documentGroup?.isConnected) documentGroup.focus({ preventScroll: true })
    } catch (cause) {
      if (current() && !refreshing) setDocumentState({ status: "error", cause })
    } finally {
      if (documentRead === request) documentRead = undefined
    }
  }

  createEffect(() => {
    const directory = selectedDirectory()
    captureApiAuthority()
    setDocumentState(undefined)
    if (!directory) return
    retryDocument = (trigger) => {
      const state = documentState()
      if (state?.status === "error") void readDocument({ trigger, cause: state.cause })
    }
    // Silent consolidations can replace a document without changing either
    // the notice or the number of session summaries.
    const syncDocument = () => {
      if (!documentRead && documentValue()) void readDocument()
    }
    const refresh = createVisibilityInterval(syncDocument, PROJECT_MEMORY_REFRESH_MS, { onVisible: syncDocument })
    refresh.start()
    window.addEventListener("focus", syncDocument)
    onCleanup(() => {
      refresh.dispose()
      retireDocumentRead()
      retryDocument = undefined
      window.removeEventListener("focus", syncDocument)
    })
    void untrack(readDocument)
  })

  // Debounce live typing into submittedRolloutQuery while allowing instant submit/clear
  createEffect(() => {
    const draft = rolloutSearchInput().trim()
    if (!draft) {
      if (untrack(submittedRolloutQuery)) setSubmittedRolloutQuery("")
      return
    }
    if (draft === untrack(submittedRolloutQuery)) return
    const timer = setTimeout(() => {
      setSubmittedRolloutQuery(draft)
    }, 220)
    onCleanup(() => clearTimeout(timer))
  })

  // Load Project Session Rollout Summaries
  createEffect(() => {
    rolloutRefreshToken()
    const owner = rolloutOwner()
    const directory = selectedDirectory()
    const query = submittedRolloutQuery()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const ownsLoad = () =>
      !controller.signal.aborted &&
      isApiAuthorityCurrent(authority) &&
      selectedDirectory() === directory &&
      submittedRolloutQuery() === query

    if (!directory) {
      batch(() => {
        setLoadingRollouts(false)
        setRolloutListError(undefined)
      })
      return
    }

    const rolloutLimit = 100
    // Revalidating the same results must leave the search field editable.
    setLoadingRollouts(untrack(acceptedRolloutOwner) !== owner || !!untrack(rolloutListError))
    setRolloutListError(undefined)
    void (async () => {
      try {
        const response = await listProjectRollouts(query, {
          authority,
          directory,
          signal: controller.signal,
          limit: rolloutLimit,
        })
        if (!ownsLoad()) return
        acceptRollouts(owner, response.items)
        if (pendingDeleteFocus && pendingDeleteFocus.owner === owner) {
          const targetSessionID = pendingDeleteFocus.targetSessionID
          pendingDeleteFocus = undefined
          restorePostDeleteRolloutFocus(owner, targetSessionID)
        }
        if (shouldRefreshProjectMemoryForRollouts(untrack(documentValue), query, response.items.length, rolloutLimit)) {
          void readDocument()
        }
      } catch (cause) {
        if (!ownsLoad()) return
        setRolloutListError(cause)
      } finally {
        if (ownsLoad()) setLoadingRollouts(false)
      }
    })()
  })

  async function handleOrganizeProject() {
    const directory = selectedDirectory()
    if (disposed || !directory || organizingProject()) return
    const { owner, current } = captureProjectOrganization(directory)
    retireDocumentRead()
    setProjectOperation(owner)
    const owns = () => !disposed && current(projectOperation(), selectedDirectory())
    setProjectOrganizeError(undefined)
    try {
      const updated = await organizeProjectMemory({ ...owner, ownsResponse: owns })
      if (!owns()) return
      batch(() => {
        acceptDocument(updated, true)
        props.refreshGlobal()
      })
    } catch (cause) {
      if (owns()) {
        setProjectOrganizeError(cause)
      }
    } finally {
      if (owns()) {
        setProjectOperation(undefined)
        const status = documentState()?.status
        if (status === "loading" || status === "retrying") void readDocument()
      }
    }
  }

  let detailRead: {
    owner: ReturnType<typeof rolloutScope>
    sessionID: string
    controller: AbortController
    prior: RolloutDetailState | undefined
    pending: RolloutDetailState
  } | undefined

  function retireDetail() {
    const read = detailRead
    if (!read) return
    detailRead = undefined
    read.controller.abort()
    if (disposed || read.owner !== untrack(rolloutOwner)) return
    setRolloutDetails(prev => {
      if (prev[read.sessionID] !== read.pending) return prev
      const restored = { ...prev }
      if (read.prior) restored[read.sessionID] = read.prior
      else delete restored[read.sessionID]
      return restored
    })
  }
  createEffect(() => {
    rolloutOwner()
    setExpandedRolloutID(null)
    setRolloutDetails({})
    onCleanup(() => retireDetail())
  })

  function acceptRollouts(owner: ReturnType<typeof rolloutScope>, items: ProjectRolloutListItem[]) {
    const previous = new Map(rollouts().map(item => [item.sessionID, item]))
    const unchanged = new Set(items.filter(item => {
      const prior = previous.get(item.sessionID)
      return prior && prior.timeUpdated === item.timeUpdated && prior.sourceUpdatedAt === item.sourceUpdatedAt
    }).map(item => item.sessionID))
    const expanded = expandedRolloutID()
    batch(() => {
      if (detailRead && !unchanged.has(detailRead.sessionID)) retireDetail()
      setRolloutDetails(current => Object.fromEntries(Object.entries(current).filter(([id]) => unchanged.has(id))))
      setRolloutRows(reconcile(items, { key: "sessionID" }))
      setAcceptedRolloutOwner(owner)
      if (expanded && !items.some(item => item.sessionID === expanded)) setExpandedRolloutID(null)
    })
    if (expanded && expandedRolloutID() === expanded && !unchanged.has(expanded)) void loadRolloutDetail(expanded)
  }

  async function loadRolloutDetail(
    sessionID: string,
    retry?: { trigger: HTMLButtonElement; focusContent: () => void },
  ) {
    const current = rolloutDetails()[sessionID]
    if (disposed || current?.status === "loading" || current?.status === "retrying") return
    const owner = rolloutOwner()
    if (!rollouts().some(item => item.sessionID === sessionID)) return
    const { directory } = owner
    if (!directory) return
    const authority = captureApiAuthority()
    retireDetail()
    const controller = new AbortController()
    const pending: RolloutDetailState =
      retry && current?.status === "error"
        ? { status: "retrying", cause: current.cause }
        : { status: "loading" }
    detailRead = { owner, sessionID, controller, prior: current, pending }
    setRolloutDetails((prev) => ({ ...prev, [sessionID]: pending }))
    try {
      const detail = await readProjectRollout(sessionID, { authority, directory, signal: controller.signal })
      if (disposed || controller.signal.aborted || !isApiAuthorityCurrent(authority) || rolloutOwner() !== owner) return
      const restoreFocus =
        retry && expandedRolloutID() === sessionID && retry.trigger.ownerDocument.activeElement === retry.trigger
      setRolloutDetails((prev) => ({ ...prev, [sessionID]: { status: "ready", detail } }))
      if (restoreFocus) retry.focusContent()
    } catch (cause) {
      if (disposed || controller.signal.aborted || !isApiAuthorityCurrent(authority) || rolloutOwner() !== owner) return
      setRolloutDetails((prev) => ({ ...prev, [sessionID]: { status: "error", cause } }))
    } finally {
      if (detailRead?.controller === controller) detailRead = undefined
    }
  }

  function toggleRolloutExpanded(sessionID: string) {
    retireDetail()
    if (expandedRolloutID() === sessionID) {
      setExpandedRolloutID(null)
      return
    }
    setExpandedRolloutID(sessionID)
    const current = rolloutDetails()[sessionID]
    if (!current || current.status !== "ready") {
      void loadRolloutDetail(sessionID)
    }
  }

  let pendingDeleteFocus: { owner: ReturnType<typeof rolloutOwner>; targetSessionID: string | undefined } | undefined

  function restorePostDeleteRolloutFocus(
    owner: ReturnType<typeof rolloutOwner>,
    targetSessionID: string | undefined,
  ) {
    window.requestAnimationFrame(() => {
      if (disposed || rolloutOwner() !== owner) return
      const active = document.activeElement
      const lostFocus = !active || active === document.body || active === document.documentElement
      if (!lostFocus && !rolloutListElement?.contains(active)) return
      if (targetSessionID) {
        const nextAction = rolloutListElement?.querySelector<HTMLButtonElement>(
          `[data-id="${CSS.escape(targetSessionID)}"] [data-ui="rollout-row-main"]:enabled`,
        )
        if (nextAction?.isConnected) {
          nextAction.focus()
          return
        }
      }
      const firstAction = rolloutListElement?.querySelector<HTMLButtonElement>(
        '[data-ui="rollout-row-main"]:enabled',
      )
      if (firstAction?.isConnected) {
        firstAction.focus()
        return
      }
      if (rolloutSearchField?.isConnected && !rolloutSearchField.disabled) {
        rolloutSearchField.focus()
      }
    })
  }

  async function handleDeleteRollout(sessionID: string) {
    const owner = rolloutOwner()
    const { directory } = owner
    const currentItems = rollouts()
    const index = currentItems.findIndex((item) => item.sessionID === sessionID)
    if (disposed || !directory || deletingRollouts().has(sessionID) || index < 0) return
    const adjacentSessionID = currentItems[index + 1]?.sessionID ?? currentItems[index - 1]?.sessionID
    const rowElement = rolloutListElement?.querySelector<HTMLElement>(`[data-id="${CSS.escape(sessionID)}"]`)
    const doc = rowElement?.ownerDocument ?? document
    const canRestoreFocus = () => doc.activeElement === doc.body || rowElement?.contains(doc.activeElement)
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority) && rolloutOwner() === owner
    setDeletingRollouts((prev) => new Set([...prev, sessionID]))
    try {
      const receipt = await deleteProjectRollout(sessionID, { authority, directory })
      if (!owns()) return
      if (!receipt.deleted || receipt.sessionID !== sessionID) {
        setRolloutRefreshToken(v => v + 1)
        return
      }
      const shouldRestoreFocus = canRestoreFocus()
      if (shouldRestoreFocus) {
        pendingDeleteFocus = { owner, targetSessionID: adjacentSessionID }
      }
      batch(() => {
        setRolloutRows(reconcile(rollouts().filter(item => item.sessionID !== sessionID), { key: "sessionID" }))
        if (expandedRolloutID() === sessionID) setExpandedRolloutID(null)
        setRolloutRefreshToken(v => v + 1)
        void readDocument()
        props.refreshGlobal()
      })
      if (shouldRestoreFocus) {
        restorePostDeleteRolloutFocus(owner, adjacentSessionID)
      }
    } catch (cause) {
      if (owns()) {
        setRolloutListError(cause)
      }
    } finally {
      if (owns()) setDeletingRollouts((prev) => {
        const next = new Set(prev)
        next.delete(sessionID)
        return next
      })
    }
  }

  const pickerPlaceholder = createMemo(() => {
    if (projectLoadError()?.operation === "initial") return t("memory.project_picker_unavailable")
    if (loadingProjects() && projects().length === 0) return t("memory.project_picker_loading")
    if (projects().length === 0) return t("memory.project_picker_empty")
    return t("project_picker.search_placeholder")
  })

  return {
    number, directoryDescriptionID, projects, projectOptions, projectHints, setSelectedProjectKey,
    selectedProject, selectedDirectory, refreshProjects, loadingProjects, memoryPanelActive,
    projectLoadError, documentState, organizingProject, projectOrganizeError, documentValue,
    documentFailure, rolloutSearchInput, setRolloutSearchInput, submittedRolloutQuery,
    setSubmittedRolloutQuery, loadingRollouts, rolloutListError, setRolloutRefreshToken,
    expandedRolloutID, rolloutDetails, deletingRollouts, rollouts, canBrowseRollouts,
    canEnterRollouts, rolloutNavigation, handleOrganizeProject, loadRolloutDetail,
    toggleRolloutExpanded, handleDeleteRollout, pickerPlaceholder,
    get projectGroup() { return projectGroup },
    set projectGroup(value: typeof projectGroup) { projectGroup = value },
    get projectInput() { return projectInput },
    set projectInput(value: typeof projectInput) { projectInput = value },
    get retryTrigger() { return retryTrigger },
    set retryTrigger(value: typeof retryTrigger) { retryTrigger = value },
    get documentGroup() { return documentGroup },
    set documentGroup(value: typeof documentGroup) { documentGroup = value },
    get retryDocument() { return retryDocument },
    set retryDocument(value: typeof retryDocument) { retryDocument = value },
    get rolloutSearchField() { return rolloutSearchField },
    set rolloutSearchField(value: typeof rolloutSearchField) { rolloutSearchField = value },
    get rolloutListElement() { return rolloutListElement },
    set rolloutListElement(value: typeof rolloutListElement) { rolloutListElement = value },
  }
}
