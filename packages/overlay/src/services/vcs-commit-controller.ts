import { batch, createEffect, createSignal, onCleanup, untrack } from "solid-js"
import type { VcsCommitData, VcsInfo } from "@opencorvus-ai/sdk"
import { activeSessionID, activeTaskID, boardStore } from "../store/board"
import { appStore } from "../store/app"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api-state"
import { commitVcsChanges, isVcsBranchChange, loadMeta, pushVcsBranch, streamVcsCommitMessage } from "./meta"

type Scope = { directory: string; authority: ApiAuthority; selectionEpoch: number }
type CommitInput = Required<VcsCommitData["body"]>
type Confirmation = Scope & Pick<CommitInput, "expectedBranch" | "stageAll">

export type VcsCommitAction = "commit" | "commitAndPush" | "push"

export type CommitOutcome =
  | { kind: "commit_failed"; error: unknown }
  | { kind: "committed" | "pushed"; commit: string }
  | { kind: "push_failed"; commit: string; error: unknown }

export function ownsCommitScope(scope: Scope, directory: string) {
  return isApiAuthorityCurrent(scope.authority) && scope.selectionEpoch === boardStore.selectEpoch &&
    scope.directory === directory.trim()
}

export async function executeVcsCommit(
  scope: Confirmation,
  message: string,
  push: boolean,
  current: () => boolean,
): Promise<CommitOutcome> {
  const { directory, authority, expectedBranch, stageAll } = scope
  const input: CommitInput = { message, expectedBranch, stageAll }
  let commit: string
  try {
    if (!current() || !ownsCommitScope(scope, directory)) throw new DOMException("Superseded", "AbortError")
    commit = (await commitVcsChanges(input, directory, authority)).commit
  } catch (error) {
    return { kind: "commit_failed", error }
  }
  if (!push || !current() || !ownsCommitScope(scope, directory)) return { kind: "committed", commit }
  try {
    await pushVcsBranch(directory, { expectedBranch }, authority)
    return { kind: "pushed", commit }
  } catch (error) {
    return { kind: "push_failed", commit, error }
  }
}

export function canSaveVcsStash(
  entries: readonly { untracked?: boolean }[] | undefined,
  includeUntracked: boolean,
): boolean {
  if (!entries?.length) return false
  return entries.some((entry) => includeUntracked || !entry.untracked)
}

