import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import {
  inspectExpertSquad,
  searchExpertSquads,
  type ExpertSquadInspection,
  type ExpertSquadMarketIndexItem,
  type ExpertSquadMarketInstallOutcome,
  type ExpertSquadOption,
} from "../services/expert-squad"
import { createExpertSquadMarketRecommendations } from "../services/expert-squad-market-recommendations"
import { mergeExpertSquadPage } from "../services/composer-expert-squad-catalog"
import { missionModelNoteKey, resolveMissionModel } from "../services/composer-model"
import { reasoningEffortLabel } from "../services/reasoning-effort"
import { modelOptionLabel } from "./settings/scheduled-automations/model"
import { projectDirectoryHints, projectDirectoryLabel, projectLedgerDisplayName } from "../utils/project-directory"
import { workLedgerProject } from "../services/work-ledger"
import { formatNumber, localeTag, t } from "../utils/i18n"
import { formatErrorSummary } from "../utils/error-details"
import { randomUUID } from "../utils/random-id"
import type { SegmentedControlOption } from "./ui/SegmentedControl"
import { createSearchResultNavigation } from "./ui/SearchField"

type MissionCreateMode = "manual" | "ai"
export type MissionTypeSelection = ProductPillar | ""
export type SelectOption = {
  value: string
  label: string
  description?: string
}
type SquadSearchResult = { options: ExpertSquadOption[]; matchingIDs: readonly string[]; nextCursor?: string }
type SquadReadFailure = { operation: "context" | "search" | "more"; cause: unknown }

export interface MissionCreateRequest {
  requestID: string
  directory: string
  request: string
  productPillar: ProductPillar
  expertSquadIDs: string[]
}

export interface MissionManualCreateRequest extends MissionCreateRequest {
  title: string
}

export interface MissionCreateDialogProps {
  open: boolean
  returnFocusTarget: () => HTMLElement | null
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
  onClose: () => void
  onCreateManual: (input: MissionManualCreateRequest) => Promise<void>
  onCreateWithAI: (input: MissionCreateRequest) => Promise<void>
}

