import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show } from "solid-js"
import type { ProductPillar } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import {
  inspectExpertSquad,
  loadExpertSquadCatalog,
  searchExpertSquads,
  type ExpertSquadInspection,
  type ExpertSquadMarketIndexItem,
  type ExpertSquadMarketInstallOutcome,
  type ExpertSquadOption,
} from "../services/expert-squad"
import { createExpertSquadMarketRecommendations } from "../services/expert-squad-market-recommendations"
import { projectDirectoryHints, projectDirectoryLabel, projectLedgerDisplayName, projectNameWithDirectoryHint } from "../utils/project-directory"
import { workLedgerProject } from "../services/work-ledger"
import { formatErrorDetails } from "../services/diagnostics"
import { formatNumber, localeTag, t } from "../utils/i18n"
import { randomUUID } from "../utils/random-id"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Checkbox } from "./ui/Checkbox"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SegmentedControl, type SegmentedControlOption } from "./ui/SegmentedControl"
import { ComboboxControl } from "./ui/ComboboxControl"
import { matchesSearchTerms } from "../services/text-search"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { TextField } from "./ui/TextField"
import { ExpertSquadMarketSearchFeedback } from "./ExpertSquadMarketSearchFeedback"
import { ExpertSquadMarketInstallFeedback } from "./ExpertSquadMarketInstallFeedback"

type MissionCreateMode = "manual" | "ai"
type MissionTypeSelection = ProductPillar | ""
type SelectOption = {
  value: string
  label: string
  description?: string
}
type SquadSearchResult = { options: ExpertSquadOption[]; matchingIDs: readonly string[] }
type SquadReadFailure = { operation: "context" | "search"; cause: unknown }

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

function mergeSquadOptions(
  incoming: readonly ExpertSquadOption[],
  current: readonly ExpertSquadOption[],
  selectedIDs: readonly string[],
): ExpertSquadOption[] {
  const merged = new Map(incoming.map((option) => [option.id, option]))
  for (const selectedID of selectedIDs) {
    const selected = current.find((option) => option.id === selectedID)
    if (selected && !merged.has(selected.id)) merged.set(selected.id, selected)
  }
  return [...merged.values()]
}