export function createVcsCommitController(options: {
  directory: () => string
  blocked: () => boolean
  // The review drawer has a more specific staged/unstaged inventory.
  reviewScope?: () => "staged" | "all" | undefined
  reviewLoading?: () => boolean
  onActionStart?: () => void
  onCommitted?: () => void
}) {
  const directory = () => options.directory().trim()
  const observedInfo = () => appStore.connected && boardStore.vcsDirectory === directory() &&
    boardStore.metadataAuthorityRevision === captureApiAuthority().revision && !boardStore.vcsError
    ? boardStore.vcs as VcsInfo | null : null
  const info = () => !boardStore.vcsLoading ? observedInfo() : null
  const [confirmation, setConfirmation] = createSignal<Confirmation>()
  const [open, setOpen] = createSignal(false)
  const [message, setMessage] = createSignal("")
  const [draft, setDraft] = createSignal<string>()
  const [generationError, setGenerationError] = createSignal<Error>()
  const [result, setResult] = createSignal<CommitOutcome>()
  const [pushResult, setPushResult] = createSignal<{ ok: true } | { ok: false; error: unknown }>()
  const [pendingAction, setPendingAction] = createSignal<VcsCommitAction>()
  const busy = () => pendingAction() !== undefined
  let disposed = false
  let revision = 0
  let generation: AbortController | undefined
  let operation = 0
  const generating = () => draft() !== undefined
  const branchChanged = () => !!confirmation() && !!info() && confirmation()!.expectedBranch !== (info()!.branch ?? null)
  const current = (owner: Confirmation) => !disposed && confirmation() === owner && ownsCommitScope(owner, directory())
  const staticReady = () => open() && !!info()?.initialized && !!confirmation() && current(confirmation()!) &&
    !branchChanged() && !options.blocked()
  const ready = () => staticReady() && !busy()
  function scope() {
    if (options.reviewScope) return options.reviewScope()
    const vcs = info()
    if (!vcs?.dirty || !Number.isSafeInteger(vcs.staged) || vcs.staged < 0) return
    return vcs.staged > 0 ? "staged" : "all"
  }
  const scopeLoading = () => boardStore.vcsLoading || Boolean(options.reviewLoading?.())
  const scopeChanged = () => !!scope() && confirmation()?.stageAll !== (scope() === "all")
  const staticCanCommit = () => staticReady() && !!scope() && !scopeChanged() && !!message().trim()
  const canCommit = () => ready() && !!scope() && !scopeChanged() && !generating() && !!message().trim()

  function stop() {
    const previous = generation
    generation = undefined
    previous?.abort()
    setDraft(undefined)
  }
  function edit(value: string) {
    const wasEmpty = !message()
    revision++
    stop()
    if (wasEmpty && value && open() && !busy() && !branchChanged() && scope() && scopeChanged()) {
      confirm()
    }
    setMessage(value)
    setGenerationError(undefined)
  }
  function generate() {
    if (generating()) return stop()
    const owner = confirmation()
    if (!owner || !ready() || !scope() || scopeChanged()) return
    const controller = generation = new AbortController()
    const owns = () => generation === controller && current(owner)
    setDraft("")
    setGenerationError(undefined)
    const fail = (error: Error) => {
      if (!owns()) return
      generation = undefined
      setDraft(undefined)
      setGenerationError(error)
    }
    try {
      streamVcsCommitMessage({
        authority: owner.authority, signal: controller.signal,
        taskID: activeTaskID().trim() || undefined,
        sessionID: activeSessionID().trim() || undefined,
        onDelta(delta) { if (owns()) setDraft((text) => (text ?? "") + delta) },
        onDone(value) {
          if (!owns()) return
          generation = undefined
          edit(value)
        },
        onError: fail,
      })
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)))
    }
  }
  function confirm() {
    const vcs = info()
    if (disposed || !vcs || busy()) return
    stop()
    setConfirmation({
      directory: directory(), selectionEpoch: boardStore.selectEpoch, authority: captureApiAuthority(),
      expectedBranch: vcs.branch ?? null, stageAll: scope() === "all",
    })
    setGenerationError(undefined)
  }
  function close() {
    setOpen(false)
    stop()
  }
  function show(autoGenerate = false) {
    if (disposed || !info() || options.blocked() || busy()) return
    if (!message() || !confirmation()) confirm()
    setOpen(true)
    if (autoGenerate && !message()) generate()
  }
  function clearFeedback() {
    setResult(undefined)
    setPushResult(undefined)
    setGenerationError(undefined)
  }
  function reset() {
    operation++
    close()
    edit("")
    setConfirmation(undefined)
    clearFeedback()
    setPendingAction(undefined)
  }

  createEffect(() => {
    directory()
    boardStore.selectEpoch
    captureApiAuthority()
    appStore.connected
    untrack(reset)
  })
  createEffect(() => {
    const isOpen = open()
    const nextScope = scope()
    const isBusy = busy()
    const isGenerating = generating()
    const currentMessage = message()
    const changedBranch = branchChanged()
    const changedScope = scopeChanged()
    if (!isOpen || !nextScope || isBusy || isGenerating || currentMessage || changedBranch || !changedScope) return
    untrack(confirm)
  })
  createEffect(() => { if (branchChanged() || scopeChanged()) untrack(stop) })
  onCleanup(() => {
    disposed = true
    reset()
  })

  async function run(action: VcsCommitAction) {
    const owner = confirmation()
    if (disposed || !owner || (action === "push" ? !ready() || generating() : !canCommit())) return
    const id = ++operation
    const owns = () => !disposed && operation === id && current(owner)
    const submitted = revision
    setPendingAction(action)
    options.onActionStart?.()
    setResult(undefined)
    setPushResult(undefined)
    let syncScopeAfterCommit = false
    try {
      if (action === "push") {
        await pushVcsBranch(owner.directory, { expectedBranch: owner.expectedBranch }, owner.authority)
        if (owns()) setPushResult({ ok: true })
      } else {
        const outcome = await executeVcsCommit(owner, message().trim(), action === "commitAndPush", owns)
        if (!owns()) return
        batch(() => {
          setResult(outcome)
          if (outcome.kind !== "commit_failed") {
            if (revision === submitted) {
              edit("")
              syncScopeAfterCommit = true
            }
            options.onCommitted?.()
          }
        })
        if ("error" in outcome && isVcsBranchChange(outcome.error)) {
          await loadMeta(owner.directory, owner.authority).catch(() => undefined)
        }
      }
    } catch (error) {
      if (owns() && action === "push") {
        setPushResult({ ok: false, error })
        if (isVcsBranchChange(error)) await loadMeta(owner.directory, owner.authority).catch(() => undefined)
      } else if (owns()) throw error
    } finally {
      if (owns()) {
        setPendingAction(undefined)
        if (syncScopeAfterCommit && scope() && !message() && !branchChanged() && scopeChanged()) {
          confirm()
        }
      }
    }
  }
  return { info, observedInfo, confirmation, branchChanged, confirm, open, show, close, clearFeedback, message, draft, edit,
    generating, generate, stop, generationError, result, pushResult, staticReady, ready, staticCanCommit, canCommit, scope, scopeLoading, scopeChanged, busy, pendingAction, run }
}
