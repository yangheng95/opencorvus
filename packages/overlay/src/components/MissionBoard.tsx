import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js"
import { captureMissionDeletion, confirmMissionDeletion, type MissionDeletion } from "../services/mission-deletion"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import type { ExpertSquadMarketIndexItem, ExpertSquadMarketInstallOutcome } from "../services/expert-squad"
import {
  MISSION_BOARD_LANES,
  type MissionBoardLane,
  type MissionDraftEditInput,
  type MissionRecord,
} from "../services/mission"
import { missionBoardStore, reloadMissionBoard } from "../services/mission-board"
import { formatErrorDetails } from "../services/diagnostics"
import { projectDirectoryHints, projectDirectoryLabel, projectNameWithDirectoryHint } from "../utils/project-directory"
import { localeTag, t } from "../utils/i18n"
import { MissionCreateDialog, type MissionCreateRequest, type MissionManualCreateRequest } from "./MissionCreateDialog"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { ComboboxControl } from "./ui/ComboboxControl"
import { matchesSearchTerms } from "../services/text-search"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { Feedback } from "./ui/Feedback"
import { appStore } from "../store/app"
import { MissionDraftEditDialog, type MissionDraftEditTarget } from "./MissionDraftEditDialog"
import { SegmentedControl } from "./ui/SegmentedControl"
import {
  captureApiAuthority,
  assertApiAuthorityCurrent,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../services/api"
import {
  type MissionTask, type MissionOpenTarget, type SavedDraftReceipt, type ProjectOption, missionDirectoryLabel,
  missionSearchParts, MissionBoardCard,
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
  const [projectDirectory, setProjectDirectory] = createSignal("")
  const [createOpen, setCreateOpen] = createSignal(false)
  const [savedDraftReceipt, setSavedDraftReceipt] = createSignal<
    (SavedDraftReceipt & { recordsAtSave: readonly MissionRecord[]; seenInBoard: boolean }) | null
  >(null)
  const [pendingAction, setPendingAction] = createSignal<{ kind: "dispatch" | "delete"; missionID: string } | null>(
    null,
  )
  const [actionError, setActionError] = createSignal("")
  const [retryingRead, setRetryingRead] = createSignal(false)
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
  onCleanup(() => {
    mounted = false
    actionGeneration++
    createReturnFocus = undefined
  })
  const projectContextID = createUniqueId()
  const searchHintID = createUniqueId()
  const currentSavedDraftReceipt = createMemo(() => {
    const receipt = savedDraftReceipt()
    if (!receipt || !isApiAuthorityCurrent(receipt.authority)) return null
    if (missionBoardStore.accepted) {
      const current = missionBoardStore.records.find((mission) => mission.sessionID === receipt.sessionID)
      if (current) {
        if (!current.pendingPrompt) return null
      } else if (receipt.seenInBoard || missionBoardStore.records !== receipt.recordsAtSave) {
        return null
      }
    }
    return receipt
  })
  createEffect(() => {
    const receipt = savedDraftReceipt()
    if (!receipt || !missionBoardStore.accepted) return
    const current = missionBoardStore.records.find((mission) => mission.sessionID === receipt.sessionID)
    if (current) {
      if (!current.pendingPrompt) setSavedDraftReceipt(null)
      else if (!receipt.seenInBoard) setSavedDraftReceipt({ ...receipt, seenInBoard: true })
      return
    }
    if (receipt.seenInBoard || missionBoardStore.records !== receipt.recordsAtSave) {
      setSavedDraftReceipt(null)
    }
  })
  const projectContexts = createMemo(() => {
    const directories = new Set([
      ...missionBoardStore.records.map((mission) => mission.directory),
      ...props.projectDirectories,
    ])
    const projects = Array.from(directories, (directory) => ({
      directory,
      name: missionDirectoryLabel(directory),
    }))
    const hints = projectDirectoryHints(projects)
    return new Map<string, ProjectOption>(
      projects.map(({ directory, name }) => {
        const distinct = hints.get(directory)
        return [directory, {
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
    const project = projectContexts().get(target.directory)
    return projectNameWithDirectoryHint(
      missionDirectoryLabel(target.directory),
      project?.distinctPath ? project.parent : undefined,
    )
  })
  const projectOptions = createMemo<ProjectOption[]>(() => [
    { value: "", label: t("mission_board.all_projects") },
    ...[...projectContexts().values()].sort((left, right) => left.label.localeCompare(right.label)),
  ])
  const selectedProject = createMemo(
    () => projectOptions().find((option) => option.value === projectDirectory()) ?? projectOptions()[0] ?? null,
  )
  createEffect(() => {
    const directory = projectDirectory()
    if (directory && !projectOptions().some((option) => option.value === directory)) setProjectDirectory("")
  })
  const visibleMissions = createMemo(() => {
    const query = search().trim()
    const directory = projectDirectory()
    const projects = projectContexts()
    return missionBoardStore.records.filter((mission) => {
      if (directory && mission.directory !== directory) return false
      return matchesSearchTerms(query, [
        ...missionSearchParts(mission, projects.get(mission.directory)?.label),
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
  // Moving an existing card during list reconciliation can blur its focused control.
  createComputed(
    on(visibleMissions, () => {
      const viewport = lanesElement
      if (!viewport) return
      const owner = viewport.ownerDocument
      const control = owner.activeElement
      if (
        !(control instanceof HTMLElement) ||
        !viewport.contains(control) ||
        !control.closest('[data-ui="mission-board-card"]')
      ) return
      const authority = captureApiAuthority()
      queueMicrotask(() => {
        if (
          !mounted ||
          owner.activeElement !== owner.body ||
          lanesElement !== viewport ||
          !control.isConnected ||
          !viewport.contains(control) ||
          !isApiAuthorityCurrent(authority) ||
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
    setProjectDirectory("")
    queueMicrotask(() => {
      if (mounted && searchInput?.isConnected) searchInput.focus()
    })
  }
  const laneMissions = (lane: MissionBoardLane) => visibleMissions().filter((mission) => mission.boardLane === lane)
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
    const recordsAtSave = missionBoardStore.records
    const seenInBoard =
      missionBoardStore.accepted && recordsAtSave.some((mission) => mission.sessionID === sessionID)
    const receipt = { sessionID, directory, productPillar, title, authority, recordsAtSave, seenInBoard }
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
    setRetryingRead(true)
    try {
      if (
        (await reloadMissionBoard()) &&
        mounted &&
        isApiAuthorityCurrent(authority) &&
        appStore.connected &&
        trigger === trigger.ownerDocument.activeElement &&
        titleHeading?.isConnected
      ) {
        titleHeading.focus({ preventScroll: true })
      }
    } finally {
      if (mounted && isApiAuthorityCurrent(authority)) setRetryingRead(false)
    }
  }

  function changeLayout(next: "list" | "board"): void {
    setLayout(next)
    queueMicrotask(() => {
      if (mounted && lanesElement?.isConnected) lanesElement.scrollTo({ top: 0, left: 0 })
    })
  }

  function jumpToLane(lane: MissionBoardLane): void {
    const heading = laneHeadings[lane]
    const viewport = lanesElement
    if (!viewport || !heading || !viewport.contains(heading)) return
    viewport.scrollTo({
      top: Math.max(0, heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop),
      left: 0,
    })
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
      if (owns()) setPendingAction(null)
    }
  }

  let deletion: AbortController | undefined
  onCleanup(() => deletion?.abort())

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
      const generation = ++actionGeneration
      setPendingAction({ kind: "delete", missionID: target.missionID })
      try {
        const deleted = await props.onDeleteConfirmedMission(target)
        if (current() && deleted && savedDraftReceipt()?.sessionID === target.sessionID) setSavedDraftReceipt(null)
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
            if (option) setProjectDirectory(option.value)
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

      <Show
        when={hasAcceptedBoard()}
        fallback={
          <Show when={!showReadIssue()}>
            <div class="mission-board__state" role="status" aria-live="polite">
              <Icon name="loading" size="large" />
              <span>{t("mission_board.loading")}</span>
            </div>
          </Show>
        }
      >
        <Show
          when={visibleMissions().length > 0}
          fallback={
            <div class="mission-board__state">
              <div class="mission-board__empty-card">
                <div class="mission-board__empty-mark" aria-hidden="true">
                  <Icon name="tasks" size="large" />
                </div>
                <Show
                  when={missionBoardStore.records.length > 0 && filtersActive()}
                  fallback={
                    <>
                      <strong>{t("mission_board.empty_true")}</strong>
                      <span>{t("mission_board.empty_true_description")}</span>
                      <Button
                        type="button"
                        variant="solid"
                        size="md"
                        tone="accent"
                        disabled={Boolean(pendingAction())}
                        onClick={(event) => openCreateDialog(event.currentTarget)}
                      >
                        <Icon name="plus" size="compact" />
                        {t("mission_board.create.action")}
                      </Button>
                    </>
                  }
                >
                  <strong>{t("mission_board.empty_filtered")}</strong>
                  <span>
                    {t("mission_board.empty_filtered_description", {
                      search: search().trim() || t("mission_board.filter_none"),
                      project: selectedProject()?.label ?? t("mission_board.all_projects"),
                    })}
                  </span>
                  <Button type="button" variant="outline" size="sm" tone="neutral" onClick={resetFilters}>
                    {t("mission_board.reset_filters")}
                  </Button>
                </Show>
              </div>
            </div>
          }
        >
          <Show when={layout() === "list"}>
            <nav class="mission-board__status-navigation" aria-label={t("mission_board.status_navigation")}>
              <For each={MISSION_BOARD_LANES}>
                {(lane) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    aria-label={t("mission_board.jump_to_status", {
                      status: t(`mission_board.lane.${lane}`),
                      count: laneMissions(lane).length.toLocaleString(localeTag()),
                    })}
                    disabled={laneMissions(lane).length === 0}
                    onClick={() => jumpToLane(lane)}
                  >
                    {t(`mission_board.lane.${lane}`)}
                    <Badge size="sm" tone="muted">{laneMissions(lane).length.toLocaleString(localeTag())}</Badge>
                  </Button>
                )}
              </For>
            </nav>
          </Show>
          <div
            ref={lanesElement}
            class="mission-board__lanes"
            data-ui="mission-board-lanes"
            onKeyDown={searchNavigation.handleResultKeyDown}
          >
            <For each={MISSION_BOARD_LANES}>
              {(lane) => (
                <section
                  class="mission-board-lane"
                  data-lane={lane}
                  data-empty={laneMissions(lane).length === 0 ? "true" : undefined}
                  aria-labelledby={`missionBoardLane-${lane}`}
                >
                  <header class="mission-board-lane__header">
                    <span class="mission-board-lane__indicator" aria-hidden="true" />
                    <h2 ref={(element) => { laneHeadings[lane] = element }} id={`missionBoardLane-${lane}`} tabIndex={-1}>
                      {t(`mission_board.lane.${lane}`)}
                    </h2>
                    <Badge size="sm" tone="muted">
                      {laneMissions(lane).length.toLocaleString(localeTag())}
                    </Badge>
                  </header>
                  <div class="mission-board-lane__cards">
                    <For
                      each={laneMissions(lane)}
                      fallback={<div class="mission-board-lane__empty" aria-label={t("mission_board.lane_empty")} />}
                    >
                      {(mission) => (
                        <MissionBoardCard
                          mission={mission}
                          project={projectContexts().get(mission.directory)}
                          searchQuery={search()}
                          searchResult={canBrowseSearchResults()}
                          dispatching={
                            pendingAction()?.kind === "dispatch" && pendingAction()?.missionID === mission.missionID
                          }
                          deleting={
                            pendingAction()?.kind === "delete" && pendingAction()?.missionID === mission.missionID
                          }
                          actionBusy={Boolean(pendingAction())}
                          onOpen={() => void props.onOpenMission(mission)}
                          onOpenTask={(task) => void props.onOpenTask(task)}
                          onDispatch={() => void dispatchMission(mission)}
                          onEdit={() =>
                            setEditingDraft({
                              missionID: mission.missionID,
                              sessionID: mission.sessionID,
                              directory: mission.directory,
                              productPillar: mission.productPillar,
                              title: mission.title,
                              expectedRequest: mission.pendingPrompt!.text,
                            })
                          }
                          onDelete={(opener) => void deleteMission(mission, opener)}
                        />
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
          </div>
        </Show>
      </Show>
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
            createReturnFocus = () => currentSavedDraftReceipt() === receipt ? openSavedDraftButton ?? null : null
          }
        }}
        onCreateWithAI={props.onCreateWithAI}
      />
    </section>
  )
}
