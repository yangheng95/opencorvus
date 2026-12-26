import { Feedback } from "../../ui/Feedback"
import {
  batch, createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack,
} from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { activeProjectDirectory } from "../../../services/project-directory"
import {
  captureProjectOrganization, deleteProjectRollout, rolloutScope, listProjectRollouts,
  organizeProjectMemory, readProjectRollout, refreshProjectMemory, type ProjectMemoryDocument,
  type ProjectRolloutDetail, type ProjectRolloutListItem,
} from "../../../services/project-memory"
import { loadWorkLedger, type WorkLedgerCursor } from "../../../services/work-ledger"
import { subscribeWorkLedgerChanges } from "../../../services/sse"
import { matchesSearchTerms } from "../../../services/text-search"
import { formatErrorDetails } from "../../../utils/error-details"
import {
  projectDirectoryHints, projectDirectoryKey, projectDisplayName,
} from "../../../utils/project-directory"
import { localeTag, t, tc } from "../../../utils/i18n"
import { MemoryPanel } from "../../MemoryPanel"
import { ArmedConfirmButton } from "../../ui/ArmedConfirmButton"
import { Badge, type BadgeTone } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { ComboboxControl } from "../../ui/ComboboxControl"
import { Icon } from "../../ui/Icon"
import { createSearchResultNavigation, SearchField } from "../../ui/SearchField"
import { SettingsEmpty, SettingsGroup } from "../layout"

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

type RolloutDetailState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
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

export function ProjectMemorySection(props: { refreshGlobal: () => void; number: (value: number) => string }) {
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
    detailRead?.abort()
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

  let detailRead: AbortController | undefined
  createEffect(() => {
    rolloutOwner()
    rolloutRefreshToken()
    setExpandedRolloutID(null)
    setRolloutDetails({})
    onCleanup(() => detailRead?.abort())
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
    detailRead?.abort()
    const controller = new AbortController()
    detailRead = controller
    const pending: RolloutDetailState =
      retry && current?.status === "error"
        ? { status: "retrying", cause: current.cause }
        : { status: "loading" }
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
    if (disposed || !directory || deletingRollouts().has(sessionID) || !rollouts().some(item => item.sessionID === sessionID)) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority) && rolloutOwner() === owner
    setDeletingRollouts((prev) => new Set([...prev, sessionID]))
    try {
      const receipt = await deleteProjectRollout(sessionID, { authority, directory })
      if (!owns()) return
      setRolloutRefreshToken(v => v + 1)
      if (!receipt.deleted || receipt.sessionID !== sessionID) return
      batch(() => {
        setAcceptedRollouts({ owner, items: rollouts().filter(item => item.sessionID !== sessionID) })
        if (expandedRolloutID() === sessionID) setExpandedRolloutID(null)
        setProjectDocRefreshToken((v) => v + 1)
        props.refreshGlobal()
      })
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

  return (
    <>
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
                    aria-busy={loadingProjects() || undefined}
                    onClick={(event) => {
                      if (loadingProjects()) return
                      retryTrigger = event.currentTarget
                      refreshProjects()
                    }}
                  >
                    <Icon name="refresh" />{loadingProjects() ? t("common.retrying") : t("common.retry")}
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
              disabled={documentState()?.status === "loading"}
              aria-disabled={organizingProject() || undefined}
              aria-busy={organizingProject() || undefined}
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
                  aria-busy={failure().status === "retrying" || undefined}
                  onClick={(event) => retryDocument?.(event.currentTarget)}
                >
                  <Icon name="refresh" />{t(failure().status === "retrying" ? "common.retrying" : "common.retry")}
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
                  <span>{tc("memory.project_tokens", value().tokenCount, { value: number(value().tokenCount) })}</span>
                  <span>{tc("memory.project_rollout_count", value().rolloutCount ?? 0, { value: number(value().rolloutCount ?? 0) })}</span>
                  <Show when={value().timeUpdated > 0}>
                    <span>{t("memory.updated", { value: new Date(value().timeUpdated).toLocaleString(localeTag()) })}</span>
                  </Show>
                </div>
              </Show>
              <Show when={value().pendingCount > 0}>
                <Feedback>{tc("memory.project_pending", value().pendingCount, { value: number(value().pendingCount) })}</Feedback>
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
                ariaKeyShortcuts={canEnterRollouts() ? "ArrowUp ArrowDown" : undefined}
                clearLabel={t("common.clear")}
                submitLabel={t("common.search")}
                disabled={!selectedDirectory()}
                readOnly={loadingRollouts()}
                inputRef={(element) => { rolloutSearchField = element }}
                resultFocusTarget={(edge) => (canEnterRollouts() ? rolloutNavigation.resultFocusTarget(edge) : undefined)}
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
                      data-ui="rollout-list-retry"
                      aria-disabled={loadingRollouts() || undefined}
                      aria-busy={loadingRollouts() || undefined}
                      onClick={() => {
                        if (!loadingRollouts()) setRolloutRefreshToken((v) => v + 1)
                      }}
                    >
                      <Icon name="refresh" />{t(loadingRollouts() ? "common.retrying" : "common.retry")}
                    </Button>
                  )}
                >
                  {t("memory.rollouts_load_failed")}
                </Feedback>
              )}
            </Show>

            <div class="knowledge-list" data-ui="rollout-summary-list" ref={rolloutListElement}>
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
                    const detailFailure = () => {
                      const state = detailState()
                      return state?.status === "error" || state?.status === "retrying" ? state : undefined
                    }
                    const detail = () => {
                      const state = detailState()
                      return state?.status === "ready" ? state.detail : undefined
                    }
                    const detailId = () => `rollout-detail-${item.sessionID.replace(/[^A-Za-z0-9_-]/g, "-")}`
                    let rolloutContentRef: HTMLPreElement | undefined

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
                            aria-keyshortcuts={canBrowseRollouts() ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
                            onKeyDown={rolloutNavigation.handleResultKeyDown}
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
                                {tc("memory.project_tokens", item.tokenCount, { value: number(item.tokenCount) })}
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
                            <Show when={detailFailure()}>
                              {(errState) => (
                                <Feedback
                                  tone="error"
                                  details={formatErrorDetails(errState().cause)}
                                  actions={(
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="neutral"
                                      data-ui="rollout-detail-retry"
                                      aria-disabled={errState().status === "retrying" || undefined}
                                      aria-busy={errState().status === "retrying" || undefined}
                                      onClick={(event) => {
                                        if (errState().status === "retrying") return
                                        void loadRolloutDetail(item.sessionID, {
                                          trigger: event.currentTarget,
                                          focusContent: () => {
                                            if (rolloutContentRef?.isConnected) rolloutContentRef.focus()
                                          },
                                        })
                                      }}
                                    >
                                      <Icon name="refresh" />
                                      {t(errState().status === "retrying" ? "common.retrying" : "common.retry")}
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
                                    ref={(element) => {
                                      rolloutContentRef = element
                                    }}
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
    </>
  )
}