export function createMissionDialogModel(props: MissionCreateDialogProps) {
  const modeHelpID = createUniqueId()
  const squadSearchHelpID = createUniqueId()
  const [mode, setMode] = createSignal<MissionCreateMode>("ai")
  const [title, setTitle] = createSignal("")
  const [request, setRequest] = createSignal("")
  const [projectDirectory, setProjectDirectory] = createSignal("")
  const [draftAuthority, setDraftAuthority] = createSignal(captureApiAuthority())
  const targetAvailable = createMemo(() => isApiAuthorityCurrent(draftAuthority()) &&
    !!projectDirectory() && props.projectDirectories.includes(projectDirectory()))
  const [modelPreview, setModelPreview] = createSignal<Awaited<ReturnType<typeof resolveMissionModel>> | "failed">()
  createEffect(() => {
    setModelPreview(undefined)
    if (!props.open || !targetAvailable()) return
    let current = true
    onCleanup(() => { current = false })
    void resolveMissionModel(projectDirectory(), draftAuthority()).then(
      selection => { if (current) setModelPreview(selection) },
      () => { if (current) setModelPreview("failed") },
    )
  })
  const modelPreviewLabel = createMemo(() => {
    if (!targetAvailable()) return ""
    const preview = modelPreview()
    if (!preview) return t("common.loading")
    if (preview === "failed") return t("chat.model_config_failed_title")
    const label = modelOptionLabel(preview.option)
    return preview.effectiveVariant === undefined ? label : `${label} · ${reasoningEffortLabel(preview.effectiveVariant)}`
  })
  const modelNoteKey = createMemo(() => {
    const preview = modelPreview()
    if (!targetAvailable() || !preview || preview === "failed") return "mission_board.create.model_status_note"
    return missionModelNoteKey(preview.source)
  })
  const [productPillar, setProductPillar] = createSignal<MissionTypeSelection>("")
  const [expertSquadResult, setExpertSquadResult] = createSignal<SquadSearchResult>({ options: [], matchingIDs: [] })
  const expertSquads = () => expertSquadResult().options
  const [expertSquadIDs, setExpertSquadIDs] = createSignal<string[]>([])
  const [expertSquadQuery, setExpertSquadQuery] = createSignal("")
  const [squadRead, setSquadRead] = createSignal<"first" | "more">()
  const expertSquadLoading = () => squadRead() === "first"
  const loadingMoreExpertSquads = () => squadRead() === "more"
  const [expertSquadError, setExpertSquadError] = createSignal<SquadReadFailure>()
  const squadResultsReady = () => !expertSquadLoading() && (!expertSquadError() || expertSquadError()?.operation === "more")
  const hasMoreExpertSquads = () => targetAvailable() && squadResultsReady() && !!expertSquadResult().nextCursor
  function loadMoreExpertSquads(retryTrigger?: HTMLButtonElement) {
    if (hasMoreExpertSquads() && !loadingMoreExpertSquads() && !submitting()) {
      void searchSquads(expertSquadQuery(), retryTrigger, expertSquadResult().nextCursor)
    }
  }
  const [marketActionError, setMarketActionError] = createSignal("")
  const [marketInstallingID, setMarketInstallingID] = createSignal("")
  const [marketInstallOutcome, setMarketInstallOutcome] = createSignal<ExpertSquadMarketInstallOutcome>()
  const installedReceiptID = () => {
    const outcome = marketInstallOutcome()
    return outcome?.kind === "receipt" ? outcome.receipt.after.id : undefined
  }
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal<{ mode: MissionCreateMode; cause: unknown }>()
  const [submitAttempted, setSubmitAttempted] = createSignal(false)
  const [leaving, setLeaving] = createSignal(false)
  const refs: {
    requestRef?: HTMLTextAreaElement
    titleRef?: HTMLInputElement
    expertSquadSearchRef?: HTMLInputElement
    expertSquadList?: HTMLDivElement
    submitFeedback?: HTMLDivElement
    leaveFeedback?: HTMLDivElement
  } = {}
  let leaveAction: (() => void) | undefined
  let initialProjectDirectory = ""
  let defaultSquadIDs: string[] = []
  let pendingSquadArrowEdge: "first" | "last" | null = null
  let dialogGeneration = 0
  let submissionOwner: { generation: number; authority: ApiAuthority } | undefined
  let creationAttempt: { input: string; requestID: string } | undefined
  let expertSquadRequestSequence = 0
  let installLifecycleSequence = 0
  let disposed = false
  onCleanup(() => {
    disposed = true
    ++dialogGeneration
    ++expertSquadRequestSequence
    ++installLifecycleSequence
    submissionOwner = undefined
    leaveAction = undefined
    pendingSquadArrowEdge = null
  })

  function sameSelection(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    const setB = new Set(b)
    return a.every((id) => setB.has(id))
  }

  function hasUnsavedChanges(): boolean {
    return Boolean(
      title() ||
        request() ||
        mode() !== "ai" ||
        projectDirectory() !== initialProjectDirectory ||
        productPillar() !== "" ||
        !sameSelection(expertSquadIDs(), defaultSquadIDs),
    )
  }

  function clearPendingSquadArrow(): void {
    pendingSquadArrowEdge = null
  }

  function handleSquadSearchKeyDown(event: KeyboardEvent): void {
    if (
      submitting() ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.key !== "ArrowDown" && event.key !== "ArrowUp")
    ) {
      return
    }
    if (!expertSquadLoading()) return
    pendingSquadArrowEdge = event.key === "ArrowDown" ? "first" : "last"
    event.preventDefault()
  }

  function consumePendingSquadArrow(generation: number, sequence: number): void {
    const edge = pendingSquadArrowEdge
    if (!edge) return
    pendingSquadArrowEdge = null
    queueMicrotask(() => {
      if (
        disposed ||
        !props.open ||
        generation !== dialogGeneration ||
        sequence !== expertSquadRequestSequence ||
        !refs.expertSquadSearchRef?.isConnected ||
        document.activeElement !== refs.expertSquadSearchRef
      ) {
        return
      }
      const target = squadSearchNavigation.resultFocusTarget(edge)
      if (!target) return
      const action = target instanceof HTMLElement ? target : target.action
      if (!action.isConnected) return
      const reveal = target instanceof HTMLElement ? target : (target.row ?? action)
      reveal.scrollIntoView({ block: "nearest" })
      action.focus({ preventScroll: true })
    })
  }

  function cancelLeave(): void {
    setLeaving(false)
    leaveAction = undefined
  }

  function keepEditing(): void {
    const generation = dialogGeneration
    cancelLeave()
    queueMicrotask(() => {
      if (!disposed && props.open && generation === dialogGeneration && refs.requestRef?.isConnected) refs.requestRef.focus()
    })
  }

  function requestLeave(action: () => void): void {
    if (submitting()) return
    if (!hasUnsavedChanges()) return action()
    const generation = dialogGeneration
    leaveAction = action
    setLeaving(true)
    queueMicrotask(() => {
      if (disposed || !props.open || generation !== dialogGeneration || !leaving() || !refs.leaveFeedback?.isConnected) return
      refs.leaveFeedback.scrollIntoView({ block: "nearest" })
      refs.leaveFeedback.focus({ preventScroll: true })
    })
  }

  function close(): void {
    if (submitting()) return
    if (leaving()) return keepEditing()
    requestLeave(props.onClose)
  }

  function discardInput(): void {
    if (submitting()) return
    const action = leaveAction
    cancelLeave()
    action?.()
  }

  createEffect(on([mode, projectDirectory, productPillar], cancelLeave, { defer: true }))

  const modeOptions = createMemo<SegmentedControlOption<MissionCreateMode>[]>(() => [
    { value: "ai", label: t("mission_board.create.ai") },
    { value: "manual", label: t("mission_board.create.manual") },
  ])
  const missionTypeOptions = createMemo<SegmentedControlOption<MissionTypeSelection>[]>(() => [
    {
      value: "code",
      label: t("chat.composer_mode_code"),
      title: t("chat.composer_mode_code_description"),
    },
    {
      value: "work",
      label: t("chat.composer_mode_work"),
      title: t("chat.composer_mode_work_description"),
    },
  ])
  const projectOptions = createMemo<SelectOption[]>(() =>
    props.projectDirectories.map((directory) => {
      const label = projectDirectoryLabel(directory, t("task.project.unknown"), t("work_ledger.implicit_project_row"))
      return {
        value: directory,
        label: projectLedgerDisplayName({
          directory,
          customName: workLedgerProject(directory)?.title,
          unknownName: t("task.project.unknown"),
          implicitProjectName: t("work_ledger.implicit_project_row"),
        }),
        description: label.parent,
      }
    }),
  )
  const projectHints = createMemo(() => projectDirectoryHints(
    projectOptions().map((option) => ({ directory: option.value, name: option.label })),
  ))
  const selectedProject = createMemo(
    () => targetAvailable() ? projectOptions().find((option) => option.value === projectDirectory()) ?? null : null,
  )
  const selectedExpertSquadIDs = createMemo(() => new Set(expertSquadIDs()))
  const matchingExpertSquadIDs = createMemo(() => new Set(expertSquadResult().matchingIDs))
  const isCurrentSquadCandidate = (id: string) => squadResultsReady() && matchingExpertSquadIDs().has(id)
  const canFocusSquadMatch = () => squadResultsReady() && !submitting() && matchingExpertSquadIDs().size > 0
  const hasSquadSearch = () => Boolean(expertSquadQuery().trim())
  const squadSearchNavigation = createSearchResultNavigation(() => {
    if (!canFocusSquadMatch() || !refs.expertSquadList) return []
    return Array.from(
      refs.expertSquadList.querySelectorAll<HTMLInputElement>('[data-search-match] input[type="checkbox"]:enabled'),
    )
  }, {
    returnToSearch: () => hasSquadSearch() ? refs.expertSquadSearchRef : undefined,
    pageViewport: () => refs.expertSquadList,
    pageRow: (action) => action.closest<HTMLElement>(".oc-checkbox"),
  })
  const visibleExpertSquads = createMemo(() =>
    expertSquads().filter((squad) => selectedExpertSquadIDs().has(squad.id) || isCurrentSquadCandidate(squad.id)),
  )
  const selectedExpertSquadCount = createMemo(() => expertSquadIDs().length)
  const selectedExpertSquadSummary = createMemo(() => {
    const labels = new Map(expertSquads().map((squad) => [squad.id, squad.display_label]))
    const names = expertSquadIDs().map((id) => labels.get(id)).filter((label) => label !== undefined)
    const locale = localeTag()
    const count = formatNumber(selectedExpertSquadCount())
    return names.length
      ? t("mission_board.create.squads_selected_named", { count, names: new Intl.ListFormat(locale).format(names) })
      : t("mission_board.create.squads_selected", { count })
  })
  const noMatchingSquads = createMemo(
    () =>
      hasSquadSearch() &&
      squadResultsReady() &&
      matchingExpertSquadIDs().size === 0,
  )
  const canSubmit = createMemo(
    () =>
      Boolean(
        targetAvailable() &&
          productPillar() &&
          selectedExpertSquadCount() > 0 &&
          request().trim() &&
          !marketInstallingID() &&
          squadResultsReady(),
      ) && (mode() === "manual" ? Boolean(title().trim()) : true),
  )
  const projectUnavailableMessage = createMemo(() => {
    if (targetAvailable()) return ""
    if (!projectDirectory()) return t("about.rt_tasks_no_project")
    return t("mission_board.create.target_unavailable", { directory: projectDirectory() })
  })
  const prerequisiteMessage = createMemo(() => {
    if (!targetAvailable()) return projectUnavailableMessage()
    if (!productPillar()) return t("mission_board.create.select_mission_type")
    if (expertSquadLoading()) return t("mission_board.create.loading_context")
    if (expertSquadError()) return t("mission_board.create.context_load_failed")
    if (selectedExpertSquadCount() === 0) {
      if (noMatchingSquads()) return t("mission_board.create.no_matching_squads")
      if (matchingExpertSquadIDs().size > 0) return t("mission_board.create.expert_squad_placeholder")
      return t("mission_board.create.no_compatible_squad")
    }
    return ""
  })
  const titleInvalid = createMemo(() => mode() === "manual" && submitAttempted() && !title().trim())
  const requestInvalid = createMemo(() => submitAttempted() && !request().trim())

  function updateExpertSquadSelection(id: string, checked: boolean): void {
    if (submitting() || expertSquadLoading()) return
    cancelLeave()
    if (!isCurrentSquadCandidate(id)) {
      if (checked) return
      if (refs.expertSquadSearchRef?.isConnected) refs.expertSquadSearchRef.focus()
    }
    setExpertSquadIDs((current) => {
      if (!checked) return current.filter((selected) => selected !== id)
      return current.includes(id) ? current : [...current, id]
    })
  }

  function ownsSquadRequest(
    generation: number,
    sequence: number,
    directory: string,
    pillar: ProductPillar,
    authority?: ApiAuthority,
  ): boolean {
    return (
      !disposed &&
      props.open &&
      generation === dialogGeneration &&
      sequence === expertSquadRequestSequence &&
      (!authority || isApiAuthorityCurrent(authority)) &&
      targetAvailable() && directory === projectDirectory() &&
      pillar === productPillar()
    )
  }

  function acceptExpertSquadRead(retryTrigger?: HTMLButtonElement): void {
    if (retryTrigger === document.activeElement && refs.expertSquadSearchRef?.isConnected) {
      refs.expertSquadSearchRef.focus()
    }
    setExpertSquadError(undefined)
  }

  async function loadExpertSquadsForContext(
    directory: string,
    pillar: ProductPillar,
    retryTrigger?: HTMLButtonElement,
  ): Promise<void> {
    const generation = dialogGeneration
    const sequence = ++expertSquadRequestSequence
    const authority = captureApiAuthority()
    setExpertSquadIDs([])
    setExpertSquadResult({ options: [], matchingIDs: [] })
    setSquadRead("first")
    if (!retryTrigger) setExpertSquadError(undefined)
    try {
      const page = await searchExpertSquads({ directory, productPillar: pillar, limit: 20, authority })
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority)) return
      const squads = page.entries
      const preferred = page.active_effective
      const activeID =
        preferred && squads.some((squad) => squad.id === preferred)
          ? preferred
          : (squads[0]?.id ?? "")
      const nextDefaults = activeID ? [activeID] : []
      defaultSquadIDs = nextDefaults
      setExpertSquadResult(mergeExpertSquadPage(page, [], []))
      setExpertSquadIDs(nextDefaults)
      acceptExpertSquadRead(retryTrigger)
      setSquadRead(undefined)
      consumePendingSquadArrow(generation, sequence)
    } catch (nextError) {
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority)) return
      clearPendingSquadArrow()
      setExpertSquadError({ operation: "context", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar, authority)) setSquadRead(undefined)
    }
  }

  async function searchSquads(query: string, retryTrigger?: HTMLButtonElement, cursor?: string): Promise<void> {
    const directory = projectDirectory()
    const pillar = productPillar()
    if (!targetAvailable() || !directory || !pillar) return
    const generation = dialogGeneration
    const sequence = ++expertSquadRequestSequence
    const authority = captureApiAuthority()
    setSquadRead(cursor ? "more" : "first")
    if (!retryTrigger) setExpertSquadError(undefined)
    try {
      const page = await searchExpertSquads({ directory, productPillar: pillar, query, cursor, limit: 20, authority })
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority) || query !== expertSquadQuery()) return
      setExpertSquadResult(mergeExpertSquadPage(
        page, expertSquads(), expertSquadIDs(), cursor ? expertSquadResult().matchingIDs : [],
      ))
      acceptExpertSquadRead(retryTrigger)
      setSquadRead(undefined)
      consumePendingSquadArrow(generation, sequence)
    } catch (nextError) {
      if (!ownsSquadRequest(generation, sequence, directory, pillar, authority)) return
      clearPendingSquadArrow()
      setExpertSquadError({ operation: cursor ? "more" : "search", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar, authority)) setSquadRead(undefined)
    }
  }

  // Market can match package-owned evidence outside the installed search projection.
  // Keep the actual project installation visible for the query that offered it.
  async function refreshSquadsAfterInstall(
    directory: string,
    pillar: ProductPillar,
    query: string,
    offered: ExpertSquadMarketIndexItem | undefined,
    confirmedInstallation: ExpertSquadInspection | undefined,
    authority: ApiAuthority,
  ): Promise<void> {
    const generation = dialogGeneration
    const sequence = ++expertSquadRequestSequence
    const owns = () => isApiAuthorityCurrent(authority) && ownsSquadRequest(generation, sequence, directory, pillar)
    setSquadRead("first")
    setExpertSquadError(undefined)
    try {
      const [page, exact] = await Promise.all([
        searchExpertSquads({ directory, productPillar: pillar, query, limit: 20, authority }),
        offered && (confirmedInstallation ?? inspectExpertSquad({
          directory, id: offered.id, namespace: offered.namespace, installationScope: "project", authority,
        })),
      ])
      if (!owns()) return
      const installed = exact?.product_pillars.includes(pillar) ? exact : undefined
      const entries = installed
        ? [installed, ...page.entries.filter((entry) => entry.id !== installed.id)]
        : page.entries
      setExpertSquadResult(mergeExpertSquadPage({ ...page, entries }, expertSquads(), expertSquadIDs()))
    } catch (nextError) {
      if (!owns()) return
      setExpertSquadError({ operation: "search", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar)) setSquadRead(undefined)
    }
  }

  function changeProject(directory: string): void {
    if (submitting()) return
    expertSquadRequestSequence += 1
    clearPendingSquadArrow()
    defaultSquadIDs = []
    creationAttempt = undefined
    setDraftAuthority(captureApiAuthority())
    setProjectDirectory(directory)
    setExpertSquadQuery("")
    setExpertSquadResult({ options: [], matchingIDs: [] })
    setExpertSquadIDs([])
    setSquadRead(undefined)
    setExpertSquadError(undefined)
    setMarketActionError("")
    const pillar = productPillar()
    if (directory && pillar) void loadExpertSquadsForContext(directory, pillar)
  }

  function changeMissionType(pillar: ProductPillar): void {
    if (submitting()) return
    clearPendingSquadArrow()
    defaultSquadIDs = []
    setProductPillar(pillar)
    setExpertSquadQuery("")
    setError(undefined)
    const directory = projectDirectory()
    if (targetAvailable()) void loadExpertSquadsForContext(directory, pillar)
  }

  function retryExpertSquads(trigger: HTMLButtonElement): void {
    const directory = projectDirectory()
    const pillar = productPillar()
    const failure = expertSquadError()
    if (!targetAvailable() || !directory || !pillar || !failure || submitting() || squadRead()) return
    if (failure.operation === "more") return loadMoreExpertSquads(trigger)
    if (failure.operation === "search") {
      void searchSquads(expertSquadQuery(), trigger)
      return
    }
    void loadExpertSquadsForContext(directory, pillar, trigger)
  }

  createEffect(
    on(
      () => props.open,
      (open) => {
        cancelLeave()
        clearPendingSquadArrow()
        submissionOwner = undefined
        if (!open) {
          expertSquadRequestSequence += 1
          return
        }
        dialogGeneration += 1
        creationAttempt = undefined
        expertSquadRequestSequence += 1
        const directories = props.projectDirectories
        const preferredDirectory = directories.includes(props.defaultProjectDirectory)
          ? props.defaultProjectDirectory
          : (directories[0] ?? "")
        initialProjectDirectory = preferredDirectory
        defaultSquadIDs = []
        setMode("ai")
        setTitle("")
        setRequest("")
        setDraftAuthority(captureApiAuthority())
        setProjectDirectory(preferredDirectory)
        setProductPillar("")
        setExpertSquadResult({ options: [], matchingIDs: [] })
        setExpertSquadIDs([])
        setExpertSquadQuery("")
        setSquadRead(undefined)
        setExpertSquadError(undefined)
        setMarketActionError("")
        setSubmitting(false)
        setError(undefined)
        setSubmitAttempted(false)
        const generation = dialogGeneration
        queueMicrotask(() => {
          if (!disposed && props.open && dialogGeneration === generation && refs.requestRef?.isConnected) {
            refs.requestRef.focus()
          }
        })
      },
    ),
  )

  createEffect(on([() => props.projectDirectories, () => captureApiAuthority().revision], ([directories]) => {
    if (!props.open || targetAvailable()) return
    submissionOwner = undefined
    creationAttempt = undefined
    setSubmitting(false)
    expertSquadRequestSequence++
    setSquadRead(undefined)
    if (title() || request()) return
    changeProject(directories.includes(props.defaultProjectDirectory) ? props.defaultProjectDirectory : directories[0] ?? "")
  }))

  const marketSource = createMemo(() => {
    const directory = projectDirectory().trim()
    const pillar = productPillar()
    const query = expertSquadQuery().trim().slice(0, 500)
    const search = props.onMarketExpertSquadQuery
    if (!props.open || !targetAvailable() || !directory || !pillar || query.length < 2 || !search) return undefined
    return { authority: captureApiAuthority(), load: () => search(directory, query, pillar) }
  })
  const market = createExpertSquadMarketRecommendations(marketSource, () => refs.expertSquadSearchRef)
  createEffect(on(marketSource, () => setMarketActionError("")))

  createEffect(on(
    [() => props.open, projectDirectory, productPillar],
    () => {
      installLifecycleSequence += 1
      setMarketInstallingID("")
      setMarketInstallOutcome(undefined)
    },
  ))

  async function installMarketExpertSquad(item: ExpertSquadMarketIndexItem, trigger: HTMLButtonElement): Promise<void> {
    const install = props.onInstallMarketExpertSquad
    const directory = projectDirectory().trim()
    const pillar = productPillar()
    if (!install || !marketSource() || !directory || !pillar || submitting() || marketInstallingID()) return
    const generation = dialogGeneration
    const lifecycle = ++installLifecycleSequence
    const authority = captureApiAuthority()
    const origin = document.activeElement === trigger ? trigger : undefined
    const offeredQuery = expertSquadQuery().trim().slice(0, 500)
    const owns = () =>
      generation === dialogGeneration &&
      lifecycle === installLifecycleSequence &&
      props.open &&
      projectDirectory().trim() === directory &&
      productPillar() === pillar &&
      isApiAuthorityCurrent(authority)
    setMarketInstallingID(item.id)
    setMarketInstallOutcome(undefined)
    setMarketActionError("")
    try {
      const outcome = await install(directory, item)
      if (!owns()) return
      setMarketInstallOutcome(outcome)
      if (outcome.kind === "unconfirmed") return
      if (origin && document.activeElement === origin && refs.expertSquadSearchRef?.isConnected) refs.expertSquadSearchRef.focus()
      const query = expertSquadQuery().trim().slice(0, 500)
      await Promise.all([
        refreshSquadsAfterInstall(
          directory,
          pillar,
          query,
          query === offeredQuery ? item : undefined,
          outcome.kind === "confirmed" ? outcome.inspection : undefined,
          authority,
        ),
        market.refresh(),
      ])
    } catch (nextError) {
      if (owns()) setMarketActionError(formatErrorSummary(nextError))
    } finally {
      if (generation === dialogGeneration && lifecycle === installLifecycleSequence) setMarketInstallingID("")
    }
  }

  async function openMarketExpertSquad(item: ExpertSquadMarketIndexItem): Promise<void> {
    if (!props.onOpenMarketExpertSquad || submitting() || marketInstallingID()) return
    const generation = dialogGeneration
    const authority = captureApiAuthority()
    setMarketActionError("")
    try {
      await props.onOpenMarketExpertSquad(item)
    } catch (nextError) {
      if (props.open && generation === dialogGeneration && isApiAuthorityCurrent(authority)) {
        setMarketActionError(formatErrorSummary(nextError))
      }
    }
  }

  async function submit(): Promise<void> {
    if (!props.open || submitting()) return
    const owner = { generation: dialogGeneration, authority: captureApiAuthority() }
    const current = () => !disposed && props.open && dialogGeneration === owner.generation &&
      isApiAuthorityCurrent(owner.authority)
    const owns = () => current() && submissionOwner === owner && targetAvailable()
    const pillar = productPillar()
    setSubmitAttempted(true)
    if (!canSubmit() || !pillar) {
      queueMicrotask(() => {
        if (!current() || submitting()) return
        if (mode() === "manual" && !title().trim()) {
          if (refs.titleRef?.isConnected) refs.titleRef.focus()
          return
        }
        if (!request().trim() && refs.requestRef?.isConnected) refs.requestRef.focus()
      })
      return
    }
    submissionOwner = owner
    setSubmitting(true)
    setError(undefined)
    const createMode = mode()
    const common = {
      directory: projectDirectory(),
      request: request().trim(),
      productPillar: pillar,
      expertSquadIDs: [...expertSquadIDs()],
    }
    try {
      const authoredTitle = createMode === "manual" ? title().trim() : ""
      const input = JSON.stringify([createMode, { ...common, expertSquadIDs: [...common.expertSquadIDs].sort() }, authoredTitle])
      if (creationAttempt?.input !== input) creationAttempt = { input, requestID: randomUUID() }
      const submission = { ...common, requestID: creationAttempt.requestID }
      if (createMode === "manual") {
        await props.onCreateManual({ ...submission, title: authoredTitle })
      } else {
        await props.onCreateWithAI(submission)
      }
      if (owns()) props.onClose()
    } catch (nextError) {
      if (!owns()) return
      if (nextError instanceof DOMException && nextError.name === "AbortError") return
      const failure = { mode: createMode, cause: nextError }
      setError(failure)
      queueMicrotask(() => {
        if (current() && targetAvailable() && error() === failure && refs.submitFeedback?.isConnected) {
          refs.submitFeedback.focus()
        }
      })
    } finally {
      if (owns()) {
        submissionOwner = undefined
        setSubmitting(false)
      }
    }
  }

  return {
    refs, modeHelpID, squadSearchHelpID, mode, setMode, title, setTitle, request, setRequest, projectDirectory,
    targetAvailable, productPillar, expertSquadQuery, setExpertSquadQuery, expertSquadLoading, expertSquadError,
    hasMoreExpertSquads, loadingMoreExpertSquads, loadMoreExpertSquads, modelPreviewLabel, modelNoteKey,
    squadResultsReady, marketActionError, marketInstallingID, marketInstallOutcome, installedReceiptID, submitting,
    error, setError, setSubmitAttempted, leaving, cancelLeave, requestLeave, close, discardInput, modeOptions,
    missionTypeOptions, projectOptions, projectHints, selectedProject, selectedExpertSquadIDs,
    matchingExpertSquadIDs, isCurrentSquadCandidate, canFocusSquadMatch, hasSquadSearch, squadSearchNavigation,
    visibleExpertSquads, selectedExpertSquadCount, selectedExpertSquadSummary, noMatchingSquads,
    projectUnavailableMessage, prerequisiteMessage,
    titleInvalid, requestInvalid, updateExpertSquadSelection, clearPendingSquadArrow, handleSquadSearchKeyDown,
    searchSquads, changeProject, changeMissionType,
    retryExpertSquads, market, installMarketExpertSquad, openMarketExpertSquad, submit,
  }
}