export function MissionCreateDialog(props: MissionCreateDialogProps) {
  const modeHelpID = createUniqueId()
  const squadSearchHelpID = createUniqueId()
  const [mode, setMode] = createSignal<MissionCreateMode>("ai")
  const [title, setTitle] = createSignal("")
  const [request, setRequest] = createSignal("")
  const [projectDirectory, setProjectDirectory] = createSignal("")
  const [draftAuthority, setDraftAuthority] = createSignal(captureApiAuthority())
  const targetAvailable = createMemo(() => isApiAuthorityCurrent(draftAuthority()) &&
    !!projectDirectory() && props.projectDirectories.includes(projectDirectory()))
  const [productPillar, setProductPillar] = createSignal<MissionTypeSelection>("")
  const [expertSquadResult, setExpertSquadResult] = createSignal<SquadSearchResult>({ options: [], matchingIDs: [] })
  const expertSquads = () => expertSquadResult().options
  const [expertSquadIDs, setExpertSquadIDs] = createSignal<string[]>([])
  const [expertSquadQuery, setExpertSquadQuery] = createSignal("")
  const [expertSquadLoading, setExpertSquadLoading] = createSignal(false)
  const [expertSquadError, setExpertSquadError] = createSignal<SquadReadFailure>()
  const squadResultsReady = () => !expertSquadLoading() && !expertSquadError()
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
  let requestRef: HTMLTextAreaElement | undefined
  let titleRef: HTMLInputElement | undefined
  let expertSquadSearchRef: HTMLInputElement | undefined
  let expertSquadList: HTMLDivElement | undefined
  let submitFeedback: HTMLDivElement | undefined
  let leaveFeedback: HTMLDivElement | undefined
  let leaveAction: (() => void) | undefined
  let dialogGeneration = 0
  let submissionOwner: { generation: number; authority: ApiAuthority } | undefined
  onCleanup(() => {
    ++dialogGeneration
    submissionOwner = undefined
  })
  let creationAttempt: { input: string; requestID: string } | undefined
  let expertSquadRequestSequence = 0

  function cancelLeave(): void {
    setLeaving(false)
    leaveAction = undefined
  }

  function keepEditing(): void {
    cancelLeave()
    queueMicrotask(() => requestRef?.focus())
  }

  function requestLeave(action: () => void): void {
    if (submitting()) return
    if (!title() && !request()) return action()
    leaveAction = action
    setLeaving(true)
    queueMicrotask(() => {
      leaveFeedback?.scrollIntoView({ block: "nearest" })
      leaveFeedback?.focus({ preventScroll: true })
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

  createEffect(on([mode, projectDirectory, productPillar, expertSquadIDs], cancelLeave, { defer: true }))

  const modeOptions = createMemo<SegmentedControlOption<MissionCreateMode>[]>(() => [
    { value: "ai", label: t("mission_board.create.ai"), disabled: submitting() },
    { value: "manual", label: t("mission_board.create.manual"), disabled: submitting() },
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
      const label = projectDirectoryLabel(directory, t("task.project.unknown"), t("work_ledger.implicit_project"))
      return {
        value: directory,
        label: projectLedgerDisplayName({
          directory,
          customName: workLedgerProject(directory)?.title,
          unknownName: t("task.project.unknown"),
          implicitProjectName: t("work_ledger.implicit_project"),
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
    if (!canFocusSquadMatch() || !expertSquadList) return []
    return Array.from(
      expertSquadList.querySelectorAll<HTMLInputElement>('[data-search-match] input[type="checkbox"]:enabled'),
    )
  }, {
    returnToSearch: () => hasSquadSearch() ? expertSquadSearchRef : undefined,
    pageViewport: () => expertSquadList,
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
  const prerequisiteMessage = createMemo(() => {
    if (!targetAvailable()) return t("mission_board.create.target_unavailable", { directory: projectDirectory() })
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
    if (!isCurrentSquadCandidate(id)) {
      if (checked) return
      expertSquadSearchRef?.focus()
    }
    setExpertSquadIDs((current) => {
      if (!checked) return current.filter((selected) => selected !== id)
      return current.includes(id) ? current : [...current, id]
    })
  }

  function ownsSquadRequest(generation: number, sequence: number, directory: string, pillar: ProductPillar): boolean {
    return (
      props.open &&
      generation === dialogGeneration &&
      sequence === expertSquadRequestSequence &&
      targetAvailable() && directory === projectDirectory() &&
      pillar === productPillar()
    )
  }

  function acceptExpertSquadRead(retryTrigger?: HTMLButtonElement): void {
    if (retryTrigger === document.activeElement && expertSquadSearchRef?.isConnected) {
      expertSquadSearchRef.focus()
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
    setExpertSquadIDs([])
    setExpertSquadResult({ options: [], matchingIDs: [] })
    setExpertSquadLoading(true)
    if (!retryTrigger) setExpertSquadError(undefined)
    try {
      const [catalog, page] = await Promise.all([
        loadExpertSquadCatalog({ kind: "project", directory }),
        searchExpertSquads({ directory, productPillar: pillar, limit: 20 }),
      ])
      if (!ownsSquadRequest(generation, sequence, directory, pillar)) return
      const squads = page.entries
      const activeID = squads.some((squad) => squad.id === catalog.active.effective)
        ? catalog.active.effective
        : (squads[0]?.id ?? "")
      setExpertSquadResult({ options: squads, matchingIDs: page.entries.map((squad) => squad.id) })
      setExpertSquadIDs(activeID ? [activeID] : [])
      acceptExpertSquadRead(retryTrigger)
    } catch (nextError) {
      if (!ownsSquadRequest(generation, sequence, directory, pillar)) return
      setExpertSquadError({ operation: "context", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar)) setExpertSquadLoading(false)
    }
  }

  async function searchSquads(query: string, retryTrigger?: HTMLButtonElement): Promise<void> {
    const directory = projectDirectory()
    const pillar = productPillar()
    if (!targetAvailable() || !directory || !pillar) return
    const generation = dialogGeneration
    const sequence = ++expertSquadRequestSequence
    setExpertSquadLoading(true)
    if (!retryTrigger) setExpertSquadError(undefined)
    try {
      const page = await searchExpertSquads({ directory, productPillar: pillar, query, limit: 20 })
      if (!ownsSquadRequest(generation, sequence, directory, pillar)) return
      const squads = mergeSquadOptions(page.entries, expertSquads(), expertSquadIDs())
      setExpertSquadResult({ options: squads, matchingIDs: page.entries.map((squad) => squad.id) })
      acceptExpertSquadRead(retryTrigger)
    } catch (nextError) {
      if (!ownsSquadRequest(generation, sequence, directory, pillar)) return
      setExpertSquadError({ operation: "search", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar)) setExpertSquadLoading(false)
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
    setExpertSquadLoading(true)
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
      setExpertSquadResult({
        options: mergeSquadOptions(entries, expertSquads(), expertSquadIDs()),
        matchingIDs: entries.map((squad) => squad.id),
      })
    } catch (nextError) {
      if (!owns()) return
      setExpertSquadError({ operation: "search", cause: nextError })
    } finally {
      if (ownsSquadRequest(generation, sequence, directory, pillar)) setExpertSquadLoading(false)
    }
  }

  function changeProject(directory: string): void {
    expertSquadRequestSequence += 1
    creationAttempt = undefined
    setDraftAuthority(captureApiAuthority())
    setProjectDirectory(directory)
    setExpertSquadQuery("")
    setExpertSquadResult({ options: [], matchingIDs: [] })
    setExpertSquadIDs([])
    setExpertSquadLoading(false)
    setExpertSquadError(undefined)
    setMarketActionError("")
    const pillar = productPillar()
    if (directory && pillar) void loadExpertSquadsForContext(directory, pillar)
  }

  function changeMissionType(pillar: ProductPillar): void {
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
    if (!targetAvailable() || !directory || !pillar || !failure || submitting() || expertSquadLoading()) return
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
        setMode("ai")
        setTitle("")
        setRequest("")
        setDraftAuthority(captureApiAuthority())
        setProjectDirectory(preferredDirectory)
        setProductPillar("")
        setExpertSquadResult({ options: [], matchingIDs: [] })
        setExpertSquadIDs([])
        setExpertSquadQuery("")
        setExpertSquadLoading(false)
        setExpertSquadError(undefined)
        setMarketActionError("")
        setSubmitting(false)
        setError(undefined)
        setSubmitAttempted(false)
        const generation = dialogGeneration
        queueMicrotask(() => {
          if (props.open && dialogGeneration === generation) requestRef?.focus()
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
    setExpertSquadLoading(false)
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
  const market = createExpertSquadMarketRecommendations(marketSource, () => expertSquadSearchRef)
  createEffect(on(marketSource, () => setMarketActionError("")))

  let installLifecycleSequence = 0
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
    const lifecycle = ++installLifecycleSequence
    const authority = captureApiAuthority()
    const origin = document.activeElement === trigger ? trigger : undefined
    const offeredQuery = expertSquadQuery().trim().slice(0, 500)
    const owns = () =>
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
      if (origin && document.activeElement === origin && expertSquadSearchRef?.isConnected) expertSquadSearchRef.focus()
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
      if (owns()) setMarketActionError(nextError instanceof Error ? nextError.message : String(nextError))
    } finally {
      if (lifecycle === installLifecycleSequence) setMarketInstallingID("")
    }
  }

  async function openMarketExpertSquad(item: ExpertSquadMarketIndexItem): Promise<void> {
    if (!props.onOpenMarketExpertSquad) return
    setMarketActionError("")
    try {
      await props.onOpenMarketExpertSquad(item)
    } catch (nextError) {
      setMarketActionError(nextError instanceof Error ? nextError.message : String(nextError))
    }
  }

  async function submit(): Promise<void> {
    if (!props.open || submitting()) return
    const owner = { generation: dialogGeneration, authority: captureApiAuthority() }
    const current = () => props.open && dialogGeneration === owner.generation &&
      isApiAuthorityCurrent(owner.authority)
    const owns = () => current() && submissionOwner === owner && targetAvailable()
    const pillar = productPillar()
    setSubmitAttempted(true)
    if (!canSubmit() || !pillar) {
      queueMicrotask(() => {
        if (!current() || submitting()) return
        if (mode() === "manual" && !title().trim()) {
          titleRef?.focus()
          return
        }
        if (!request().trim()) requestRef?.focus()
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
        if (current() && targetAvailable() && error() === failure) submitFeedback?.focus()
      })
    } finally {
      if (owns()) {
        submissionOwner = undefined
        setSubmitting(false)
      }
    }
  }

  return (
    <Dialog
      id="missionCreateDialog"
      open={props.open}
      returnFocusTarget={props.returnFocusTarget}
      class="mission-create-dialog"
      wide
      backdropClose={!submitting()}
      title={
        <span class="mission-create-dialog__breadcrumb">
          <span>{t("mission_board.title")}</span>
          <Icon name="chevron" size="compact" />
          <strong>{mode() === "manual" ? t("mission_board.create.manual") : t("mission_board.create.ai")}</strong>
        </span>
      }
      onOpenAutoFocus={(event) => event.preventDefault()}
      onClose={close}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="md"
            tone="neutral"
            disabled={submitting()}
            onClick={close}
          >
            {leaving() ? t("mission_board.unsaved.keep") : t("common.cancel")}
          </Button>
          <Show when={leaving()}>
            <Button type="button" variant="outline" size="md" tone="danger" disabled={submitting()} onClick={discardInput}>
              {t("mission_board.unsaved.discard")}
            </Button>
          </Show>
          <Button
            type="submit"
            form="missionCreateForm"
            variant="solid"
            size="md"
            tone="accent"
            data-ui="mission-create-submit"
            aria-describedby={modeHelpID}
            disabled={Boolean(prerequisiteMessage()) || submitting()}
            title={prerequisiteMessage() || undefined}
          >
            <Show when={submitting()}>
              <Icon name="loading" size="compact" />
            </Show>
            {submitting()
              ? mode() === "manual" ? t("common.saving") : t("mission_board.create.dispatching")
              : mode() === "manual"
                ? t("mission_board.create.manual_action")
                : t("mission_board.create.ai_action")}
          </Button>
        </>
      }
    >
      <form
        id="missionCreateForm"
        class="mission-create-form"
        data-mode={mode()}
        noValidate
        onInput={cancelLeave}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Show when={leaving()}>
          <Feedback ref={leaveFeedback} tone="warning" title={t("mission_board.unsaved.title")} tabIndex={-1}>
            {t("mission_board.unsaved.message")}
          </Feedback>
        </Show>
        <div class="mission-create-form__mode">
          <SegmentedControl
            value={mode()}
            options={modeOptions()}
            ariaLabel={t("mission_board.create.mode")}
            onChange={(nextMode) => {
              if (submitting()) return
              setMode(nextMode)
              setError(undefined)
              setSubmitAttempted(false)
            }}
          />
          <p class="mission-create-form__context-status" id={modeHelpID}>
            {t(mode() === "manual" ? "mission_board.create.manual_help" : "mission_board.create.ai_help")}
          </p>
        </div>

        <Show when={mode() === "manual"}>
          <TextField.Root as="label" class="mission-create-form__title" invalid={titleInvalid()}>
            <TextField.Label>{t("mission_board.create.title")}</TextField.Label>
            <TextField.Input
              ref={(element) => {
                titleRef = element
              }}
              value={title()}
              maxlength={200}
              disabled={submitting()}
              required
              aria-required="true"
              placeholder={t("mission_board.create.title_placeholder")}
              data-ui="mission-create-title"
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
            <Show when={titleInvalid()}>
              <TextField.ErrorMessage>{t("mission_board.create.enter_title")}</TextField.ErrorMessage>
            </Show>
          </TextField.Root>
        </Show>

        <TextField.Root as="label" class="mission-create-form__request" invalid={requestInvalid()}>
          <TextField.Label>
            {t("mission_board.create.description")}
          </TextField.Label>
          <AutoGrowTextarea
            ref={(element) => {
              requestRef = element
            }}
            rows={7}
            maxLines={16}
            maxlength={32_000}
            disabled={submitting()}
            required
            aria-required="true"
            value={request()}
            placeholder={t("mission_board.create.description_placeholder")}
            data-ui="mission-create-request"
            onInput={(event) => setRequest(event.currentTarget.value)}
          />
          <Show when={requestInvalid()}>
            <TextField.ErrorMessage>{t("mission_board.create.enter_request")}</TextField.ErrorMessage>
          </Show>
        </TextField.Root>

        <fieldset class="mission-create-form__context" disabled={submitting()}>
          <legend>{t("mission_board.create.execution_context")}</legend>
          <div class="mission-create-form__context-grid">
            <TextField.Root>
              <TextField.Label>{t("mission_board.create.project")}</TextField.Label>
              <ComboboxControl<SelectOption>
                presentation="popup"
                options={projectOptions()}
                value={selectedProject()}
                onChange={(option) => {
                  if (option) changeProject(option.value)
                }}
                optionValue="value"
                optionTextValue={(option) => `${option.label} ${option.description ?? ""}`}
                optionLabel={(option) => projectNameWithDirectoryHint(option.label, projectHints().get(option.value))}
                placeholder={t("project_picker.search_placeholder")}
                defaultFilter={(option, query) =>
                  matchesSearchTerms(query, [
                    option.label,
                    option.description,
                    option.value,
                    option.value.replaceAll("\\", "/"),
                  ])
                }
                allowsEmptyCollection
                closeOnSelection
                emptyContent={t("project_picker.no_matches")}
                disallowEmptySelection
                disabled={submitting()}
                ariaLabel={t("mission_board.create.project")}
                inputDataUI="mission-create-project"
                renderOptionLabel={(option) => (
                  <>
                    {option.label}
                    <Show when={option.description}>
                      {(parent) => <span class="mission-project-parent">{parent()}</span>}
                    </Show>
                  </>
                )}
                renderOptionTooltip={(option) => option.value}
                inputTitle={projectDirectory() || t("project_picker.search_placeholder")}
              />
              <Show when={!targetAvailable()}>
                <p role="alert">{t("mission_board.create.target_unavailable", { directory: projectDirectory() })}</p>
              </Show>
              <Show when={targetAvailable() && projectDirectory()}>
                {(directory) => (
                  <TextField.Description class="mission-create-form__project-directory" title={directory()}>
                    {directory()}
                  </TextField.Description>
                )}
              </Show>
            </TextField.Root>
            <TextField.Root class="mission-create-form__mission-type">
              <TextField.Label>{t("mission_board.create.mission_type")}</TextField.Label>
              <SegmentedControl<MissionTypeSelection>
                value={productPillar()}
                options={missionTypeOptions()}
                ariaLabel={t("mission_board.create.mission_type")}
                onChange={(value) => {
                  if (value) changeMissionType(value)
                }}
              />
            </TextField.Root>
          </div>
          <TextField.Root class="mission-create-form__expert-squad">
            <TextField.Label>
              {t("mission_board.create.expert_squad")}
              <Show when={expertSquadLoading()}>
                <Icon name="loading" size="compact" />
              </Show>
              <Show when={productPillar() && (squadResultsReady() || selectedExpertSquadCount() > 0)}>
                <span class="mission-create-form__selection-summary" role="status">
                  {selectedExpertSquadSummary()}
                </span>
              </Show>
            </TextField.Label>
            <SearchField
              clearable
              inputRef={(element) => { expertSquadSearchRef = element }}
              value={expertSquadQuery()}
              disabled={!targetAvailable() || !productPillar()}
              ariaDescribedBy={canFocusSquadMatch() ? squadSearchHelpID : undefined}
              ariaKeyShortcuts={canFocusSquadMatch() ? "ArrowUp ArrowDown" : undefined}
              onValueChange={(value) => {
                setExpertSquadQuery(value)
                void searchSquads(value)
              }}
              resultFocusTarget={squadSearchNavigation.resultFocusTarget}
              placeholder={t("mission_board.create.squad_search_placeholder")}
              size="sm"
            />
            <Show when={installedReceiptID()}>
              {(id) => (
                <Feedback tone="success" data-ui="mission-create-market-installed">
                  {t("mission_board.create.market_installed", { id: id() })}
                </Feedback>
              )}
            </Show>
            <Show when={marketInstallOutcome()?.kind === "confirmed"}>
              <ExpertSquadMarketInstallFeedback outcome={marketInstallOutcome()} />
            </Show>
            <Show when={expertSquadError()}>
              {(failure) => (
                <Feedback
                  tone="error"
                  details={formatErrorDetails(failure().cause)}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-disabled={expertSquadLoading() || undefined}
                      aria-busy={expertSquadLoading() || undefined}
                      onClick={(event) => retryExpertSquads(event.currentTarget)}
                    >
                      {t(expertSquadLoading() ? "common.loading" : "common.retry")}
                    </Button>
                  }
                >
                  {t("mission_board.create.context_load_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={squadResultsReady()} fallback={
              <Show when={selectedExpertSquadCount() > 0}>
                <p class="mission-create-form__context-status" role="status">
                  {t("mission_board.create.squad_selection_retained_during_read")}
                </p>
              </Show>
            }>
              <Show when={canFocusSquadMatch()} fallback={
                <p class="mission-create-form__context-status">{t("mission_board.create.squad_selection_help")}</p>
              }>
                <p class="mission-create-form__context-status" id={squadSearchHelpID}>
                  {t(hasSquadSearch()
                    ? "mission_board.create.squad_search_return_keyboard_hint"
                    : "mission_board.create.squad_search_keyboard_hint")}
                </p>
              </Show>
            </Show>
            <Show when={noMatchingSquads()}>
              <p class="mission-create-form__context-status" role="status">
                {t("mission_board.create.no_matching_squads")}
                <Show when={selectedExpertSquadCount() > 0}> {t("mission_board.create.selection_retained")}</Show>
              </p>
            </Show>
            <div
              ref={expertSquadList}
              class="mission-create-form__expert-squad-list"
              role="group"
              aria-label={t("mission_board.create.expert_squad")}
              data-ui="mission-create-expert-squads"
              on:keydown={squadSearchNavigation.handleResultKeyDown}
            >
              <For each={visibleExpertSquads()}>
                {(squad) => (
                  <Checkbox
                    checked={selectedExpertSquadIDs().has(squad.id)}
                    disabled={submitting() || expertSquadLoading()}
                    aria-keyshortcuts={canFocusSquadMatch() && isCurrentSquadCandidate(squad.id)
                      ? (hasSquadSearch() ? "ArrowUp ArrowDown PageUp PageDown Escape" : "ArrowUp ArrowDown PageUp PageDown")
                      : undefined}
                    data-search-match={isCurrentSquadCandidate(squad.id) ? "true" : undefined}
                    onChange={(checked) => updateExpertSquadSelection(squad.id, checked)}
                  >
                    <span class="mission-create-form__option">
                      <strong>{squad.display_label}</strong>
                      <Show when={
                        hasSquadSearch() && squadResultsReady() && !matchingExpertSquadIDs().has(squad.id)
                      }>
                        <Badge class="mission-create-form__search-origin" tone="neutral" size="sm">
                          {t("mission_board.create.outside_search")}
                        </Badge>
                      </Show>
                      <Show when={expertSquadDescription(squad)}>
                        {(description) => <small>{description()}</small>}
                      </Show>
                    </span>
                  </Checkbox>
                )}
              </For>
              <Show when={targetAvailable() && projectDirectory()}>
                {(directory) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="accent"
                    data-ui="mission-create-install-more-squads"
                    disabled={submitting() || expertSquadLoading()}
                    onClick={() => {
                      const target = directory()
                      requestLeave(() => {
                        props.onClose()
                        props.onInstallMoreExpertSquads?.(target)
                      })
                    }}
                  >
                    <Icon name="config-expert-squad-install" size="compact" />
                    {t("chat.references.install_more")}
                  </Button>
                )}
              </Show>
            </div>
          </TextField.Root>
          <Show when={!expertSquadError() && prerequisiteMessage() && !noMatchingSquads()}>
            <p class="mission-create-form__context-status" role="status">
              {prerequisiteMessage()}
            </p>
          </Show>
          <p class="mission-create-form__model-note">{t("mission_board.create.project_model_note")}</p>
        </fieldset>

        <Show when={marketInstallOutcome()?.kind === "unconfirmed"}>
          <ExpertSquadMarketInstallFeedback outcome={marketInstallOutcome()} />
        </Show>
        <ExpertSquadMarketSearchFeedback failure={market.failure()} loading={market.loading()} onRetry={market.retry} />
        <Show when={market.loading() && !market.failure()}>
          <div class="mission-create-form__market-state" role="status" aria-live="polite">
            <Icon name="loading" size="compact" />
            <span>{t("mission_board.create.market_searching")}</span>
          </div>
        </Show>
        <Show when={market.items().length > 0}>
          <section class="mission-create-form__market" aria-labelledby="missionCreateMarketTitle">
            <header>
              <div>
                <strong id="missionCreateMarketTitle">{t("mission_board.create.market_title")}</strong>
                <small>{t("mission_board.create.market_intro")}</small>
              </div>
              <Icon name="config-skill-market" size="medium" />
            </header>
            <div class="mission-create-form__market-list">
              <For each={market.items()}>
                {(item) => (
                  <article class="mission-create-form__market-item" data-market-id={item.id}>
                    <div class="mission-create-form__market-copy">
                      <strong>{item.name || item.label}</strong>
                      <small>
                        {item.namespace}/{item.id} · {item.version}
                      </small>
                      <p>{expertSquadDescription(item) || item.label}</p>
                    </div>
                    <div class="mission-create-form__market-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        disabled={!props.canOpenMarketWebPage || Boolean(marketInstallingID())}
                        onClick={() => void openMarketExpertSquad(item)}
                      >
                        <Icon name="web-search" size="compact" />
                        {t("mission_board.create.market_open")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="accent"
                        disabled={submitting()}
                        aria-disabled={Boolean(marketInstallingID()) || undefined}
                        aria-busy={marketInstallingID() === item.id || undefined}
                        onClick={(event) => void installMarketExpertSquad(item, event.currentTarget)}
                      >
                        <Icon
                          name={marketInstallingID() === item.id ? "loading" : "config-expert-squad-install"}
                          size="compact"
                        />
                        {marketInstallingID() === item.id
                          ? t("expert_squad.installing")
                          : t("mission_board.create.market_install")}
                      </Button>
                    </div>
                  </article>
                )}
              </For>
            </div>
          </section>
        </Show>
        <Show when={error()}>
          {(failure) => (
            <Feedback
              ref={submitFeedback}
              tone="error"
              tabIndex={-1}
              data-ui="mission-create-submit-error"
              details={formatErrorDetails(failure().cause)}
            >
              {t(failure().mode === "manual" ? "mission_board.create.manual_failed" : "mission_board.create.ai_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={!error() && marketActionError()}>
          <div class="mission-create-form__error" role="alert" tabIndex={-1}>
            <Icon name="error-reason" size="compact" />
            <span>{marketActionError()}</span>
          </div>
        </Show>
      </form>
    </Dialog>
  )
}
