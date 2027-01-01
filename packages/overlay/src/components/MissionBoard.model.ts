import { createComputed, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import { captureMissionDeletion, confirmMissionDeletion, type MissionDeletion } from "../services/mission-deletion"
import { MissionDispatchOpenError } from "../app/ledger-missions"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import type { ExpertSquadMarketIndexItem, ExpertSquadMarketInstallOutcome } from "../services/expert-squad"
import { MISSION_BOARD_LANES, type MissionBoardLane, type MissionDraftEditInput, type MissionRecord } from "../services/mission"
import { missionBoardStore, reloadMissionBoard, resolvePendingMissionDraftReceipt } from "../services/mission-board"
import { formatErrorDetails } from "../services/diagnostics"
import { distinctProjectDirectories } from "../services/work-ledger"
import { projectDirectoryKey, projectDirectoryHints, projectDirectoryLabel, projectNameWithDirectoryHint } from "../utils/project-directory"
import { buildDisambiguatedTitleParts, type DisambiguatedTitleParts } from "../utils/task-display-title"
import { t } from "../utils/i18n"
import { type MissionCreateRequest, type MissionManualCreateRequest } from "./MissionCreateDialog"
import { matchesSearchTerms } from "../services/text-search"
import { createSearchResultNavigation } from "./ui/SearchField"
import { appStore } from "../store/app"
import { messageStore } from "../store/messages"
import { connectionPresentation } from "../utils/connection-presentation"
import { type MissionDraftEditTarget } from "./MissionDraftEditDialog"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import {
  type MissionTask, type MissionOpenTarget, type SavedDraftReceipt, type ProjectOption, missionDirectoryLabel,
  missionSearchParts,
} from "./mission-card"

export interface MissionBoardProps {
  selectedSessionID: string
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

export function createMissionBoardModel(props: MissionBoardProps) {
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
    neighborIDs?: string[]
    authority: ApiAuthority
    opener?: HTMLButtonElement
  } | null>(null)
  const [actionError, setActionError] = createSignal<{ details: string; draftConflict?: boolean }>()
  const [dispatchOpenIssue, setDispatchOpenIssue] = createSignal<{
    mission: MissionRecord
    details: string
  } | null>(null)
  const [retryOwner, setRetryOwner] = createSignal<ApiAuthority>()
  const retryingRead = () => Boolean(retryOwner())
  const [editingDraft, setEditingDraft] = createSignal<MissionDraftEditTarget | null>(null)
  let editOpener: HTMLElement | null = null
  let editReceiptID: number | undefined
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
    editOpener = null
    if (searchRevealFrame !== undefined) cancelAnimationFrame(searchRevealFrame)
  })
  const projectContextID = createUniqueId()
  const searchHintID = createUniqueId()
  const currentSavedDraftReceipt = createMemo(() => {
    const receipt = savedDraftReceipt()
    if (!receipt || !isApiAuthorityCurrent(receipt.authority)) return null
    return resolvePendingMissionDraftReceipt(receipt)
  })
  const missionDisplayTitlePartsMap = createMemo(() =>
    buildDisambiguatedTitleParts(
      missionBoardStore.records.map((mission) => ({ id: mission.missionID, title: mission.title })),
    ),
  )
  const missionDisplayTitleParts = (mission: { missionID?: string; sessionID?: string; title: string }): DisambiguatedTitleParts => {
    if (mission.missionID) {
      return missionDisplayTitlePartsMap().get(mission.missionID) ?? { base: mission.title, full: mission.title }
    }
    if (mission.sessionID) {
      const record = missionBoardStore.records.find((item) => item.sessionID === mission.sessionID)
      if (record) return missionDisplayTitlePartsMap().get(record.missionID) ?? { base: mission.title, full: mission.title }
    }
    return { base: mission.title, full: mission.title }
  }
  const missionDisplayTitle = (mission: { missionID?: string; sessionID?: string; title: string }): string =>
    missionDisplayTitleParts(mission).full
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
  function draftProjectLabel(target: { directory: string } | null) {
    if (!target) return ""
    const project = projectContexts().get(projectDirectoryKey(target.directory))
    return projectNameWithDirectoryHint(
      project?.label ?? missionDirectoryLabel(target.directory),
      project?.distinctPath ? project.parent : undefined,
    )
  }
  const editingDraftProjectLabel = createMemo(() => draftProjectLabel(editingDraft()))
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
  function matchesFilters(mission: MissionRecord) {
    const key = projectDirectoryKey(mission.directory)
    if (selectedProjectKey() && key !== selectedProjectKey()) return false
    const taskTitleParts = buildDisambiguatedTitleParts(mission.tasks)
    return matchesSearchTerms(search().trim(), [
      ...missionSearchParts(mission, projectContexts().get(key)?.label),
      missionDisplayTitle(mission),
      ...mission.tasks.flatMap((task) => [
        task.id,
        task.title,
        taskTitleParts.get(task.id)?.full ?? task.title,
        task.description,
      ]),
    ])
  }
  const visibleMissions = createMemo(() => missionBoardStore.records.filter(matchesFilters))
  const hasAcceptedBoard = () => appStore.connected && missionBoardStore.accepted
  function outsideDraft(sessionID: string, directory: string) {
    if (!sessionID || !hasAcceptedBoard()) return
    const record = missionBoardStore.records.find((row) => row.sessionID === sessionID)
    if (record?.pendingPrompt && projectDirectoryKey(record.directory) === projectDirectoryKey(directory) &&
        !matchesFilters(record)) return record
  }
  const savedOutside = createMemo(() => {
    const receipt = currentSavedDraftReceipt()
    return receipt && outsideDraft(receipt.sessionID, receipt.directory)
  })
  const selectedOutside = createMemo(() => {
    if (currentSavedDraftReceipt()?.sessionID === props.selectedSessionID) return
    return outsideDraft(props.selectedSessionID, props.defaultProjectDirectory)
  })
  const canBrowseSearchResults = () =>
    hasAcceptedBoard() && Boolean(search().trim()) && visibleMissions().length > 0 && !pendingAction()
  const searchNavigation = createSearchResultNavigation(() => {
    if (!canBrowseSearchResults() || !lanesElement) return []
    return Array.from(lanesElement.querySelectorAll<HTMLButtonElement>('button[data-ui="mission-board-card-open"]:enabled'))
  }, {
    returnToSearch: () => searchInput,
    pageViewport: (action) =>
      layout() === "list"
        ? (action.closest<HTMLElement>(".mission-board") ?? lanesElement)
        : action.closest<HTMLElement>(".mission-board-lane__cards"),
    pageRow: (action) => action.closest<HTMLElement>('[data-ui="mission-board-card"]'),
  })
  const laneMissions = (lane: MissionBoardLane) => visibleMissions().filter((mission) => mission.boardLane === lane)
  // A lane change remounts the card even if two Missions swap lanes and counts stay the same.
  createComputed(
    on([layout, () => visibleMissions().map((mission) => mission.boardLane)], () => {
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
      const focusKey = control.dataset.missionFocus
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
        if (owner.activeElement !== owner.body) return
        const target = focusKey
          ? viewport.querySelector<HTMLElement>(`[data-mission-focus="${CSS.escape(focusKey)}"]`)
          : control
        if (
          !target?.isConnected ||
          !viewport.contains(target) ||
          target.matches(':disabled, [aria-disabled="true"]') ||
          target.closest('[hidden], [inert], [aria-hidden="true"]') ||
          !target.getClientRects().length
        ) return
        target.focus()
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
  const backendOffline = () =>
    connectionPresentation(appStore.connectionStatus, messageStore.sseStatus).status === "offline"
  const readBusy = () => missionBoardStore.loading || retryingRead()
  const showReadIssue = () => retryingRead() || Boolean(missionBoardStore.error) || (backendOffline() && !readBusy())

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

  function openDraftEditor(mission: MissionRecord) {
    if (!mission.pendingPrompt || pendingAction()) return
    const active = document.activeElement
    editOpener = active instanceof HTMLElement ? active : null
    editReceiptID = undefined
    setEditingDraft({
      missionID: mission.missionID,
      sessionID: mission.sessionID,
      directory: mission.directory,
      productPillar: mission.productPillar,
      title: missionDisplayTitle(mission),
      expectedRequest: mission.pendingPrompt.text,
    })
  }

  function editReturnFocus() {
    if (editOpener?.isConnected) return editOpener
    if (editReceiptID !== undefined && currentSavedDraftReceipt()?.occurrenceID === editReceiptID) {
      return openSavedDraftButton ?? null
    }
    return searchInput?.isConnected ? searchInput : null
  }

  async function saveDraftEdit(input: MissionDraftEditInput): Promise<void> {
    const target = editingDraft()
    const authority = captureApiAuthority()
    const title = await props.onEditMissionDraft(input)
    if (mounted && target && editingDraft() === target && isApiAuthorityCurrent(authority)) {
      editReceiptID = recordDraftSave({ ...target, title }, authority).occurrenceID
      // The list may still show the old request when the dialog closes.
      // Don't restore focus to an edit button the confirmed save will remove.
      const row = missionBoardStore.records.find(mission => mission.sessionID === target.sessionID)
      if (!row?.pendingPrompt || !matchesFilters({
        ...row, title, requestText: input.request, pendingPrompt: { ...row.pendingPrompt, text: input.request },
      })) editOpener = null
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

  let lastRevealFilterKey = ""
  const scheduleBoardLaneReveal = (currentLayout: ReturnType<typeof layout>, query: string, project: string) => {
    if (searchRevealFrame !== undefined) cancelAnimationFrame(searchRevealFrame)
    searchRevealFrame = undefined
    if (currentLayout !== "board" || !filtersActive() || visibleMissions().length === 0) return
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
  }
  createEffect(
    on([layout, search, selectedProjectKey, visibleMissions], ([currentLayout, query, project, missions]) => {
      if (searchRevealFrame !== undefined) cancelAnimationFrame(searchRevealFrame)
      searchRevealFrame = undefined
      const filterKey = `${currentLayout}\0${query.trim()}\0${project}`
      const filterChanged = filterKey !== lastRevealFilterKey
      lastRevealFilterKey = filterKey
      if (!filterChanged || currentLayout !== "board" || !filtersActive() || missions.length === 0) return
      scheduleBoardLaneReveal(currentLayout, query, project)
    }, { defer: true }),
  )
  createEffect(() => {
    if (layout() !== "board" || !filtersActive() || visibleMissions().length === 0) return
    const el = lanesElement
    if (!el) return
    const ro = new ResizeObserver(() => {
      scheduleBoardLaneReveal(layout(), search(), selectedProjectKey())
    })
    ro.observe(el)
    onCleanup(() => ro.disconnect())
  })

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
      heading.scrollIntoView({ block: "start", behavior: "auto" })
    }
    heading.focus({ preventScroll: true })
  }

  async function dispatchMission(mission: MissionRecord): Promise<void> {
    if (pendingAction()) return
    const authority = captureApiAuthority()
    const generation = ++actionGeneration
    const owns = () => mounted && generation === actionGeneration && isApiAuthorityCurrent(authority)
    setActionError(undefined)
    setDispatchOpenIssue(null)
    setPendingAction({ kind: "dispatch", missionID: mission.missionID })
    try {
      await props.onDispatchMission(mission)
      if (owns() && savedDraftReceipt()?.sessionID === mission.sessionID) setSavedDraftReceipt(null)
    } catch (nextError) {
      if (nextError instanceof DOMException && nextError.name === "AbortError") return
      if (owns()) {
        if (nextError instanceof MissionDispatchOpenError) {
          if (savedDraftReceipt()?.sessionID === mission.sessionID) setSavedDraftReceipt(null)
          setDispatchOpenIssue({
            mission: nextError.mission,
            details: formatErrorDetails(nextError.openCause),
          })
        } else {
          const draftConflict = nextError instanceof ApiError && nextError.status === 409 &&
            typeof nextError.body === "object" && nextError.body !== null &&
            "name" in nextError.body && nextError.body.name === "MissionDispatchDraftConflictError"
          setActionError({ details: formatErrorDetails(nextError), draftConflict })
          if (draftConflict) void reloadMissionBoard(authority)
        }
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
    setActionError(undefined)
    setDispatchOpenIssue(null)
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
      const rendered = MISSION_BOARD_LANES.flatMap((lane) => laneMissions(lane))
      const neighborIndex = (pending.neighborIDs ?? [])
        .map((id) => rendered.findIndex((item) => item.missionID === id))
        .find((idx) => idx >= 0)
      const targetIndex = neighborIndex ?? Math.min(Math.max(pending.index, 0), cards.length - 1)
      const nextCard = cards.length > 0 ? cards[Math.min(Math.max(targetIndex, 0), cards.length - 1)] : undefined
      if (nextCard?.isConnected) {
        nextCard.scrollIntoView({ block: "nearest", inline: "nearest" })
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
    const project = projectContexts().get(projectDirectoryKey(mission.directory))
    const target = captureMissionDeletion({
      ...mission,
      displayTitle: missionDisplayTitle(mission),
      projectLabel: project?.label ?? missionDirectoryLabel(mission.directory),
    })
    const lifetime = deletion = new AbortController()
    const current = () => mounted && !lifetime.signal.aborted && isApiAuthorityCurrent(target.authority)
    setActionError(undefined)
    try {
      const approved = await confirmMissionDeletion(target, lifetime, (signal) =>
        props.onConfirmDeleteMission(target, opener, signal))
      if (!approved || !current() || pendingAction()) return
      const renderedBeforeDelete = MISSION_BOARD_LANES.flatMap((lane) => laneMissions(lane))
      const deletedIndex = renderedBeforeDelete.findIndex((item) => item.missionID === target.missionID)
      const neighborIDs = [
        renderedBeforeDelete[deletedIndex + 1]?.missionID,
        renderedBeforeDelete[deletedIndex - 1]?.missionID,
      ].filter((id): id is string => Boolean(id))
      const generation = ++actionGeneration
      setPendingAction({ kind: "delete", missionID: target.missionID })
      try {
        const deleted = await props.onDeleteConfirmedMission(target)
        if (current() && deleted) {
          if (savedDraftReceipt()?.sessionID === target.sessionID) setSavedDraftReceipt(null)
          setPendingDeleteFocus({
            missionID: target.missionID,
            index: deletedIndex,
            neighborIDs,
            authority: target.authority,
            opener,
          })
        }
      } finally {
        if (mounted && generation === actionGeneration) setPendingAction(null)
      }
    } catch (error) {
      if (current()) setActionError({ details: formatErrorDetails(error) })
    } finally {
      if (deletion === lifetime) deletion = undefined
    }
  }

  const refs = {
    get titleHeading() { return titleHeading },
    set titleHeading(value: typeof titleHeading) { titleHeading = value },
    get createButton() { return createButton },
    set createButton(value: typeof createButton) { createButton = value },
    get openSavedDraftButton() { return openSavedDraftButton },
    set openSavedDraftButton(value: typeof openSavedDraftButton) { openSavedDraftButton = value },
    get createReturnFocus() { return createReturnFocus },
    set createReturnFocus(value: typeof createReturnFocus) { createReturnFocus = value },
    get searchInput() { return searchInput },
    set searchInput(value: typeof searchInput) { searchInput = value },
    get lanesElement() { return lanesElement },
    set lanesElement(value: typeof lanesElement) { lanesElement = value },
  }
  return {
    savedOutside, selectedOutside, draftProjectLabel,
    refs, search, setSearch, layout, setSelectedProjectKey, createOpen, setCreateOpen, setSavedDraftReceipt,
    pendingAction, actionError, setActionError, dispatchOpenIssue, setDispatchOpenIssue, editingDraft, setEditingDraft, laneHeadings, projectContextID,
    searchHintID, currentSavedDraftReceipt, missionDisplayTitle, missionDisplayTitleParts, projectContexts, editingDraftProjectLabel, projectOptions,
    selectedProject, projectDirectory, visibleMissions, hasAcceptedBoard, canBrowseSearchResults,
    searchNavigation, laneMissions, filtersActive, resetFilters, backendOffline, readBusy, showReadIssue, openCreateDialog,
    recordDraftSave, openDraftEditor, editReturnFocus, saveDraftEdit, refreshRead, retryRead, changeLayout, jumpToLane, dispatchMission,
    deleteMission,
  }
}
