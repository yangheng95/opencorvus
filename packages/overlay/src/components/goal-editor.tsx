import { batch, createEffect, createMemo, createResource, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import { appStore } from "../store/app"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  createContinuousGoal,
  loadContinuousGoalState,
  listenContinuousGoalRefresh,
  updateContinuousGoal,
  type ContinuousGoal,
  type ContinuousGoalOwnerBoundary,
  goalEditorConflict,
  type ContinuousGoalTarget,
  type ContinuousGoalCreateInput,
  type ContinuousGoalUpdateInput,
} from "../services/continuous-goal"
import {
  captureComposerDraftRevision,
  clearComposerDraftRevision,
  reportDraftFailure,
  composerDraftText,
  composerQuotation,
} from "../services/composer-draft"
import { randomUUID } from "../utils/random-id"
import { createVisibilityInterval } from "../utils/visibility-interval"
import { continuousGoalReasonLabel } from "../utils/continuous-goal-presentation"
import {
  canSubmitContinuousGoal,
  parseContinuousGoalBudget,
  shouldConsumeGoalComposerDraft,
  validateContinuousGoalBudget,
} from "../utils/continuous-goal-submit"
import {
  REFRESH_MS,
  OBJECTIVE_MAX_LENGTH,
  type GoalCreationDraft,
  needsBudgetIncrease,
} from "./ContinuousGoalControl.model"
import {
  goalCreationDraftScope,
  reconcileGoalCreationDraft,
  updateGoalCreationDraft,
} from "./goal-editor-draft"

export interface ContinuousGoalControlProps {
  owner?: ContinuousGoalTarget
  ownerLabel?: string
  readOnly?: boolean
  compact?: boolean
  presentation?: "bar" | "hud"
  openRequest: number
  selectionEpoch?: number
  composerDraftKey?: string
  hasStagedAttachments?: boolean
}

