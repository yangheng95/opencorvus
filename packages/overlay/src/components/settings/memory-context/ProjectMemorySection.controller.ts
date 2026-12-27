import { batch, createEffect, createMemo, createSignal, createUniqueId, onCleanup, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { activeProjectDirectory } from "../../../services/project-directory"
import {
  captureProjectOrganization, deleteProjectRollout, rolloutScope, listProjectRollouts,
  organizeProjectMemory, readProjectRollout, refreshProjectMemory, shouldRefreshProjectMemoryForRollouts,
  type ProjectMemoryDocument, type ProjectRolloutDetail, type ProjectRolloutListItem,
} from "../../../services/project-memory"
import { loadWorkLedger, type WorkLedgerCursor } from "../../../services/work-ledger"
import { subscribeWorkLedgerChanges } from "../../../services/sse"
import { projectDirectoryHints, projectDirectoryKey, projectDisplayName } from "../../../utils/project-directory"
import { localeTag, t } from "../../../utils/i18n"
import { createSearchResultNavigation } from "../../ui/SearchField"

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
  return projectDisplayName({
    directory: project.directory,
    customName: project.customName,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project"),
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
  const [projectDocRefreshToken, setProjectDocRefreshToken] = createSignal(0)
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
  const [acceptedRollouts, setAcceptedRollouts] = createSignal<{
    owner: ReturnType<typeof rolloutScope>
    items: ProjectRolloutListItem[]
  }>()
  const [rolloutSearchInput, setRolloutSearchInput] = createSignal("")
  const [submittedRolloutQuery, setSubmittedRolloutQuery] = createSignal("")
  const [loadingRollouts, setLoadingRollouts] = createSignal(false)
  const [rolloutListError, setRolloutListError] = createSignal<unknown>()
  const [rolloutRefreshToken, setRolloutRefreshToken] = createSignal(0)
  const [expandedRolloutID, setExpandedRolloutID] = createSignal<string | null>(null)
  const [rolloutDetails, setRolloutDetails] = createSignal<Record<string, RolloutDetailState>>({})
  const [deletingRollouts, setDeletingRollouts] = createSignal<ReadonlySet<string>>(new Set())

  const rolloutOwner = createMemo(() => rolloutScope(captureApiAuthority(), selectedDirectory(), submittedRolloutQuery()))
  const rollouts = createMemo(() => {
    const accepted = acceptedRollouts()
    return accepted?.owner === rolloutOwner() ? accepted.items : []
  })
  createEffect(() => {
    rolloutOwner()
    setAcceptedRollouts(undefined)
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
  // Load Project MEMORY.MD
  createEffect(() => {
    projectDocRefreshToken()
    const directory = selectedDirectory()
    const authority = captureApiAuthority()
    let active = true
    onCleanup(() => {
      active = false
      documentRead?.abort()
      retryDocument = undefined
    })
    const ownsLoad = () => active && isApiAuthorityCurrent(authority) && selectedDirectory() === directory
    if (!directory) {
      setDocumentState(undefined)
      return
    }
    const read = async (retry?: { trigger: HTMLButtonElement; cause: unknown }) => {
      if (!ownsLoad()) return
      documentRead?.abort()
      documentRead = new AbortController()
      const { signal } = documentRead
      setDocumentState(retry ? { status: "retrying", cause: retry.cause } : { status: "loading" })
      let value: ProjectMemoryDocument
      try {
        value = await refreshProjectMemory({ authority, directory, signal })
      } catch (cause) {
        if (!signal.aborted && ownsLoad()) setDocumentState({ status: "error", cause })
        return
      }
      if (signal.aborted || !ownsLoad()) return
      const restoreFocus = retry && retry.trigger.ownerDocument.activeElement === retry.trigger
      setDocumentState({ status: "ready", value })
      if (restoreFocus && documentGroup?.isConnected) documentGroup.focus({ preventScroll: true })
    }
    retryDocument = (trigger) => {
      const state = documentState()
      if (state?.status === "error") void read({ trigger, cause: state.cause })
    }
    void read()
    const syncOnFocus = () => {
      if (!ownsLoad() || documentState()?.status !== "ready" || organizingProject()) return
      void refreshProjectMemory({ authority, directory })
        .then((value) => {
          if (ownsLoad() && documentState()?.status === "ready") {
            setDocumentState({ status: "ready", value })
          }
        })
        .catch(() => undefined)
    }
    window.addEventListener("focus", syncOnFocus)
    onCleanup(() => window.removeEventListener("focus", syncOnFocus))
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
        setAcceptedRollouts(undefined)
        setLoadingRollouts(false)
        setRolloutListError(undefined)
      })
      return
    }

    const rolloutLimit = 100
    setLoadingRollouts(true)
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
        setAcceptedRollouts({ owner, items: response.items })
        if (shouldRefreshProjectMemoryForRollouts(untrack(documentValue), query, response.items.length, rolloutLimit)) {
          void refreshProjectMemory({ authority, directory, signal: controller.signal })
            .then((value) => {
              if (!controller.signal.aborted && ownsLoad()) {
                setDocumentState({ status: "ready", value })
              }
            })
            .catch(() => undefined)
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
    setProjectOperation(owner)
    const owns = () => !disposed && current(projectOperation(), selectedDirectory())
    setProjectOrganizeError(undefined)
    try {
      const updated = await organizeProjectMemory({ ...owner, ownsResponse: owns })
      if (!owns()) return
      documentRead?.abort()
      batch(() => {
        setDocumentState({ status: "ready", value: updated })
        setRolloutRefreshToken((v) => v + 1)
        props.refreshGlobal()
      })
    } catch (cause) {
      if (owns()) {
        setProjectOrganizeError(cause)
      }
    } finally {
      if (owns()) setProjectOperation(undefined)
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
    rolloutRefreshToken()
    setExpandedRolloutID(null)
    setRolloutDetails({})
    onCleanup(() => retireDetail())
  })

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
      setRolloutRefreshToken(v => v + 1)
      if (!receipt.deleted || receipt.sessionID !== sessionID) return
      const shouldRestoreFocus = canRestoreFocus()
      batch(() => {
        setAcceptedRollouts({ owner, items: rollouts().filter(item => item.sessionID !== sessionID) })
        if (expandedRolloutID() === sessionID) setExpandedRolloutID(null)
        setProjectDocRefreshToken((v) => v + 1)
        props.refreshGlobal()
      })
      if (shouldRestoreFocus) {
        window.requestAnimationFrame(() => {
          if (!owns() || !canRestoreFocus()) return
          if (adjacentSessionID) {
            const nextAction = rolloutListElement?.querySelector<HTMLButtonElement>(
              `[data-id="${CSS.escape(adjacentSessionID)}"] [data-ui="rollout-row-main"]:enabled`,
            )
            if (nextAction?.isConnected) {
              nextAction.focus()
              return
            }
          }
          if (rolloutSearchField?.isConnected && !rolloutSearchField.disabled) {
            rolloutSearchField.focus()
          }
        })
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
