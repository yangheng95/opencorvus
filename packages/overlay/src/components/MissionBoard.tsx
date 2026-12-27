import { createComputed, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, Show } from "solid-js"
import { captureMissionDeletion, confirmMissionDeletion, type MissionDeletion } from "../services/mission-deletion"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import type { ExpertSquadMarketIndexItem, ExpertSquadMarketInstallOutcome } from "../services/expert-squad"
import { MISSION_BOARD_LANES, type MissionBoardLane, type MissionDraftEditInput, type MissionRecord } from "../services/mission"
import { missionBoardStore, reloadMissionBoard, resolvePendingMissionDraftReceipt } from "../services/mission-board"
import { formatErrorDetails } from "../services/diagnostics"
import { distinctProjectDirectories } from "../services/work-ledger"
import { projectDirectoryKey, projectDirectoryHints, projectDirectoryLabel, projectNameWithDirectoryHint } from "../utils/project-directory"
import { t } from "../utils/i18n"
import { MissionCreateDialog, type MissionCreateRequest, type MissionManualCreateRequest } from "./MissionCreateDialog"
import { MissionBoardLanes } from "./MissionBoard.lanes"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { ComboboxControl } from "./ui/ComboboxControl"
import { matchesSearchTerms } from "../services/text-search"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { Feedback } from "./ui/Feedback"
import { appStore } from "../store/app"
import { MissionDraftEditDialog, type MissionDraftEditTarget } from "./MissionDraftEditDialog"
import { SegmentedControl } from "./ui/SegmentedControl"
import { captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import {
  type MissionTask, type MissionOpenTarget, type SavedDraftReceipt, type ProjectOption, missionDirectoryLabel,
  missionSearchParts,
} from "./mission-card"

export interface MissionBoardProps {
  projectDirectories: readonly string[]
  defaultProjectDirectory: string
  onInstallMoreExpertSquads?: (projectDirectory: string) => void
  onMarketExpertSquadQuery?: (
    projectDirectory: string,
    query: string,
    productPillar: ProductPillar,
  ) => Promise<readonly ExpertSquadMarketIndexItem[]>
  onInstallMarketExpertSquad?: (projectDirectory: string, item: ExpertSquadMarketIndexItem) => Promise<ExpertSquadMarketInstallOutcome>
  onOpenMarketExpertSquad?: (item: ExpertSquadMarketIndexItem) => Promise<void>
  canOpenMarketWebPage?: boolean
  onOpenMission: (mission: MissionOpenTarget) => void | Promise<void>
  onOpenTask: (task: MissionTask) => void | Promise<void>
  onCreateManual: (input: MissionManualCreateRequest) => Promise<MissionRecord>
  onCreateWithAI: (input: MissionCreateRequest) => Promise<void>
  onDispatchMission: (mission: MissionRecord) => Promise<void>
  onEditMissionDraft: (input: MissionDraftEditInput) => Promise<string>
  onConfirmDeleteMission: (target: MissionDeletion, opener: HTMLButtonElement | undefined, signal: AbortSignal) => Promise<boolean>
  onDeleteConfirmedMission: (target: MissionDeletion) => Promise<boolean>
}

export function MissionBoard(props: MissionBoardProps) {
  const [search, setSearch] = createSignal("")
  const [layout, setLayout] = createSignal<"list" | "board">("list")
  const [selectedProjectKey, setSelectedProjectKey] = createSignal("")
  const [createOpen, setCreateOpen] = createSignal(false)
  let receiptSequence = 0
  const [savedDraftReceipt, setSavedDraftReceipt] = createSignal<
    (SavedDraftReceipt & { savedAtRevision: number; occurrenceID: number }) | null
  >(null)
  const [pendingAction, setPendingAction] = createSignal<{ kind: "dispatch" | "delete"; missionID: string } | null>(
    null,
  )
  const [pendingDeleteFocus, setPendingDeleteFocus] = createSignal<{
    missionID: string
    index: number
    authority: ApiAuthority
    opener?: HTMLButtonElement
  } | null>(null)
  const [actionError, setActionError] = createSignal("")
  const [retryOwner, setRetryOwner] = createSignal<ApiAuthority>()
  const retryingRead = () => Boolean(retryOwner())
  const [editingDraft, setEditingDraft] = createSignal<MissionDraftEditTarget | null>(null)
  let titleHeading: HTMLHeadingElement | undefined
  let createButton: HTMLButtonElement | undefined
  let openSavedDraftButton: HTMLButtonElement | undefined
  let createReturnFocus: (() => HTMLButtonElement | null) | undefined
  let searchInput: HTMLInputElement | undefined
  let lanesElement: HTMLDivElement | undefined
  const laneHeadings: Partial<Record<MissionBoardLane, HTMLHeadingElement>> = {}
  let actionGeneration = 0
  let mounted = true
  let searchRevealFrame: number | undefined
  onCleanup(() => {
    mounted = false
    actionGeneration++
    createReturnFocus = undefined
    if (searchRevealFrame !== undefined) cancelAnimationFrame(searchRevealFrame)
  })
  const projectContextID = createUniqueId()
  const searchHintID = createUniqueId()
  const currentSavedDraftReceipt = createMemo(() => {
    const receipt = savedDraftReceipt()
    if (!receipt || !isApiAuthorityCurrent(receipt.authority)) return null
    return resolvePendingMissionDraftReceipt(receipt)
  })
  createEffect(() => {
    if (savedDraftReceipt() && !currentSavedDraftReceipt()) setSavedDraftReceipt(null)
  })
  const projectContexts = createMemo(() => {
    const directories = distinctProjectDirectories([
      ...props.projectDirectories,
      ...missionBoardStore.records.map((mission) => mission.directory),
    ])
    const projects = Array.from(directories, (directory) => ({
      directory,
      name: missionDirectoryLabel(directory),
    }))
    const hints = projectDirectoryHints(projects)
    return new Map<string, ProjectOption>(
      projects.map(({ directory, name }) => {
        const distinct = hints.get(directory)
        return [projectDirectoryKey(directory), {
          value: directory,
          label: name,
          parent: distinct ?? projectDirectoryLabel(directory, "", t("work_ledger.implicit_project")).parent,
          distinctPath: distinct !== undefined,
        }]
      }),
    )
  })
  const editingDraftProjectLabel = createMemo(() => {
    const target = editingDraft()
    if (!target) return ""
    const project = projectContexts().get(projectDirectoryKey(target.directory))
    return projectNameWithDirectoryHint(
      project?.label ?? missionDirectoryLabel(target.directory),
      project?.distinctPath ? project.parent : undefined,
    )
  })
  const projectOptions = createMemo<ProjectOption[]>(() => [
    { value: "", label: t("mission_board.all_projects") },
    ...[...projectContexts().values()].sort((left, right) => left.label.localeCompare(right.label)),
  ])
  const selectedProject = createMemo(() => projectContexts().get(selectedProjectKey()) ?? projectOptions()[0])
  const projectDirectory = () => selectedProject().value
  createEffect(() => {
    const key = selectedProjectKey()
    if (key && !projectContexts().has(key)) setSelectedProjectKey("")
  })
  const visibleMissions = createMemo(() => {
    const query = search().trim()
    const selectedKey = selectedProjectKey()
    const projects = projectContexts()
    return missionBoardStore.records.filter((mission) => {
      const key = projectDirectoryKey(mission.directory)
      if (selectedKey && key !== selectedKey) return false
      return matchesSearchTerms(query, [
        ...missionSearchParts(mission, projects.get(key)?.label),
        ...mission.tasks.flatMap((task) => [task.title, task.description]),
      ])
    })
  })
  const hasAcceptedBoard = () => appStore.connected && missionBoardStore.accepted
  const canBrowseSearchResults = () =>
    hasAcceptedBoard() && Boolean(search().trim()) && visibleMissions().length > 0 && !pendingAction()
  const searchNavigation = createSearchResultNavigation(() => {
    if (!canBrowseSearchResults() || !lanesElement) return []
    return Array.from(lanesElement.querySelectorAll<HTMLButtonElement>('button[data-ui="mission-board-card-open"]:enabled'))
  }, {
    returnToSearch: () => searchInput,
    pageViewport: (action) => layout() === "list" ? lanesElement : action.closest<HTMLElement>(".mission-board-lane__cards"),
    pageRow: (action) => action.closest<HTMLElement>('[data-ui="mission-board-card"]'),
  })
  const laneMissions = (lane: MissionBoardLane) => visibleMissions().filter((mission) => mission.boardLane === lane)
  const laneLayoutSignature = createMemo(() =>
    `${layout()}:${MISSION_BOARD_LANES.map((lane) => `${lane}=${laneMissions(lane).length}`).join(",")}`,
  )
  // Moving an existing card or hiding an emptied lane during list reconciliation can blur its focused control.
  createComputed(
    on([visibleMissions, laneLayoutSignature], () => {
      const viewport = lanesElement
      if (!viewport) return
      const owner = viewport.ownerDocument
      const control = owner.activeElement
      if (!(control instanceof HTMLElement) || !viewport.contains(control)) return
      const isCardControl = Boolean(control.closest('[data-ui="mission-board-card"]'))
      const focusedLane = !isCardControl
        ? (control.matches(".mission-board-lane__header h2")
            ? (control.closest<HTMLElement>(".mission-board-lane")?.dataset.lane as MissionBoardLane | undefined)
            : undefined)
        : undefined
      if (!isCardControl && !focusedLane) return
      const authority = captureApiAuthority()
      queueMicrotask(() => {
        if (!mounted || lanesElement !== viewport || !isApiAuthorityCurrent(authority)) return
        if (focusedLane) {
          const active = owner.activeElement
          if (active && active !== owner.body && active !== control) return
          const laneHidden =
            (layout() === "list" && laneMissions(focusedLane).length === 0) ||
            !control.isConnected ||
            control.getClientRects().length === 0 ||
            Boolean(control.closest('[hidden], [inert], [aria-hidden="true"]'))
          if (!laneHidden) return
          const idx = MISSION_BOARD_LANES.indexOf(focusedLane)
          const order = [
            ...MISSION_BOARD_LANES.slice(idx + 1),
            ...MISSION_BOARD_LANES.slice(0, idx).reverse(),
          ]
          for (const candidateLane of order) {
            const heading = laneHeadings[candidateLane]
            if (
              heading?.isConnected &&
              (layout() !== "list" || laneMissions(candidateLane).length > 0) &&
              heading.getClientRects().length > 0 &&
              !heading.closest('[hidden], [inert], [aria-hidden="true"]')
            ) {
              heading.focus({ preventScroll: true })
              return
            }
          }
          const statusBtn = viewport.parentElement?.querySelector<HTMLButtonElement>(
            ".mission-board__status-navigation button:enabled",
          )
          if (statusBtn?.isConnected && statusBtn.getClientRects().length > 0) {
            statusBtn.focus({ preventScroll: true })
            return
          }
          if (titleHeading?.isConnected && titleHeading.getClientRects().length > 0) {
            titleHeading.focus({ preventScroll: true })
          }
          return
        }
        if (
          owner.activeElement !== owner.body ||
          !control.isConnected ||
          !viewport.contains(control) ||
          control.matches(':disabled, [aria-disabled="true"]') ||
          control.closest('[hidden], [inert], [aria-hidden="true"]') ||
          !control.getClientRects().length
        ) return
        control.focus()
      })
    }, { defer: true }),
  )
  const filtersActive = createMemo(() => Boolean(search().trim() || projectDirectory()))
  const resetFilters = (): void => {
    setSearch("")
    setSelectedProjectKey("")
    queueMicrotask(() => {
      if (mounted && searchInput?.isConnected) searchInput.focus()
    })
  }
  const readBusy = () => missionBoardStore.loading || retryingRead()
  const showReadIssue = () => retryingRead() || Boolean(missionBoardStore.error) || (!appStore.connected && !readBusy())

  function openCreateDialog(trigger: HTMLButtonElement): void {
    createReturnFocus = () => trigger
    setCreateOpen(true)
  }

  function recordDraftSave(
    { sessionID, directory, productPillar, title }: Omit<SavedDraftReceipt, "authority">,
    authority: ApiAuthority,
  ) {
    const receipt = {
      sessionID, directory, productPillar, title, authority,
      savedAtRevision: missionBoardStore.acceptedListRevision, occurrenceID: ++receiptSequence,
    }
    setSavedDraftReceipt(receipt)
    return receipt
  }

  async function saveDraftEdit(input: MissionDraftEditInput): Promise<void> {
    const target = editingDraft()
    const authority = captureApiAuthority()
    const title = await props.onEditMissionDraft(input)
    if (mounted && target && editingDraft() === target && isApiAuthorityCurrent(authority)) {
      recordDraftSave({ ...target, title }, authority)
    }
  }

  function refreshRead(): void {
    if (!readBusy()) void reloadMissionBoard()
  }

  async function retryRead(trigger: HTMLButtonElement): Promise<void> {
    if (readBusy()) return
    const authority = captureApiAuthority()
    setRetryOwner(authority)
    try {
      if (
        (await reloadMissionBoard(authority)) &&
        mounted &&
        isApiAuthorityCurrent(authority) &&
        appStore.connected &&
        trigger === trigger.ownerDocument.activeElement &&
        titleHeading?.isConnected
      ) {
        titleHeading.focus({ preventScroll: true })
      }
    } finally {
      if (mounted && retryOwner() === authority) setRetryOwner(undefined)
    }
  }

  function changeLayout(next: "list" | "board"): void {
    setLayout(next)
    queueMicrotask(() => {
      if (mounted && lanesElement?.isConnected) lanesElement.scrollTo({ top: 0, left: 0 })
    })
  }

  createEffect(
    on([layout, search, selectedProjectKey, visibleMissions], ([currentLayout, query, project, missions]) => {
      if (searchRevealFrame !== undefined) cancelAnimationFrame(searchRevealFrame)
      searchRevealFrame = undefined
      if (currentLayout !== "board" || !query.trim() || missions.length === 0) return
      const firstLane = () => MISSION_BOARD_LANES.find(lane => laneMissions(lane).length > 0)
      const firstMatchLane = firstLane()
      if (!firstMatchLane) return
      searchRevealFrame = requestAnimationFrame(() => {
        searchRevealFrame = undefined
        if (!mounted || !lanesElement?.isConnected || layout() !== currentLayout || search() !== query ||
            selectedProjectKey() !== project || firstLane() !== firstMatchLane) return
        const active = lanesElement.ownerDocument.activeElement
        if (active instanceof HTMLElement && lanesElement.contains(active) && active.closest('[data-ui="mission-board-card"]')) {
          return
        }
        const heading = laneHeadings[firstMatchLane]
        const laneElement = heading?.closest<HTMLElement>(".mission-board-lane")
        if (!laneElement || !lanesElement.contains(laneElement)) return
        if (lanesElement.scrollWidth <= lanesElement.clientWidth) return
        const viewportRect = lanesElement.getBoundingClientRect()
        const laneRect = laneElement.getBoundingClientRect()
        if (laneRect.left < viewportRect.left || laneRect.right > viewportRect.right) {
          lanesElement.scrollLeft = Math.max(0, laneRect.left - viewportRect.left + lanesElement.scrollLeft)
        }
      })
    }, { defer: true }),
  )

  function jumpToLane(lane: MissionBoardLane): void {
    const heading = laneHeadings[lane]
    const viewport = lanesElement
    if (!viewport || !heading || !viewport.contains(heading)) return
    if (layout() === "board") {
      const laneElement = heading.closest<HTMLElement>(".mission-board-lane") ?? heading
      const viewportRect = viewport.getBoundingClientRect()
      const laneRect = laneElement.getBoundingClientRect()
      viewport.scrollTo({
        top: 0,
        left: Math.max(0, laneRect.left - viewportRect.left + viewport.scrollLeft),
      })
    } else {
      viewport.scrollTo({
        top: Math.max(0, heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop),
        left: 0,
      })
    }
    heading.focus({ preventScroll: true })
  }

  async function dispatchMission(mission: MissionRecord): Promise<void> {
    if (pendingAction()) return
    const authority = captureApiAuthority()
    const generation = ++actionGeneration
    const owns = () => mounted && generation === actionGeneration && isApiAuthorityCurrent(authority)
    setActionError("")
    setPendingAction({ kind: "dispatch", missionID: mission.missionID })
    try {
      await props.onDispatchMission(mission)
      if (owns() && savedDraftReceipt()?.sessionID === mission.sessionID) setSavedDraftReceipt(null)
    } catch (nextError) {
      if (nextError instanceof DOMException && nextError.name === "AbortError") return
      if (owns()) {
        setActionError(formatErrorDetails(nextError))
      }
    } finally {
      if (mounted && generation === actionGeneration) setPendingAction(null)
    }
  }

  let deletion: AbortController | undefined
  onCleanup(() => deletion?.abort())
  createComputed(on(() => captureApiAuthority().revision, () => {
    // Retire the lock immediately, even if the old request never settles.
    actionGeneration++
    deletion?.abort()
    deletion = undefined
    setRetryOwner(undefined)
    setPendingAction(null)
    setPendingDeleteFocus(null)
    setActionError("")
  }, { defer: true }))

  createEffect(() => {
    const pending = pendingDeleteFocus()
    const missions = visibleMissions()
    if (!pending) return
    if (!isApiAuthorityCurrent(pending.authority)) {
      setPendingDeleteFocus(null)
      return
    }
    if (pendingAction() !== null) return
    if (missions.some((item) => item.missionID === pending.missionID)) return
    setPendingDeleteFocus(null)
    queueMicrotask(() => {
      if (!mounted || !isApiAuthorityCurrent(pending.authority)) return
      const active = document.activeElement
      if (
        active &&
        active !== document.body &&
        active !== pending.opener &&
        active.isConnected
      ) {
        return
      }
      const cards = Array.from(
        lanesElement?.querySelectorAll<HTMLButtonElement>('button[data-ui="mission-board-card-open"]:not(:disabled)') ??
          [],
      )
      const nextCard =
        cards.length > 0
          ? cards[Math.min(Math.max(pending.index, 0), cards.length - 1)]
          : undefined
      if (nextCard?.isConnected) {
        nextCard.focus({ preventScroll: true })
      } else if (createButton?.isConnected && !createButton.disabled) {
        createButton.focus({ preventScroll: true })
      } else if (titleHeading?.isConnected) {
        titleHeading.focus({ preventScroll: true })
      }
    })
  })

  async function deleteMission(mission: MissionRecord, opener: HTMLButtonElement | undefined): Promise<void> {
    if (pendingAction() || deletion) return
    const target = captureMissionDeletion(mission)
    const lifetime = deletion = new AbortController()
    const current = () => mounted && !lifetime.signal.aborted && isApiAuthorityCurrent(target.authority)
    setActionError("")
    try {
      const approved = await confirmMissionDeletion(target, lifetime, (signal) =>
        props.onConfirmDeleteMission(target, opener, signal))
      if (!approved || !current() || pendingAction()) return
      const deletedIndex = visibleMissions().findIndex((item) => item.missionID === target.missionID)
      const generation = ++actionGeneration
      setPendingAction({ kind: "delete", missionID: target.missionID })
      try {
        const deleted = await props.onDeleteConfirmedMission(target)
        if (current() && deleted) {
          if (savedDraftReceipt()?.sessionID === target.sessionID) setSavedDraftReceipt(null)
          setPendingDeleteFocus({
            missionID: target.missionID,
            index: deletedIndex,
            authority: target.authority,
            opener,
          })
        }
      } finally {
        if (mounted && generation === actionGeneration) setPendingAction(null)
      }
    } catch (error) {
      if (current()) setActionError(formatErrorDetails(error))
    } finally {
      if (deletion === lifetime) deletion = undefined
    }
  }

  return (
    <section class="mission-board" data-ui="mission-board" data-layout={layout()} aria-labelledby="missionBoardTitle">
      <header class="mission-board__header">
        <div class="mission-board__heading">
          <div>
            <h1 ref={titleHeading} id="missionBoardTitle" tabIndex={-1}>
              {t("mission_board.title")}
            </h1>
            <p>{t("mission_board.subtitle")}</p>
          </div>
        </div>
        <Button
          type="button"
          variant="solid"
          size="md"
          tone="accent"
          data-ui="mission-board-create"
          ref={createButton}
          disabled={Boolean(pendingAction())}
          onClick={(event) => openCreateDialog(event.currentTarget)}
        >
          <Icon name="plus" size="compact" />
          {t("mission_board.create.action")}
        </Button>
      </header>
      <div class="mission-board__controls">
        <SearchField
          clearable
          class="mission-board__search"
          inputRef={(element) => {
            searchInput = element
          }}
          value={search()}
          placeholder={t("mission_board.search_placeholder")}
          ariaDescribedBy={searchHintID}
          ariaKeyShortcuts={canBrowseSearchResults() ? "ArrowUp ArrowDown" : undefined}
          onValueChange={setSearch}
          resultFocusTarget={searchNavigation.resultFocusTarget}
        />
        <ComboboxControl<ProjectOption>
          presentation="popup"
          class="mission-board__project-filter"
          options={projectOptions()}
          value={selectedProject()}
          onChange={(option) => {
            if (option) setSelectedProjectKey(option.value ? projectDirectoryKey(option.value) : "")
          }}
          optionValue="value"
          optionTextValue={(option) => `${option.label} ${option.parent ?? ""}`}
          optionLabel={(option) => projectNameWithDirectoryHint(option.label, option.distinctPath ? option.parent : undefined)}
          placeholder={t("project_picker.search_placeholder")}
          defaultFilter={(option, query) =>
            matchesSearchTerms(query, [option.label, option.parent, option.value, option.value.replaceAll("\\", "/")])
          }
          allowsEmptyCollection
          closeOnSelection
          emptyContent={t("project_picker.no_matches")}
          renderOptionLabel={(option) => (
            <>
              {option.label}
              <Show when={option.parent}>{(parent) => <span class="mission-project-parent">{parent()}</span>}</Show>
            </>
          )}
          renderOptionTooltip={(option) => option.value || undefined}
          inputTitle={projectDirectory() || t("project_picker.search_placeholder")}
          ariaLabel={t("mission_board.project_filter")}
          ariaDescribedBy={projectDirectory() ? projectContextID : undefined}
          disallowEmptySelection
        />
        <div class="mission-board__view-actions">
          <SegmentedControl<"list" | "board">
            class="mission-board__layout"
            size="sm"
            ariaLabel={t("mission_board.layout_label")}
            value={layout()}
            options={[
              { value: "list", label: t("mission_board.layout.list") },
              { value: "board", label: t("mission_board.layout.board") },
            ]}
            onChange={changeLayout}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            tone="neutral"
            title={t("mission_board.refresh")}
            aria-label={t("mission_board.refresh")}
            aria-disabled={readBusy() || undefined}
            aria-busy={readBusy() || undefined}
            onClick={refreshRead}
          >
            <Icon name={missionBoardStore.loading ? "loading" : "refresh"} size="medium" />
          </Button>
        </div>
        <p class="mission-board__search-hint" id={searchHintID}>
          {t("mission_board.search_hint")}
          <Show when={canBrowseSearchResults()}>
            {" "}{t(layout() === "list" ? "mission_board.search_list_keys" : "mission_board.search_board_keys")}
          </Show>
        </p>
        <Show when={projectDirectory()}>
          {(directory) => (
            <div class="mission-board__project-context" id={projectContextID}>
              {directory()}
            </div>
          )}
        </Show>
      </div>

      <Show when={currentSavedDraftReceipt()}>
        {(receipt) => (
          <Feedback
            class="mission-board__saved"
            tone="success"
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  ref={openSavedDraftButton}
                  disabled={Boolean(pendingAction())}
                  aria-label={t("mission_board.open_mission", { title: receipt().title })}
                  onClick={() => {
                    const mission = currentSavedDraftReceipt()
                    if (mission) void props.onOpenMission(mission)
                  }}
                >
                  {t("mission_board.draft_saved.open")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  onClick={() => {
                    setSavedDraftReceipt(null)
                    createButton?.focus({ preventScroll: true })
                  }}
                >
                  {t("common.dismiss")}
                </Button>
              </>
            }
          >
            <span class="mission-board__saved-title" title={receipt().title}>
              {t("mission_board.draft_saved.title", { title: receipt().title })}
            </span>
          </Feedback>
        )}
      </Show>
      <Show when={actionError()}>
        <Feedback
          class="mission-board__error"
          tone="error"
          details={actionError()}
          actions={
            <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => setActionError("")}>
              {t("common.dismiss")}
            </Button>
          }
        >
          {t("mission_board.action_failed")}
        </Feedback>
      </Show>

      <Show when={showReadIssue()}>
        <Feedback
          class="mission-board__error"
          tone="error"
          details={formatErrorDetails(missionBoardStore.error?.cause)}
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-disabled={readBusy() || undefined}
              aria-busy={readBusy() || undefined}
              onClick={(event) => void retryRead(event.currentTarget)}
            >
              {t(readBusy() ? "common.retrying" : "common.retry")}
            </Button>
          }
        >
          {!appStore.connected
            ? t("connection.banner_backend_offline")
            : t(missionBoardStore.accepted ? "mission_board.refresh_failed" : "mission_board.load_failed")}
        </Feedback>
      </Show>

      <MissionBoardLanes
        accepted={hasAcceptedBoard()} readIssue={showReadIssue()} visible={visibleMissions().length > 0}
        filtered={missionBoardStore.records.length > 0 && filtersActive()}
        layout={layout()} search={search()} projectLabel={selectedProject()?.label}
        canBrowse={canBrowseSearchResults()} projects={projectContexts()} pendingAction={pendingAction}
        laneMissions={laneMissions} laneHeadings={laneHeadings} jumpToLane={jumpToLane}
        viewportRef={(element) => { lanesElement = element }}
        onKeyDown={searchNavigation.handleResultKeyDown}
        resetFilters={resetFilters} openCreateDialog={openCreateDialog}
        onOpenMission={props.onOpenMission} onOpenTask={props.onOpenTask}
        onDispatch={dispatchMission} onEdit={setEditingDraft} onDelete={deleteMission}
      />
      <MissionDraftEditDialog
        target={editingDraft()}
        projectLabel={editingDraftProjectLabel()}
        onClose={() => setEditingDraft(null)}
        onSave={saveDraftEdit}
      />
      <MissionCreateDialog
        open={createOpen()}
        returnFocusTarget={() => createReturnFocus?.() ?? null}
        projectDirectories={props.projectDirectories}
        defaultProjectDirectory={projectDirectory() || props.defaultProjectDirectory}
        onInstallMoreExpertSquads={props.onInstallMoreExpertSquads}
        onMarketExpertSquadQuery={props.onMarketExpertSquadQuery}
        onInstallMarketExpertSquad={props.onInstallMarketExpertSquad}
        onOpenMarketExpertSquad={props.onOpenMarketExpertSquad}
        canOpenMarketWebPage={props.canOpenMarketWebPage}
        onClose={() => setCreateOpen(false)}
        onCreateManual={async (input) => {
          const returnFocus = createReturnFocus
          const authority = captureApiAuthority()
          const created = await props.onCreateManual(input)
          assertApiAuthorityCurrent(authority)
          const receipt = recordDraftSave(created, authority)
          if (returnFocus && createReturnFocus === returnFocus && returnFocus() !== createButton) {
            createReturnFocus = () => {
              const current = currentSavedDraftReceipt()
              return current?.sessionID === receipt.sessionID && current.occurrenceID === receipt.occurrenceID
                ? openSavedDraftButton ?? null : null
            }
          }
        }}
        onCreateWithAI={props.onCreateWithAI}
      />
    </section>
  )
}