export function createGoalEditor(props: ContinuousGoalControlProps) {
  const isHud = () => props.presentation === "hud"
  const formID = `continuous-goal-${createUniqueId()}`
  const source = createMemo(
    () => {
      const target = props.owner
      const authority = captureApiAuthority()
      if (!target || !appStore.connected) return undefined
      return {
        target,
        authority,
        key: JSON.stringify([authority.revision, props.selectionEpoch, target.kind, target.id, target.directory]),
      }
    },
    undefined,
    { equals: (a, b) => a?.key === b?.key },
  )
  type Source = NonNullable<ReturnType<typeof source>>
  let activeRead: { owner: Source; controller: AbortController } | undefined
  const [projection, { refetch }] = createResource(source, async (owner) => {
    const { target, authority } = owner
    activeRead?.controller.abort()
    const controller = new AbortController()
    activeRead = { owner, controller }
    const snapshot = await loadContinuousGoalState(target, authority, controller.signal)
    controller.signal.throwIfAborted()
    return { owner, value: snapshot.goal, ownerBoundary: snapshot.ownerBoundary }
  })
  onCleanup(() => activeRead?.controller.abort())
  createEffect(() => {
    const owner = source()
    if (activeRead && activeRead.owner !== owner) activeRead.controller.abort()
  })
  const goal = () => {
    if (projection.error) return undefined
    const current = projection()
    return current?.owner === source() ? current?.value : undefined
  }
  const ownerBoundary = (): ContinuousGoalOwnerBoundary | undefined => {
    if (projection.error) return undefined
    const current = projection()
    return current?.owner === source() ? current?.ownerBoundary : undefined
  }
  const [mode, setMode] = createSignal<"details" | "create" | "complete" | "about" | null>(null)
  const [guideReturn, setGuideReturn] = createSignal<"details" | "create" | "complete">()
  const [editing, setEditing] = createSignal<ContinuousGoal>()
  const [createDraft, setCreateDraft] = createSignal<GoalCreationDraft>()
  const [editedTokens, setEditedTokens] = createSignal("")
  const [editedTurns, setEditedTurns] = createSignal("")
  const [editedBudgetOptionsOpen, setEditedBudgetOptionsOpen] = createSignal(false)
  const creating = () => mode() === "create" || (mode() === "about" && guideReturn() === "create")
  const objective = () => creating() ? createDraft()?.objective ?? "" : editing()?.objective ?? ""
  const tokens = () => creating() ? createDraft()?.tokens ?? "" : editedTokens()
  const turns = () => creating() ? createDraft()?.turns ?? "" : editedTurns()
  const budgetOptionsOpen = () => creating() ? createDraft()?.budgetOptionsOpen ?? false : editedBudgetOptionsOpen()
  const updateCreateDraft = (fields: Partial<Pick<GoalCreationDraft, "objective" | "tokens" | "turns" | "budgetOptionsOpen">>) =>
    setCreateDraft((current) => updateGoalCreationDraft(current, fields))
  const setObjective = (value: string) => updateCreateDraft({ objective: value })
  const setTokens = (value: string) => creating() ? updateCreateDraft({ tokens: value }) : setEditedTokens(value)
  const setTurns = (value: string) => creating() ? updateCreateDraft({ turns: value }) : setEditedTurns(value)
  const setBudgetOptionsOpen = (value: boolean) => creating()
    ? updateCreateDraft({ budgetOptionsOpen: value })
    : setEditedBudgetOptionsOpen(value)
  const [reason, setReason] = createSignal("")
  const [resume, setResume] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [failure, setFailure] = createSignal<unknown>()
  const [validation, setValidation] = createSignal("")
  const objectiveError = () => {
    const value = validation()
    return value === "continuous_goal.validation.objective" || value === "continuous_goal.validation.objective_length"
      ? value
      : undefined
  }
  const completionInvalid = () => validation() === "continuous_goal.validation.reason"
  const [notice, setNotice] = createSignal("")
  let attempt: { key: string; requestID: string } | undefined
  let disposed = false
  const refs: {
    root?: HTMLElement
    dialog?: HTMLElement
    objectiveField?: HTMLTextAreaElement
    completionField?: HTMLTextAreaElement
    detailsObjective?: HTMLParagraphElement
    validationFeedback?: HTMLDivElement
    errorFeedback?: HTMLDivElement
    closeControl?: HTMLButtonElement
  } = {}
  let noticeState = ""
  const liveGoal = () => {
    const latest = goal()
    const reviewed = editing()
    if (latest && reviewed && latest.id === reviewed.id) return latest
    return reviewed ?? latest
  }
  const hasDirtyFormDraft = () => {
    const reviewed = editing()
    if (!reviewed) return false
    const baselineTokens = reviewed.tokenBudget === undefined ? "" : String(reviewed.tokenBudget)
    const baselineTurns = reviewed.turnBudget === undefined ? "" : String(reviewed.turnBudget)
    return editedTokens() !== baselineTokens || editedTurns() !== baselineTurns || resume() || reason().trim().length > 0
  }
  const currentReason = () => {
    const current = mode() ? liveGoal() : goal()
    return continuousGoalReasonLabel(current?.status, current?.reason)
  }
  const owns = (owner: Source) => !disposed && source() === owner && isApiAuthorityCurrent(owner.authority)
  const initialLoading = () => projection.state === "pending" || (
    !!source() && !projection.error && projection()?.owner !== source()
  )
  const editorConflict = createMemo(() => {
    if (creating() && !busy() && !projection.error && !initialLoading()) {
      const current = goal()
      if (current && current.status !== "complete") return { kind: "occupied" as const }
    }
    const reviewed = editing()
    if (reviewed && mode() && !creating() && !projection.error && !initialLoading()) {
      const conflict = goalEditorConflict(reviewed, goal())
      if (!conflict) return undefined
      if (conflict.kind === "revised" && !hasDirtyFormDraft()) return undefined
      return conflict
    }
  })
  const ownerCreateBlocked = () => mode() === "create" && Boolean(ownerBoundary())
  const staticDisabled = () => !!editorConflict() || !!props.readOnly || initialLoading() || !source() || !!projection.error || ownerCreateBlocked()
  const disabled = () => staticDisabled() || busy()
  const staticSubmitDisabled = () =>
    staticDisabled() ||
    !canSubmitContinuousGoal({
      mode: mode(),
      editing: editing(),
      objective: objective(),
      tokens: tokens(),
      turns: turns(),
      reason: reason(),
      resume: resume(),
    })
  const pendingComposerContext = () => !!props.hasStagedAttachments || !!composerQuotation(props.composerDraftKey)
  const hasForm = () => mode() !== "about" && !!props.owner

  onCleanup(() => {
    disposed = true
  })

  createEffect(
    on(
      source,
      () => {
        setMode(null)
        setGuideReturn(undefined)
        setEditing(undefined)
        setFailure(undefined)
        setValidation("")
        setNotice("")
        setBusy(false)
        attempt = undefined
        setCreateDraft(undefined)
      },
    ),
  )
  createEffect(() => {
    const current = source()
    if (!current) return
    let refreshPending = false
    const flushRefresh = () => {
      if (
        refreshPending &&
        !projection.loading &&
        document.visibilityState === "visible" &&
        refs.root?.parentElement?.getBoundingClientRect().height &&
        owns(current) &&
        !busy()
      ) {
        refreshPending = false
        void refetch()
      }
    }
    const refresh = () => {
      if (!owns(current)) return
      refreshPending = true
      flushRefresh()
    }
    // Let the current read settle before admitting one queued background read.
    // Replacing a slow first read repeatedly leaves the form waiting forever.
    createEffect(() => {
      const loading = projection.loading
      const mutating = busy()
      if (!loading && !mutating) flushRefresh()
    })
    const interval = createVisibilityInterval(refresh, REFRESH_MS, { onVisible: refresh })
    interval.start()
    let refreshQueued = false
    const stopRefresh = listenContinuousGoalRefresh(current.target, current.authority, () => {
      if (refreshQueued) return
      refreshQueued = true
      queueMicrotask(() => {
        refreshQueued = false
        refresh()
      })
    })
    window.addEventListener("focus", refresh)
    onCleanup(() => {
      refreshPending = false
      interval.dispose()
      stopRefresh()
      window.removeEventListener("focus", refresh)
    })
  })

  createEffect(() => {
    const current = goal()
    if (current && noticeState && `${current.id}:${current.status}` !== noticeState) setNotice("")
    if (!current || !mode() || creating() || busy()) return
    const reviewed = editing()
    if (!reviewed || reviewed.id !== current.id) return
    if (
      reviewed.revision === current.revision &&
      reviewed.status === current.status &&
      reviewed.tokensUsed === current.tokensUsed &&
      reviewed.turnsAccepted === current.turnsAccepted &&
      reviewed.updatedAt === current.updatedAt &&
      reviewed.reason === current.reason
    ) {
      return
    }
    if (hasDirtyFormDraft()) return
    setEditing(current)
    setEditedTokens(current.tokenBudget === undefined ? "" : String(current.tokenBudget))
    setEditedTurns(current.turnBudget === undefined ? "" : String(current.turnBudget))
  })

  function open(next: "details" | "create" | "complete" | "about") {
    if (props.readOnly && (next === "create" || next === "complete")) next = goal() ? "details" : "about"
    const focusOwner = document.activeElement
    const transfer = mode() !== null && mode() !== next && refs.dialog?.contains(focusOwner)
      ? { source: source(), epoch: props.selectionEpoch, authority: captureApiAuthority() }
      : undefined
    const returning = mode() === "about" && guideReturn() === next
    if (next === "about") {
      const previous = mode()
      setGuideReturn(hasForm() && previous && previous !== "about" ? previous : undefined)
    } else if (!returning) {
      const current = next === "complete" ? editing() : goal()
      if (next === "create") {
        const key = props.composerDraftKey
        const text = key ? composerDraftText(key) : ""
        const scope = goalCreationDraftScope({
          authorityRevision: captureApiAuthority().revision,
          selectionEpoch: props.selectionEpoch,
          sourceKey: source()?.key,
          composerDraftKey: key,
        })
        setEditing(undefined)
        setCreateDraft((draft) =>
          reconcileGoalCreationDraft({
            current: draft,
            scope,
            composerText: text,
            composerRevision: captureComposerDraftRevision(key),
          }),
        )
      } else {
        setEditing(current)
        setEditedTokens(current?.tokenBudget === undefined ? "" : String(current.tokenBudget))
        setEditedTurns(current?.turnBudget === undefined ? "" : String(current.turnBudget))
        setEditedBudgetOptionsOpen(current?.status !== "complete")
      }
      setReason("")
      setResume(false)
      setFailure(undefined)
      setValidation("")
      attempt = undefined
    }
    if (next !== "about") setGuideReturn(undefined)
    setMode(next)
    if (!transfer) return
    queueMicrotask(() => {
      if (
        disposed || mode() !== next || source() !== transfer.source ||
        props.selectionEpoch !== transfer.epoch || !isApiAuthorityCurrent(transfer.authority) || !refs.dialog?.isConnected
      ) return
      const active = document.activeElement
      if (active !== document.body && active !== focusOwner) return
      const target = next === "create" ? refs.objectiveField
        : next === "complete" ? refs.completionField
          : next === "details" ? refs.detailsObjective : refs.closeControl
      if (
        !target?.isConnected || !refs.dialog.contains(target) || !target.getClientRects().length ||
        target.closest('[hidden], [inert], [aria-hidden="true"]') || target.matches(':disabled, [aria-disabled="true"]')
      ) return
      target.focus()
    })
  }
  let handledOpenRequest = props.openRequest
  createEffect(() => {
    const request = props.openRequest
    if (request === handledOpenRequest || initialLoading()) return
    handledOpenRequest = request
    if (busy()) return
    open((isHud() && projection.error) || (goal() && goal()!.status !== "complete") ? "details" : "create")
  })
  function requestID(input: unknown) {
    const key = JSON.stringify([source()?.key, input])
    if (attempt?.key !== key) attempt = { key, requestID: randomUUID() }
    return attempt!.requestID
  }
  async function mutate(
    input: Omit<ContinuousGoalCreateInput, "requestID"> | Omit<ContinuousGoalUpdateInput, "requestID">,
    options?: { keepOpen?: boolean },
  ) {
    const current = source()
    if (!current || busy() || props.readOnly) return
    let committed = false
    setBusy(true)
    setFailure(undefined)
    setValidation("")
    setNotice("")
    try {
      const body = { ...input, requestID: requestID(input) }
      const draft = "objective" in body ? createDraft() : undefined
      const saved =
        "goalID" in body
          ? await updateContinuousGoal(current.target, body, current.authority)
          : await createContinuousGoal(current.target, body, current.authority)
      if (!owns(current) || (draft && draft !== createDraft())) return
      if (
        "objective" in body &&
        draft?.revision &&
        shouldConsumeGoalComposerDraft({
          submittedObjective: body.objective,
          capturedDraftText: draft.revision.entry.text,
          hasPendingContext: pendingComposerContext(),
        })
      ) {
        void clearComposerDraftRevision(draft.revision).catch(reportDraftFailure)
      }
      committed = true
      attempt = undefined
      if (options?.keepOpen) {
        setEditing(saved)
        setResume(false)
      }
      noticeState = `${saved.id}:${saved.status}`
      setNotice(`continuous_goal.saved.${saved.status}`)
      await refetch()
    } catch (error) {
      if (!owns(current)) return
      setFailure(error)
      queueMicrotask(() => {
        window.requestAnimationFrame(() => {
          const feedback = refs.errorFeedback
          if (disposed || !owns(current) || !feedback?.isConnected || !refs.dialog?.contains(feedback)) return
          feedback.scrollIntoView({ block: "nearest" })
          feedback.focus({ preventScroll: true })
        })
      })
      void refetch()
    } finally {
      if (owns(current)) {
        // The dialog needs an enabled opener when it restores focus after readback.
        batch(() => {
          setBusy(false)
          if (!committed) return
          if ("objective" in input) setCreateDraft(undefined)
          if (!options?.keepOpen) setMode(null)
        })
      }
    }
  }
  function changeStatus(status: "active" | "paused", options?: { keepOpen?: boolean }) {
    const current = options?.keepOpen ? liveGoal() : goal()
    if (!current || disabled()) return
    if (status === "active" && (current.status === "budget_limited" || needsBudgetIncrease(current))) {
      if (mode() !== "details") open("details")
      setResume(true)
      setEditedBudgetOptionsOpen(true)
      return
    }
    void mutate(
      {
        goalID: current.id,
        expectedRevision: current.revision,
        status,
        reason: status === "active" ? "user_resumed" : "user_paused",
      },
      options,
    )
  }
  function budget(value: string, previous?: number): number | undefined {
    const issue = validateContinuousGoalBudget({ raw: value, previous })
    if (issue) {
      setBudgetOptionsOpen(true)
      throw new Error(issue)
    }
    return parseContinuousGoalBudget(value)
  }
  function save() {
    if (disabled()) return
    try {
      const existing = editing()
      if (mode() === "complete") {
        if (!existing || !reason().trim()) throw new Error("continuous_goal.validation.reason")
        void mutate({
          goalID: existing.id,
          expectedRevision: existing.revision,
          status: "complete",
          reason: reason().trim(),
        })
        return
      }
      const tokenBudget = budget(tokens(), existing?.tokenBudget)
      const turnBudget = budget(turns(), existing?.turnBudget)
      if (!existing) {
        const value = objective().trim()
        if (!value) throw new Error("continuous_goal.validation.objective")
        if (value.length > OBJECTIVE_MAX_LENGTH) throw new Error("continuous_goal.validation.objective_length")
        const input = {
          objective: value,
          ...(tokenBudget !== undefined ? { tokenBudget } : {}),
          ...(turnBudget !== undefined ? { turnBudget } : {}),
        }
        void mutate(input)
        return
      }
      const status =
        resume()
          ? "active"
          : existing.status === "budget_limited"
            ? "paused"
            : existing.status
      if (
        status === "active" &&
        ((tokenBudget !== undefined && tokenBudget <= (existing.tokensUsed)) ||
          (turnBudget !== undefined && turnBudget <= (existing.turnsAccepted)))
      ) {
        setBudgetOptionsOpen(true)
        throw new Error("continuous_goal.validation.remaining")
      }
      void mutate({
        goalID: existing.id,
        expectedRevision: existing.revision,
        status,
        reason:
          status === existing.status && (status === "paused" || status === "blocked")
            ? existing.reason
            : status === "paused"
              ? "user_paused"
              : resume() ? "budget_updated_and_resumed" : "budget_updated",
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
        ...(turnBudget !== undefined ? { turnBudget } : {}),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failedMode = mode()
      setValidation(message)
      queueMicrotask(() => {
        const target = objectiveError() ? refs.objectiveField : completionInvalid() ? refs.completionField : refs.validationFeedback
        if (disposed || mode() !== failedMode || validation() !== message ||
          !target?.isConnected || !refs.dialog?.contains(target)) return
        target.focus()
      })
    }
  }
  const error = () => projection.error ?? failure()
  const saveFailed = () => !projection.error && !!failure()
  const canReviewCurrentRevision = () =>
    error() instanceof ApiError &&
    (error() as ApiError).body &&
    ((error() as ApiError).body as { data?: { code?: string } }).data?.code === "revision_conflict" &&
    editing()?.id === goal()?.id &&
    goal()?.status !== "complete"

  function reviewCurrentRevision() {
    if (creating() || editorConflict()?.kind === "replaced" || goal()?.status === "complete") {
      open("details")
      return
    }
    setEditing(goal()!)
    setFailure(undefined)
    attempt = undefined
  }

  function retryProjection(options?: { reopenHud?: boolean }) {
    const current = source()
    if (!current || busy() || projection.loading) return
    void Promise.resolve(refetch()).then(() => {
      if (!options?.reopenHud || !owns(current)) return
      if (!projection.error && mode() === "details") {
        open(goal() ? "details" : "create")
      }
    })
  }

  const clearFailure = () => setFailure(undefined)

  return {
    refs, reviewCurrentRevision, retryProjection, isHud, formID, source, projection, goal, ownerBoundary, ownerCreateBlocked, liveGoal, mode, setMode, guideReturn,
    setGuideReturn, editing, objective, tokens, turns, budgetOptionsOpen, setObjective, setTokens, setTurns,
    setBudgetOptionsOpen, reason, setReason, resume, setResume, busy, validation, setValidation, objectiveError,
    completionInvalid, notice, currentReason, initialLoading, editorConflict, staticDisabled, disabled, staticSubmitDisabled, pendingComposerContext,
    hasForm, open, changeStatus, save, error, saveFailed, canReviewCurrentRevision, clearFailure,
  }
}
