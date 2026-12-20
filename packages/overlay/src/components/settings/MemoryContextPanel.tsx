import { Feedback } from "../ui/Feedback"
import { batch, createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { readGlobalConfig, saveGlobalGuard, type GuardEdit } from "../../services/config"
import { fileWorkbenchRevision } from "../../services/file-workbench"
import { loadConfigInfo } from "../../services/config-load"
import { appStore } from "../../store/app"
import { activeProjectDirectory } from "../../services/project-directory"
import {
  activeProjectMemoryDocument,
  addGlobalUserMemoryNote,
  captureProjectOrganization,
  deleteGlobalUserMemoryNote,
  deleteProjectRollout,
  fetchGlobalUserMemory,
  hasWorkspaceMemory,
  latestGlobalMemory,
  rolloutScope,
  listProjectRollouts,
  organizeGlobalUserMemory,
  organizeProjectMemory,
  readProjectRollout,
  refreshProjectMemory,
  updateGlobalUserMemory,
  type GlobalUserMemoryDocument,
  type ProjectMemoryDocument,
  type ProjectRolloutDetail,
  type ProjectRolloutListItem,
} from "../../services/project-memory"
import { loadWorkLedger, type WorkLedgerCursor } from "../../services/work-ledger"
import { subscribeWorkLedgerChanges } from "../../services/sse"
import { matchesSearchTerms } from "../../services/text-search"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { habitGuardReadiness, normalizeHabitGuardConfig, type HabitGuardMode } from "../../utils/habit-guard"
import { projectDirectoryHints, projectDirectoryKey, projectDisplayName } from "../../utils/project-directory"
import { localeTag, t } from "../../utils/i18n"
import { MemoryPanel } from "../MemoryPanel"
import { ArmedConfirmButton } from "../ui/ArmedConfirmButton"
import { AutoGrowTextarea } from "../ui/AutoGrowTextarea"
import { Badge, type BadgeTone } from "../ui/Badge"
import { Button } from "../ui/Button"
import { ComboboxControl } from "../ui/ComboboxControl"
import { Icon } from "../ui/Icon"
import { SearchField } from "../ui/SearchField"
import { SegmentedControl } from "../ui/SegmentedControl"
import { TextField } from "../ui/TextField"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "./layout"

interface MemoryProjectOption {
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

type GlobalDocumentState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; value: GlobalUserMemoryDocument }

type RolloutDetailState =
  | { status: "loading" }
  | { status: "error"; cause: unknown }
  | { status: "ready"; detail: ProjectRolloutDetail }

function projectName(project: MemoryProjectOption): string {
  return projectDisplayName({
    directory: project.directory,
    customName: project.customName,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project"),
  })
}

function rolloutOutcomeTone(outcome: ProjectRolloutListItem["outcome"]): BadgeTone {
  switch (outcome) {
    case "completed":
      return "ok"
    case "partial":
      return "accent"
    case "failed":
      return "bad"
    case "uncertain":
      return "warn"
  }
}

function rolloutOutcomeLabel(outcome: ProjectRolloutListItem["outcome"]): string {
  switch (outcome) {
    case "completed":
      return t("memory.rollout_outcome.completed")
    case "partial":
      return t("memory.rollout_outcome.partial")
    case "failed":
      return t("memory.rollout_outcome.failed")
    case "uncertain":
      return t("memory.rollout_outcome.uncertain")
  }
}

export function MemoryContextPanel() {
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

  // Personal preferences (Global USER_MEMORY.MD) state
  const [globalState, setGlobalState] = createSignal<GlobalDocumentState>({ status: "loading" })
  const [globalRefreshToken, setGlobalRefreshToken] = createSignal(0)
  const [organizingGlobal, setOrganizingGlobal] = createSignal(false)
  const [globalOrganizeError, setGlobalOrganizeError] = createSignal<unknown>()
  const [editingGlobal, setEditingGlobal] = createSignal(false)
  const [globalEditDraft, setGlobalEditDraft] = createSignal("")
  const [globalEditBaseRevision, setGlobalEditBaseRevision] = createSignal(0)
  const [savingGlobalEdit, setSavingGlobalEdit] = createSignal(false)
  const [globalEditError, setGlobalEditError] = createSignal<unknown>()
  const [globalNoteDraft, setGlobalNoteDraft] = createSignal("")
  const [addingGlobalNote, setAddingGlobalNote] = createSignal(false)
  const [globalNoteError, setGlobalNoteError] = createSignal<unknown>()
  const [deletingGlobalNotes, setDeletingGlobalNotes] = createSignal<ReadonlySet<string>>(new Set())

  const globalValue = createMemo(() => {
    const state = globalState()
    return state.status === "ready" ? state.value : undefined
  })
  const globalFailure = createMemo(() => {
    const state = globalState()
    return state.status === "error" || state.status === "retrying" ? state : undefined
  })

  const [globalGuard, setGlobalGuard] = createSignal<ReturnType<typeof normalizeHabitGuardConfig>>()
  const guard = () => globalGuard()!
  const effective = createMemo(() => normalizeHabitGuardConfig(appStore.config?.habit_guard))
  const overridden = () => activeProjectDirectory() && appStore.config && globalGuard() &&
    (effective().mode !== guard().mode || effective().max_interceptions !== guard().max_interceptions || effective().model !== guard().model)
  const [workspaceMemory, setWorkspaceMemory] = createSignal<boolean>()
  const [sourceFailure, setSourceFailure] = createSignal<unknown>()
  const [guardRefresh, retryGuard] = createSignal(0)
  const [savingGuard, setSavingGuard] = createSignal(false)
  const [guardError, setGuardError] = createSignal<{ kind: "committed" | "unconfirmed" | "rejected" | "read"; cause: unknown }>()
  const guardDisabled = () => !appStore.connected || !globalGuard() || savingGuard()
  const readiness = createMemo(() => {
    if (!appStore.config) return
    const mode = effective().mode
    const memory = appStore.config.experimental?.memory
    const doc = globalValue()
    const workspace = workspaceMemory()
    const project = activeProjectMemoryDocument()
    if (mode !== "off" && memory?.enabled !== false && memory?.auto_inject !== false &&
        (!doc || workspace === undefined || (activeProjectDirectory() && !project))) return
    return habitGuardReadiness({
      mode, memory, workspace: Boolean(workspace), project: Boolean(project?.content.trim()),
      global: Boolean(doc?.content.trim() || doc?.notes.some(note => note.content.trim())),
    })
  })
  createEffect(() => {
    guardRefresh()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setGlobalGuard(undefined)
    setGuardError(undefined)
    if (!appStore.connected) return
    const owns = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    void readGlobalConfig(authority, controller.signal).then(config => {
      if (owns()) setGlobalGuard(normalizeHabitGuardConfig(config.habit_guard))
    }, cause => {
      if (owns()) setGuardError({ kind: "read", cause })
    })
  })
  createEffect(() => {
    guardRefresh()
    fileWorkbenchRevision()
    const authority = captureApiAuthority()
    const directory = activeProjectDirectory()
    const controller = new AbortController()
    const signal = controller.signal
    onCleanup(() => controller.abort())
    setSourceFailure(undefined)
    setWorkspaceMemory(undefined)
    if (!appStore.connected) return
    if (!directory) return void setWorkspaceMemory(false)
    const owns = () => !signal.aborted && isApiAuthorityCurrent(authority) && directory === activeProjectDirectory()
    void Promise.all([
      untrack(activeProjectMemoryDocument) ?? refreshProjectMemory({ authority, directory, signal }),
      hasWorkspaceMemory(directory, authority, signal),
    ]).then(([, workspace]) => {
      if (owns()) setWorkspaceMemory(workspace)
    }, cause => {
      if (owns()) setSourceFailure(cause)
    })
  })
  const guardModes = (["intercept", "advisory", "off"] as const).map((value) => ({
    value,
    get label() { return t(`habit_guard.settings.mode.${value}`) },
    get disabled() { return guardDisabled() },
  }))
  const guardLimits = ["1", "2", "3"].map((value) => ({
    value,
    get label() { return t(`habit_guard.settings.limit.${value}`) },
    get disabled() { return guardDisabled() },
  }))

  async function changeGuard(change: GuardEdit) {
    if (guardDisabled()) return
    const authority = captureApiAuthority()
    setGuardError(undefined)
    setSavingGuard(true)
    try {
      const result = await saveGlobalGuard(change, authority)
      if (!isApiAuthorityCurrent(authority)) return
      if (result.kind !== "committed") {
        setGuardError({ kind: result.kind, cause: result.error })
        return
      }
      setGlobalGuard(normalizeHabitGuardConfig(result.config.habit_guard))
      if (result.error) setGuardError({ kind: "committed", cause: result.error })
      if (activeProjectDirectory()) {
        const issues = await loadConfigInfo(undefined, { authority })
        const failure = issues.find(issue => issue.resource === "config")
        if (failure) throw failure.cause
      }
    } catch (cause) {
      if (isApiAuthorityCurrent(authority)) setGuardError({ kind: "committed", cause })
    } finally {
      if (isApiAuthorityCurrent(authority)) setSavingGuard(false)
    }
  }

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

  let loadedProjectsAuthority: ApiAuthority | undefined
  let projectGroup: HTMLElement | undefined
  let projectInput: HTMLInputElement | undefined
  let retryTrigger: HTMLButtonElement | undefined
  let documentGroup: HTMLElement | undefined
  let retryDocument: ((trigger: HTMLButtonElement) => void) | undefined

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
    captureApiAuthority()
    setGlobalState({ status: "loading" })
    setGlobalEditDraft("")
    setGlobalEditBaseRevision(0)
    setGlobalNoteDraft("")
    setEditingGlobal(false)
    setSavingGlobalEdit(false)
    setSavingGuard(false)
    setGuardError(undefined)
    setAddingGlobalNote(false)
    setOrganizingGlobal(false)
    setDeletingGlobalNotes(new Set<string>())
    setGlobalEditError(undefined)
    setGlobalNoteError(undefined)
    setGlobalOrganizeError(undefined)
  })

  function publishGlobal(document: GlobalUserMemoryDocument) {
    setGlobalState(previous => ({
      status: "ready",
      value: latestGlobalMemory(previous.status === "ready" ? previous.value : undefined, document),
    }))
  }

  // Load Global USER_MEMORY.MD
  createEffect(() => {
    globalRefreshToken()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const owns = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    setGlobalState((prev) => (prev.status === "ready" ? prev : { status: "loading" }))
    void (async () => {
      try {
        const doc = await fetchGlobalUserMemory({ authority, signal: controller.signal })
        if (!owns()) return
        publishGlobal(doc)
      } catch (cause) {
        if (!owns()) return
        setGlobalState(previous => previous.status === "ready" ? previous : { status: "error", cause })
      }
    })()
  })

  async function handleOrganizeGlobal() {
    if (organizingGlobal() || savingGlobalEdit()) return
    const authority = captureApiAuthority()
    setOrganizingGlobal(true)
    setGlobalOrganizeError(undefined)
    try {
      const response = await organizeGlobalUserMemory({ authority })
      if (!isApiAuthorityCurrent(authority)) return
      publishGlobal(response.document)
    } catch (cause) {
      if (isApiAuthorityCurrent(authority)) setGlobalOrganizeError(cause)
    } finally {
      if (isApiAuthorityCurrent(authority)) setOrganizingGlobal(false)
    }
  }

  function beginEditGlobal() {
    const doc = globalValue()
    if (!doc) return
    setGlobalEditError(undefined)
    setGlobalEditDraft(doc.content)
    setGlobalEditBaseRevision(doc.revision)
    setEditingGlobal(true)
  }

  function cancelEditGlobal() {
    if (savingGlobalEdit()) return
    setGlobalEditError(undefined)
    setEditingGlobal(false)
  }

  async function handleSaveGlobalEdit(event?: Event) {
    event?.preventDefault()
    if (savingGlobalEdit() || !editingGlobal()) return
    const authority = captureApiAuthority()
    setSavingGlobalEdit(true)
    setGlobalEditError(undefined)
    try {
      const response = await updateGlobalUserMemory(globalEditDraft(), globalEditBaseRevision(), { authority })
      if (!isApiAuthorityCurrent(authority)) return
      publishGlobal(response.document)
      setEditingGlobal(false)
    } catch (cause) {
      if (isApiAuthorityCurrent(authority)) setGlobalEditError(cause)
    } finally {
      if (isApiAuthorityCurrent(authority)) setSavingGlobalEdit(false)
    }
  }

  async function handleAddGlobalNote(event?: Event) {
    event?.preventDefault()
    const content = globalNoteDraft().trim()
    if (!content || addingGlobalNote()) return
    const authority = captureApiAuthority()
    setAddingGlobalNote(true)
    setGlobalNoteError(undefined)
    try {
      const response = await addGlobalUserMemoryNote(content, { authority })
      if (!isApiAuthorityCurrent(authority)) return
      if (globalNoteDraft().trim() === content) setGlobalNoteDraft("")
      publishGlobal(response.document)
    } catch (cause) {
      if (isApiAuthorityCurrent(authority)) setGlobalNoteError(cause)
    } finally {
      if (isApiAuthorityCurrent(authority)) setAddingGlobalNote(false)
    }
  }

  async function handleDeleteGlobalNote(noteID: string) {
    if (deletingGlobalNotes().has(noteID)) return
    const authority = captureApiAuthority()
    setDeletingGlobalNotes((prev) => new Set([...prev, noteID]))
    try {
      const response = await deleteGlobalUserMemoryNote(noteID, { authority })
      if (!isApiAuthorityCurrent(authority)) return
      publishGlobal(response.document)
    } catch (cause) {
      if (isApiAuthorityCurrent(authority)) setGlobalNoteError(cause)
    } finally {
      if (isApiAuthorityCurrent(authority)) setDeletingGlobalNotes((prev) => {
        const next = new Set(prev)
        next.delete(noteID)
        return next
      })
    }
  }

  // Load project list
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
          destination?.focus({ preventScroll: true })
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
      if (restoreFocus) documentGroup?.focus({ preventScroll: true })
    }
    retryDocument = (trigger) => {
      const state = documentState()
      if (state?.status === "error") void read({ trigger, cause: state.cause })
    }
    void read()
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

    setLoadingRollouts(true)
    setRolloutListError(undefined)
    void (async () => {
      try {
        const response = await listProjectRollouts(query, {
          authority,
          directory,
          signal: controller.signal,
          limit: 100,
        })
        if (!ownsLoad()) return
        setAcceptedRollouts({ owner, items: response.items })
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
    if (!directory || organizingProject()) return
    const { owner, current } = captureProjectOrganization(directory)
    setProjectOperation(owner)
    const owns = () => current(projectOperation(), selectedDirectory())
    setProjectOrganizeError(undefined)
    try {
      const updated = await organizeProjectMemory({ ...owner, ownsResponse: owns })
      if (!owns()) return
      documentRead?.abort()
      batch(() => {
        setDocumentState({ status: "ready", value: updated })
        setRolloutRefreshToken((v) => v + 1)
        setGlobalRefreshToken((v) => v + 1)
      })
    } catch (cause) {
      if (owns()) {
        setProjectOrganizeError(cause)
      }
    } finally {
      if (owns()) setProjectOperation(undefined)
    }
  }

  let detailRead: AbortController | undefined
  createEffect(() => {
    rolloutOwner()
    rolloutRefreshToken()
    setExpandedRolloutID(null)
    setRolloutDetails({})
    onCleanup(() => detailRead?.abort())
  })

  async function loadRolloutDetail(sessionID: string) {
    const owner = rolloutOwner()
    if (!rollouts().some(item => item.sessionID === sessionID)) return
    const { directory } = owner
    if (!directory) return
    const authority = captureApiAuthority()
    detailRead?.abort()
    const controller = new AbortController()
    detailRead = controller
    setRolloutDetails((prev) => ({ ...prev, [sessionID]: { status: "loading" } }))
    try {
      const detail = await readProjectRollout(sessionID, { authority, directory, signal: controller.signal })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority) || rolloutOwner() !== owner) return
      setRolloutDetails((prev) => ({ ...prev, [sessionID]: { status: "ready", detail } }))
    } catch (cause) {
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority) || rolloutOwner() !== owner) return
      setRolloutDetails((prev) => ({ ...prev, [sessionID]: { status: "error", cause } }))
    } finally {
      if (detailRead === controller) detailRead = undefined
    }
  }

  function toggleRolloutExpanded(sessionID: string) {
    detailRead?.abort()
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
    if (!directory || deletingRollouts().has(sessionID) || !rollouts().some(item => item.sessionID === sessionID)) return
    const authority = captureApiAuthority()
    setDeletingRollouts((prev) => new Set([...prev, sessionID]))
    try {
      const receipt = await deleteProjectRollout(sessionID, { authority, directory })
      if (!isApiAuthorityCurrent(authority) || rolloutOwner() !== owner) return
      setRolloutRefreshToken(v => v + 1)
      if (!receipt.deleted || receipt.sessionID !== sessionID) return
      batch(() => {
        setAcceptedRollouts({ owner, items: rollouts().filter(item => item.sessionID !== sessionID) })
        if (expandedRolloutID() === sessionID) setExpandedRolloutID(null)
        setProjectDocRefreshToken((v) => v + 1)
        setGlobalRefreshToken((v) => v + 1)
      })
    } catch (cause) {
      if (isApiAuthorityCurrent(authority) && rolloutOwner() === owner) {
        setRolloutListError(cause)
      }
    } finally {
      if (rolloutOwner() === owner) setDeletingRollouts((prev) => {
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
  const number = (value: number) => new Intl.NumberFormat(localeTag()).format(value)

  return (
    <SettingsPanel class="memory-context-panel">
      <SettingsGroup
        id="globalUserPreferencesSection"
        title={t("memory.global_document")}
        description={t("memory.global_document_description")}
        aria-label={t("memory.global_document")}
        class="memory-global-document"
        actions={(
          <div class="memory-global-actions">
            <Show when={globalValue() && !editingGlobal()}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="global-memory-edit"
                disabled={organizingGlobal() || globalState().status === "loading"}
                onClick={beginEditGlobal}
              >
                <Icon name="edit" />
                {t("memory.global_edit")}
              </Button>
            </Show>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="global-memory-organize"
              disabled={organizingGlobal() || savingGlobalEdit() || editingGlobal() || globalState().status === "loading"}
              onClick={() => void handleOrganizeGlobal()}
            >
              <Icon name="refresh" />
              {t(organizingGlobal() ? "memory.banner_organizing" : "memory.banner_organize")}
            </Button>
          </div>
        )}
        contentInset
      >
        <Show when={globalState().status === "loading"}>
          <Feedback>{t("common.loading")}</Feedback>
        </Show>
        <Show when={globalFailure()}>
          {(failure) => (
            <Feedback
              tone="error"
              details={formatErrorDetails(failure().cause)}
              actions={(
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  onClick={() => setGlobalRefreshToken((v) => v + 1)}
                >
                  <Icon name="refresh" />{t("common.retry")}
                </Button>
              )}
            >
              {t("memory.global_document_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={globalOrganizeError()}>
          {(cause) => (
            <Feedback tone="error" details={formatErrorDetails(cause())}>
              {t("memory.global_organize_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={globalValue()}>
          {(value) => (
            <>
              <Show when={value().content || value().revision > 0}>
                <div class="memory-project-meta">
                  <span>{t("memory.project_revision", { value: number(value().revision) })}</span>
                  <span>
                    {value().tokenLimit
                      ? t("memory.global_tokens_budget", {
                          used: number(value().tokenCount),
                          limit: number(value().tokenLimit!),
                        })
                      : t("memory.project_tokens", { value: number(value().tokenCount) })}
                  </span>
                  <Show when={value().timeUpdated > 0}>
                    <span>{t("memory.updated", { value: new Date(value().timeUpdated).toLocaleString(localeTag()) })}</span>
                  </Show>
                </div>
              </Show>
              <Show when={value().pendingChanges > 0 && !editingGlobal()}>
                <Feedback>{t("memory.global_pending", { value: number(value().pendingChanges) })}</Feedback>
              </Show>
              <Show
                when={editingGlobal()}
                fallback={
                  <Show when={value().content} fallback={<SettingsEmpty>{t("memory.global_document_empty")}</SettingsEmpty>}>
                    <pre class="memory-project-content" tabIndex={0} aria-label={t("memory.global_document")}>
                      {value().content}
                    </pre>
                  </Show>
                }
              >
                <form class="memory-global-editor" onSubmit={(event) => void handleSaveGlobalEdit(event)}>
                  <TextField.Root>
                    <AutoGrowTextarea
                      value={globalEditDraft()}
                      maxLines={16}
                      rows={6}
                      placeholder={t("memory.global_edit_placeholder")}
                      aria-label={t("memory.global_document")}
                      data-ui="global-memory-editor-input"
                      disabled={savingGlobalEdit()}
                      onInput={(event) => setGlobalEditDraft(event.currentTarget.value)}
                    />
                  </TextField.Root>
                  <Show when={globalEditError()}>
                    {(cause) => (
                      <Feedback tone="error" details={formatErrorDetails(cause())}>
                        {t("memory.global_edit_failed")}
                      </Feedback>
                    )}
                  </Show>
                  <div class="memory-global-editor-actions">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="global-memory-edit-cancel"
                      disabled={savingGlobalEdit()}
                      onClick={cancelEditGlobal}
                    >
                      {t("memory.global_edit_cancel")}
                    </Button>
                    <Button
                      type="submit"
                      variant="solid"
                      size="sm"
                      tone="accent"
                      data-ui="global-memory-edit-save"
                      disabled={savingGlobalEdit()}
                    >
                      <Icon name="check" />
                      {t(savingGlobalEdit() ? "memory.global_edit_saving" : "memory.global_edit_save")}
                    </Button>
                  </div>
                </form>
              </Show>
              <div class="memory-global-notes-block">
                <p class="memory-global-notes-title">{t("memory.global_notes_heading")}</p>
                <form class="memory-global-note-form" onSubmit={(event) => void handleAddGlobalNote(event)}>
                  <TextField.Root size="sm">
                    <TextField.Input
                      type="text"
                      value={globalNoteDraft()}
                      placeholder={t("memory.global_note_placeholder")}
                      aria-label={t("memory.global_note_placeholder")}
                      data-ui="global-memory-note-input"
                      disabled={addingGlobalNote()}
                      onInput={(event) => setGlobalNoteDraft(event.currentTarget.value)}
                    />
                  </TextField.Root>
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    data-ui="global-memory-note-add"
                    disabled={addingGlobalNote() || !globalNoteDraft().trim()}
                  >
                    <Icon name="plus" />
                    {t(addingGlobalNote() ? "memory.global_note_adding" : "memory.global_note_add")}
                  </Button>
                </form>
                <Show when={globalNoteError()}>
                  {(cause) => (
                    <Feedback tone="error" details={formatErrorDetails(cause())}>
                      {t("memory.global_note_failed")}
                    </Feedback>
                  )}
                </Show>
                <Show when={value().notes.length > 0}>
                  <div class="memory-global-note-list">
                    <For each={value().notes}>
                      {(note) => (
                        <div class="memory-global-note-row" data-note-id={note.id}>
                          <span class="memory-global-note-text">{note.content}</span>
                          <ArmedConfirmButton
                            type="button"
                            variant="outline"
                            size="icon"
                            tone="danger"
                            data-chrome="icon-action"
                            data-ui="delete-global-note"
                            label={t("memory.delete_button_title", { title: note.content })}
                            armedDescription={t("memory.delete_confirm", { title: note.content })}
                            disabled={deletingGlobalNotes().has(note.id)}
                            onConfirm={() => void handleDeleteGlobalNote(note.id)}
                            confirmChildren={<Icon name="check" size="compact" />}
                          >
                            <Icon name="delete" />
                          </ArmedConfirmButton>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </>
          )}
        </Show>
      </SettingsGroup>

      <SettingsGroup
        id="habitDeliveryGuardSection"
        class="habit-guard-settings"
        title={t("habit_guard.settings.title")}
        description={t("habit_guard.settings.description")}
        aria-label={t("habit_guard.settings.title")}
        aria-busy={savingGuard()}
      >
        <Show when={globalGuard()}>
          <SettingsRow
            title={t("habit_guard.settings.mode")}
            desc={t(`habit_guard.settings.hint.${guard().mode}`)}
            align="center"
            actions={
              <div data-ui="habit-guard-mode">
                <SegmentedControl<HabitGuardMode>
                  size="sm"
                  ariaLabel={t("habit_guard.settings.mode")}
                  value={guard().mode}
                  options={guardModes}
                  onChange={(mode) => void changeGuard({ mode })}
                />
              </div>
            }
          />
          <Show when={guard().mode === "intercept"}>
            <SettingsRow
              title={t("habit_guard.settings.limit")}
              desc={t("habit_guard.settings.limit_hint")}
              align="center"
              actions={
                <div data-ui="habit-guard-max">
                  <SegmentedControl
                    size="sm"
                    ariaLabel={t("habit_guard.settings.limit")}
                    value={String(guard().max_interceptions)}
                    options={guardLimits}
                    onChange={(value) => void changeGuard({ max_interceptions: Number(value) })}
                  />
                </div>
              }
            />
          </Show>
          <Show when={overridden()}>
            <SettingsRow title={t("habit_guard.settings.effective")} desc={t("habit_guard.settings.policy", {
              mode: t(`habit_guard.settings.mode.${effective().mode}`),
              limit: effective().max_interceptions,
              model: effective().model ?? t("habit_guard.settings.default_model"),
            })} />
          </Show>
        </Show>
        <Show when={savingGuard() || readiness()}>
          <div class="habit-guard-settings__status" role="status">
            <Icon name={savingGuard() ? "loading" : readiness() === "active" ? "status-completed" : "info-circle"} size="compact" />
            {savingGuard() ? t("common.saving") : t(`habit_guard.settings.${readiness()}`)}
          </div>
        </Show>
        <Show when={guardError()}>
          {(failure) => (
            <Feedback tone={failure().kind === "committed" ? "warning" : "error"}>
              {t(({ committed: "habit_guard.settings.refresh_failed", rejected: "settings.save_failed",
                unconfirmed: "habit_guard.settings.unconfirmed", read: "habit_guard.settings.read_failed" })[failure().kind],
                { error: formatErrorSummary(failure().cause) })}
            </Feedback>
          )}
        </Show>
        <Show when={sourceFailure()}>
          <Feedback tone="error">{t("habit_guard.settings.read_failed", { error: formatErrorSummary(sourceFailure()) })}</Feedback>
        </Show>
        <Show when={sourceFailure() || guardError()}>
          <Button variant="outline" tone="neutral" size="sm" disabled={savingGuard()} onClick={() => retryGuard(n => n + 1)}>{t("common.retry")}</Button>
        </Show>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.project_picker_label")}
        description={t("memory.project_picker_description")}
        aria-label={t("memory.project_picker_label")}
        tabIndex={-1}
        ref={projectGroup}
        contentInset
      >
        <div class="memory-project-picker">
          <div class="memory-project-control">
            <ComboboxControl<MemoryProjectOption>
              presentation="popup"
              options={projectOptions()}
              value={selectedProject()}
              onChange={(project) => { if (project) setSelectedProjectKey(project.key) }}
              optionValue="key"
              optionTextValue={(project) => `${projectName(project)} ${project.directory}`}
              optionLabel={projectName}
              placeholder={pickerPlaceholder()}
              defaultFilter={(project, query) => matchesSearchTerms(query.replaceAll("\\", "/"), [
                projectName(project), project.directory.replaceAll("\\", "/"),
              ])}
              allowsEmptyCollection
              closeOnSelection
              disallowEmptySelection
              emptyContent={t("project_picker.no_matches")}
              disabled={projects().length === 0}
              inputDataUI="memory-project-picker"
              inputRef={(element) => { projectInput = element }}
              inputTitle={selectedDirectory() ?? pickerPlaceholder()}
              ariaLabel={t("memory.project_picker_label")}
              ariaDescribedBy={selectedProject() ? directoryDescriptionID : undefined}
              renderOptionLabel={(project) => (
                <>
                  {projectName(project)}
                  <Show when={projectHints().get(project.directory)}>
                    {(hint) => <small class="memory-project-option-hint"><bdi>{hint()}</bdi></small>}
                  </Show>
                </>
              )}
              renderOptionDescription={(project) => projectHints().has(project.directory) ? undefined : project.directory}
              optionDescriptionClass="memory-project-option-hint"
              optionData={(project) => ({ "data-project-directory": project.directory })}
            />
            <Show when={projectHints().get(selectedDirectory() ?? "")}>
              {(hint) => <bdi class="memory-project-value-hint" aria-hidden="true">{hint()}</bdi>}
            </Show>
          </div>
          <Show when={selectedProject()}>
            {(project) => <div class="memory-project-directory" id={directoryDescriptionID}>{project().directory}</div>}
          </Show>
          <Show when={projectLoadError()}>
            {(failure) => (
              <Feedback
                tone="error"
                details={formatErrorDetails(failure().cause)}
                actions={(
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-disabled={loadingProjects() || undefined}
                    onClick={(event) => {
                      if (loadingProjects()) return
                      retryTrigger = event.currentTarget
                      refreshProjects()
                    }}
                  >
                    <Icon name="refresh" />{loadingProjects() ? t("common.loading") : t("common.retry")}
                  </Button>
                )}
              >
                {t(failure().operation === "refresh" ? "memory.project_picker_refresh_failed" : "memory.project_picker_load_failed")}
              </Feedback>
            )}
          </Show>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.project_document")}
        description={t("memory.project_document_description")}
        aria-label={t("memory.project_document")}
        class="memory-project-document"
        tabIndex={-1}
        ref={documentGroup}
        actions={(
          <Show when={selectedProject()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="project-memory-organize"
              disabled={organizingProject() || documentState()?.status === "loading"}
              onClick={() => void handleOrganizeProject()}
            >
              <Icon name="refresh" />
              {t(organizingProject() ? "memory.banner_organizing" : "memory.banner_organize")}
            </Button>
          </Show>
        )}
        contentInset
      >
        <Show when={documentState()?.status === "loading"}><Feedback>{t("common.loading")}</Feedback></Show>
        <Show when={documentFailure()}>
          {(failure) => (
            <Feedback
              tone="error"
              details={formatErrorDetails(failure().cause)}
              actions={(
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={failure().status === "retrying" || undefined}
                  onClick={(event) => retryDocument?.(event.currentTarget)}
                >
                  <Icon name="refresh" />{t(failure().status === "retrying" ? "common.loading" : "common.retry")}
                </Button>
              )}
            >
              {t("memory.project_document_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={projectOrganizeError()}>
          {(cause) => (
            <Feedback tone="error" details={formatErrorDetails(cause())}>
              {t("memory.banner_organize_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={documentValue()}>
          {(value) => (
            <>
              <Show when={value().content || value().rolloutCount > 0 || value().revision > 0}>
                <div class="memory-project-meta">
                  <span>{t("memory.project_revision", { value: number(value().revision) })}</span>
                  <span>{t("memory.project_tokens", { value: number(value().tokenCount) })}</span>
                  <span>{t("memory.project_rollout_count", { value: number(value().rolloutCount ?? 0) })}</span>
                  <Show when={value().timeUpdated > 0}>
                    <span>{t("memory.updated", { value: new Date(value().timeUpdated).toLocaleString(localeTag()) })}</span>
                  </Show>
                </div>
              </Show>
              <Show when={value().pendingCount > 0}>
                <Feedback>{t("memory.project_pending", { value: number(value().pendingCount) })}</Feedback>
              </Show>
              <Show when={value().content} fallback={<SettingsEmpty>{t("memory.project_document_empty")}</SettingsEmpty>}>
                <pre class="memory-project-content" tabIndex={0} aria-label={t("memory.project_document")}>
                  {value().content}
                </pre>
              </Show>
            </>
          )}
        </Show>
        <Show when={!selectedProject() && !loadingProjects()}>
          <SettingsEmpty>{t("memory.none_unselected")}</SettingsEmpty>
        </Show>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.rollouts_title")}
        description={t("memory.rollouts_description")}
        aria-label={t("memory.rollouts_title")}
        contentInset
      >
        <Show
          when={selectedProject()}
          fallback={<SettingsEmpty>{t("memory.none_unselected")}</SettingsEmpty>}
        >
          <div class="memory-rollouts-panel">
            <div class="knowledge-toolbar">
              <SearchField
                clearable
                class="memory-search"
                value={rolloutSearchInput()}
                placeholder={t("memory.rollouts_search_placeholder")}
                ariaLabel={t("memory.rollouts_search_placeholder")}
                clearLabel={t("common.clear")}
                submitLabel={t("common.search")}
                disabled={!selectedDirectory()}
                readOnly={loadingRollouts()}
                inputDataUI="rollout-search-input"
                clearDataUI="rollout-search-clear"
                submitDataUI="rollout-search-submit"
                onValueChange={(next) => {
                  setRolloutSearchInput(next)
                  if (!next.trim() && submittedRolloutQuery()) {
                    setSubmittedRolloutQuery("")
                  }
                }}
                onClear={() => {
                  setRolloutSearchInput("")
                  setSubmittedRolloutQuery("")
                }}
                onSubmit={() => setSubmittedRolloutQuery(rolloutSearchInput().trim())}
              />
            </div>

            <Show when={loadingRollouts() && rollouts().length === 0}>
              <Feedback>{t("common.loading")}</Feedback>
            </Show>

            <Show when={rolloutListError()}>
              {(cause) => (
                <Feedback
                  tone="error"
                  details={formatErrorDetails(cause())}
                  actions={(
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      onClick={() => setRolloutRefreshToken((v) => v + 1)}
                    >
                      <Icon name="refresh" />{t("common.retry")}
                    </Button>
                  )}
                >
                  {t("memory.rollouts_load_failed")}
                </Feedback>
              )}
            </Show>

            <div class="knowledge-list" data-ui="rollout-summary-list">
              <Show
                when={rollouts().length > 0}
                fallback={(
                  <Show when={!loadingRollouts() && !rolloutListError()}>
                    <SettingsEmpty>
                      {submittedRolloutQuery()
                        ? t("memory.rollouts_no_results", { query: submittedRolloutQuery() })
                        : t("memory.rollouts_empty")}
                    </SettingsEmpty>
                  </Show>
                )}
              >
                <Show when={submittedRolloutQuery()}>
                  {(q) => (
                    <p class="knowledge-results-query" role="status">
                      {t("memory.results_for", { query: q() })}
                    </p>
                  )}
                </Show>
                <For each={rollouts()}>
                  {(item) => {
                    const expanded = () => expandedRolloutID() === item.sessionID
                    const detailState = () => rolloutDetails()[item.sessionID]
                    const detail = () => {
                      const state = detailState()
                      return state?.status === "ready" ? state.detail : undefined
                    }
                    const detailId = () => `rollout-detail-${item.sessionID.replace(/[^A-Za-z0-9_-]/g, "-")}`

                    return (
                      <div
                        class="knowledge-item"
                        data-id={item.sessionID}
                        data-expanded={expanded() ? "true" : "false"}
                      >
                        <div class="knowledge-item-row">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            tone="neutral"
                            class="knowledge-item-main"
                            data-chrome="row-action"
                            data-ui="rollout-row-main"
                            aria-expanded={expanded()}
                            aria-controls={expanded() ? detailId() : undefined}
                            onClick={() => toggleRolloutExpanded(item.sessionID)}
                          >
                            <span class="knowledge-item-title">{item.title}</span>
                            <span class="knowledge-item-meta-row">
                              <Badge tone={rolloutOutcomeTone(item.outcome)} size="sm">
                                {rolloutOutcomeLabel(item.outcome)}
                              </Badge>
                              <span class="memory-rollout-citation">{item.citation}</span>
                              <span class="knowledge-item-meta">
                                {t("memory.rollouts_usage_count", { value: number(item.usageCount) })}
                                {" · "}
                                {t("memory.project_tokens", { value: number(item.tokenCount) })}
                                {" · "}
                                {new Date(item.sourceUpdatedAt).toLocaleDateString(localeTag())}
                              </span>
                            </span>
                            <span class="memory-rollout-handoff">{item.handoffSummary}</span>
                            <Show when={item.excerpt && item.excerpt !== item.handoffSummary}>
                              <span class="knowledge-item-meta knowledge-item-excerpt">{item.excerpt}</span>
                            </Show>
                          </Button>
                          <ArmedConfirmButton
                            type="button"
                            variant="outline"
                            size="icon"
                            tone="danger"
                            data-chrome="icon-action"
                            data-action="delete-memory"
                            data-ui="delete-rollout"
                            data-id={item.sessionID}
                            label={t("memory.delete_button_title", { title: item.title })}
                            armedDescription={t("memory.delete_confirm", { title: item.title })}
                            disabled={deletingRollouts().has(item.sessionID)}
                            onConfirm={() => void handleDeleteRollout(item.sessionID)}
                            confirmChildren={<Icon name="check" size="compact" />}
                          >
                            <Icon name="delete" />
                          </ArmedConfirmButton>
                        </div>

                        <Show when={expanded()}>
                          <div id={detailId()} class="memory-inline-detail">
                            <Show when={detailState()?.status === "loading"}>
                              <div class="loading-hint">{t("common.loading")}</div>
                            </Show>
                            <Show when={detailState()?.status === "error" ? detailState() : undefined}>
                              {(errState) => (
                                <Feedback
                                  tone="error"
                                  details={
                                    errState().status === "error"
                                      ? formatErrorDetails((errState() as { status: "error"; cause: unknown }).cause)
                                      : undefined
                                  }
                                  actions={(
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="neutral"
                                      onClick={() => void loadRolloutDetail(item.sessionID)}
                                    >
                                      <Icon name="refresh" />{t("common.retry")}
                                    </Button>
                                  )}
                                >
                                  {t("memory.rollouts_detail_failed")}
                                </Feedback>
                              )}
                            </Show>
                            <Show when={detail()}>
                              {(d) => (
                                <>
                                  <Show when={d().pointers.length > 0}>
                                    <div class="memory-rollout-chip-group">
                                      <span class="memory-rollout-chip-label">{t("memory.rollouts_pointers_label")}:</span>
                                      <For each={d().pointers}>
                                        {(pointer) => <span class="memory-rollout-chip">{pointer}</span>}
                                      </For>
                                    </div>
                                  </Show>
                                  <Show when={d().keywords.length > 0}>
                                    <div class="memory-rollout-chip-group">
                                      <span class="memory-rollout-chip-label">{t("memory.rollouts_keywords_label")}:</span>
                                      <For each={d().keywords}>
                                        {(keyword) => <span class="memory-rollout-chip">{keyword}</span>}
                                      </For>
                                    </div>
                                  </Show>
                                  <pre
                                    class="memory-detail-content"
                                    role="region"
                                    aria-label={t("memory.original_content_label", { title: d().title })}
                                    tabIndex={0}
                                  >
                                    {d().content || t("memory.empty_value")}
                                  </pre>
                                </>
                              )}
                            </Show>
                          </div>
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </Show>
            </div>
          </div>
        </Show>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.saved_context")}
        description={t("memory.saved_context_description")}
        contentInset
      >
        <MemoryPanel directory={selectedDirectory} active={memoryPanelActive()} />
      </SettingsGroup>
    </SettingsPanel>
  )
}
