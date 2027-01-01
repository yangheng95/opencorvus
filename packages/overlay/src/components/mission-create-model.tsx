import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { type ExpertSquadMarketIndexItem, type ExpertSquadMarketInstallOutcome } from "../services/expert-squad"
import { createExpertSquadMarketRecommendations } from "../services/expert-squad-market-recommendations"
import { missionModelNoteKey, resolveMissionModel } from "../services/composer-model"
import { reasoningEffortLabel } from "../services/reasoning-effort"
import { modelOptionLabel } from "./settings/scheduled-automations/model"
import { projectDirectoryHints, projectDirectoryLabel, projectLedgerDisplayName } from "../utils/project-directory"
import { workLedgerProject } from "../services/work-ledger"
import { trackUnsavedExitGuard } from "../services/unsaved-exit-guard"
import { t } from "../utils/i18n"
import { formatErrorSummary } from "../utils/error-details"
import type { SegmentedControlOption } from "./ui/SegmentedControl"

import {
  createMissionSquads, missionCreationAttempt, type MissionTypeSelection,
  type MissionCreateRequest, type MissionManualCreateRequest,
} from "./mission-create-squads"
export type { MissionTypeSelection, MissionCreateRequest, MissionManualCreateRequest } from "./mission-create-squads"

type MissionCreateMode = "manual" | "ai"
export type SelectOption = {
  value: string
  label: string
  description?: string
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
  const leaveFeedbackID = createUniqueId()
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
    keepEditingRef?: HTMLButtonElement
  } = {}
  let leaveAction: (() => void) | undefined
  let leaveReturnFocus: HTMLElement | undefined
  let initialProjectDirectory = ""
  let dialogGeneration = 0
  let submissionOwner: { generation: number; authority: ApiAuthority } | undefined
  let creationAttempt: { input: string; requestID: string } | undefined
  let installLifecycleSequence = 0
  let disposed = false
  const {
    expertSquadIDs, expertSquadQuery, setExpertSquadQuery, expertSquadLoading, expertSquadError,
    hasMoreExpertSquads, loadingMoreExpertSquads, loadMoreExpertSquads, squadResultsReady, selectedExpertSquadIDs,
    matchingExpertSquadIDs, isCurrentSquadCandidate, canFocusSquadMatch, hasSquadSearch, squadSearchNavigation,
    visibleExpertSquads, selectedExpertSquadCount, selectedExpertSquadSummary, noMatchingSquads,
    updateExpertSquadSelection, clearPendingSquadArrow, handleSquadSearchKeyDown, searchSquads, retryExpertSquads,
    loadExpertSquadsForContext, refreshSquadsAfterInstall, invalidateSquads, defaultSquads,
  } = createMissionSquads({
    generation: () => dialogGeneration, open: () => props.open, disposed: () => disposed,
    targetAvailable, projectDirectory, productPillar, submitting, cancelLeave, refs,
  })
  onCleanup(() => {
    disposed = true
    ++dialogGeneration
    invalidateSquads()
    ++installLifecycleSequence
    submissionOwner = undefined
    leaveAction = undefined
    leaveReturnFocus = undefined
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
        !sameSelection(expertSquadIDs(), defaultSquads()),
    )
  }

  trackUnsavedExitGuard("mission:create", () => props.open && hasUnsavedChanges())

  function cancelLeave(): void {
    setLeaving(false)
    leaveAction = undefined
    leaveReturnFocus = undefined
  }

  function keepEditing(): void {
    const generation = dialogGeneration
    const target = leaveReturnFocus
    cancelLeave()
    queueMicrotask(() => {
      if (disposed || !props.open || generation !== dialogGeneration) return
      const focusTarget = target?.isConnected ? target : refs.requestRef
      if (focusTarget?.isConnected) {
        const revealTarget = focusTarget.closest<HTMLElement>(".oc-checkbox, .mission-create-field") ?? focusTarget
        revealTarget.scrollIntoView({ block: "nearest", inline: "nearest" })
        focusTarget.focus({ preventScroll: true })
      }
    })
  }

  function requestLeave(action: () => void): void {
    if (submitting()) return
    if (!hasUnsavedChanges()) return action()
    const generation = dialogGeneration
    const active = document.activeElement
    leaveReturnFocus =
      active instanceof HTMLElement && active.closest("#missionCreateDialog form") && !refs.leaveFeedback?.contains(active)
        ? active
        : undefined
    leaveAction = action
    setLeaving(true)
    queueMicrotask(() => {
      if (disposed || !props.open || generation !== dialogGeneration || !leaving()) return
      if (refs.leaveFeedback?.isConnected) {
        refs.leaveFeedback.scrollIntoView({ block: "nearest" })
      }
      if (refs.keepEditingRef?.isConnected) {
        refs.keepEditingRef.focus({ preventScroll: true })
      } else if (refs.leaveFeedback?.isConnected) {
        refs.leaveFeedback.focus({ preventScroll: true })
      }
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
  const canAttemptSubmit = createMemo(
    () =>
      !submitting() &&
      targetAvailable() &&
      Boolean(productPillar()) &&
      selectedExpertSquadCount() > 0 &&
      !marketInstallingID() &&
      squadResultsReady(),
  )
  const titleMissing = () => mode() === "manual" && !title().trim()
  const requestMissing = () => !request().trim()
  const canSubmit = createMemo(() => canAttemptSubmit() && !titleMissing() && !requestMissing())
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
  const titleInvalid = createMemo(() => submitAttempted() && titleMissing())
  const requestInvalid = createMemo(() => submitAttempted() && requestMissing())

  function changeProject(directory: string): void {
    if (submitting()) return
    invalidateSquads(true)
    creationAttempt = undefined
    setDraftAuthority(captureApiAuthority())
    setProjectDirectory(directory)
    setMarketActionError("")
    const pillar = productPillar()
    if (directory && pillar) void loadExpertSquadsForContext(directory, pillar)
  }

  function changeMissionType(pillar: ProductPillar): void {
    if (submitting()) return
    invalidateSquads(true)
    setProductPillar(pillar)
    setError(undefined)
    const directory = projectDirectory()
    if (targetAvailable()) void loadExpertSquadsForContext(directory, pillar)
  }

  createEffect(
    on(
      () => props.open,
      (open) => {
        cancelLeave()
        invalidateSquads(true)
        submissionOwner = undefined
        if (!open) return
        dialogGeneration += 1
        creationAttempt = undefined
        const directories = props.projectDirectories
        const preferredDirectory = directories.includes(props.defaultProjectDirectory)
          ? props.defaultProjectDirectory
          : (directories[0] ?? "")
        initialProjectDirectory = preferredDirectory
        setMode("ai")
        setTitle("")
        setRequest("")
        setDraftAuthority(captureApiAuthority())
        setProjectDirectory(preferredDirectory)
        setProductPillar("")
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
    invalidateSquads()
    if (title() || request()) return
    const nextDirectory = directories.includes(props.defaultProjectDirectory)
      ? props.defaultProjectDirectory
      : (directories[0] ?? "")
    if (!hasUnsavedChanges()) {
      initialProjectDirectory = nextDirectory
    }
    changeProject(nextDirectory)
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
    if (!props.open || leaving() || !canAttemptSubmit()) return
    const owner = { generation: dialogGeneration, authority: captureApiAuthority() }
    const current = () => !disposed && props.open && dialogGeneration === owner.generation &&
      isApiAuthorityCurrent(owner.authority)
    const owns = () => current() && submissionOwner === owner && targetAvailable()
    const pillar = productPillar()
    setSubmitAttempted(true)
    if (!canSubmit() || !pillar) {
      queueMicrotask(() => {
        if (!current() || submitting()) return
        const invalid = titleInvalid() ? refs.titleRef : requestInvalid() ? refs.requestRef : undefined
        if (invalid?.isConnected) invalid.focus()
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
      const payload = createMode === "manual" ? { ...common, title: title().trim() } : common
      creationAttempt = missionCreationAttempt(payload, creationAttempt)
      const { requestID } = creationAttempt
      if ("title" in payload) {
        await props.onCreateManual({ ...payload, requestID })
      } else {
        await props.onCreateWithAI({ ...payload, requestID })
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
    refs, modeHelpID, squadSearchHelpID, leaveFeedbackID, mode, setMode, title, setTitle, request, setRequest, projectDirectory,
    targetAvailable, productPillar, expertSquadQuery, setExpertSquadQuery, expertSquadLoading, expertSquadError,
    hasMoreExpertSquads, loadingMoreExpertSquads, loadMoreExpertSquads, modelPreviewLabel, modelNoteKey,
    squadResultsReady, marketActionError, marketInstallingID, marketInstallOutcome, installedReceiptID, submitting,
    error, setError, setSubmitAttempted, leaving, cancelLeave, requestLeave, close, discardInput, modeOptions,
    missionTypeOptions, projectOptions, projectHints, selectedProject, selectedExpertSquadIDs,
    matchingExpertSquadIDs, isCurrentSquadCandidate, canFocusSquadMatch, hasSquadSearch, squadSearchNavigation,
    visibleExpertSquads, selectedExpertSquadCount, selectedExpertSquadSummary, noMatchingSquads,
    projectUnavailableMessage, prerequisiteMessage, canAttemptSubmit, canSubmit,
    titleInvalid, requestInvalid, updateExpertSquadSelection, clearPendingSquadArrow, handleSquadSearchKeyDown,
    searchSquads, changeProject, changeMissionType,
    retryExpertSquads, market, installMarketExpertSquad, openMarketExpertSquad, submit,
  }
}
