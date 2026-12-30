import { createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import { createSessionChangeGroups } from "./session-change-groups"
import { loadVcsStatus } from "../services/meta"
import { boardStore } from "../store/board"
import { loadVcsBranches, type VcsBranch } from "../services/meta"
import { formatErrorDetails } from "../utils/error-details"
import { settleGitDiffScopes, type GitScopeDiffFailure } from "../utils/git-review-partial"
import {
  loadVcsDiffChangeGroups, vcsDiffToChangeGroups, type ChangeGroup, type GitScope, type VcsDiffMode,
} from "../services/diff"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { hasOlderConversationHistory } from "../services/conversation"
import { projectDirectoryKey } from "../utils/project-directory"
import { setActiveReviewTabBadge } from "../services/review-focus"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { isKnownUninitializedGitWorkspace, resolveChangesPanelBodyState } from "../utils/changes-panel-state"
import { t } from "../utils/i18n"

export type ReviewScopeMode = "session" | "git" | "branch"

function vcsPrerequisiteMessage(error: unknown): string | undefined {
  if (!(error instanceof ApiError) || error.status !== 412 || !error.body || typeof error.body !== "object") {
    return undefined
  }
  const body = error.body as { name?: unknown; data?: { reason?: unknown; message?: unknown } }
  if (body.name !== "VcsPrerequisiteError") return undefined
  const reason = body.data?.reason
  if (reason === "not_git") return t("diff.vcs.not_git")
  if (reason === "unborn_head") return t("diff.vcs.unborn_head")
  if (reason === "origin_head_missing" || reason === "merge_base_missing") return t("diff.vcs.no_branch_base")
  return typeof body.data?.message === "string" && body.data.message.trim() ? body.data.message : t("diff.load_failed")
}

export function reviewRefreshState(
  expected: string, current: string | false, received: string | undefined, loading: boolean, failed: boolean,
) {
  if (current !== expected || failed) return "retired"
  if (loading) return "pending"
  return received === expected ? "accepted" : "retired"
}

export const VCS_MUTATION_ECHO_WINDOW_MS = 450
export const VCS_SSE_COALESCE_MS = 120

export function createVcsRefreshGate(options: {
  isMutating: () => boolean
  onRefresh: () => void
  now?: () => number
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  cancel?: (handle: ReturnType<typeof setTimeout>) => void
  echoWindowMs?: number
  coalesceMs?: number
}) {
  const now = options.now ?? (() => Date.now())
  const schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs))
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle))
  const echoWindowMs = options.echoWindowMs ?? VCS_MUTATION_ECHO_WINDOW_MS
  const coalesceMs = options.coalesceMs ?? VCS_SSE_COALESCE_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastMutationRefreshAt = -Infinity

  const clearPending = () => {
    if (timer !== undefined) {
      cancel(timer)
      timer = undefined
    }
  }

  return {
    notifySseEvent() {
      if (options.isMutating()) return
      if (now() - lastMutationRefreshAt < echoWindowMs) return
      if (timer !== undefined) return
      timer = schedule(() => {
        timer = undefined
        if (options.isMutating()) return
        if (now() - lastMutationRefreshAt < echoWindowMs) return
        options.onRefresh()
      }, coalesceMs)
    },
    refreshAfterMutation() {
      clearPending()
      lastMutationRefreshAt = now()
      options.onRefresh()
    },
    dispose() {
      clearPending()
    },
  }
}

export function createChangesRead(context: {
  panelActive: () => boolean
  projectDirectory: () => string
  scopeMode: () => ReviewScopeMode
  historyRevision: () => string | false | undefined
  userPickedScope: () => boolean
  setScopeMode: (mode: ReviewScopeMode) => void
  disposed: () => boolean
  isMutating?: () => boolean
}) {
  const { panelActive, projectDirectory, scopeMode, historyRevision, userPickedScope, setScopeMode } = context
  const [vcsRefreshToken, setVcsRefreshToken] = createSignal(0)
  const refreshGate = createVcsRefreshGate({
    isMutating: () => context.isMutating?.() ?? false,
    onRefresh: () => setVcsRefreshToken((value) => value + 1),
  })
  const [branches, setBranches] = createSignal<VcsBranch[]>([])
  const [branchesLoading, setBranchesLoading] = createSignal(false)
  const [branchesError, setBranchesError] = createSignal<{ details: string } | null>(null)
  let branchAbortController: AbortController | undefined
  let vcsAbortController: AbortController | undefined
  function cancelReads() {
    refreshGate.dispose()
    branchAbortController?.abort()
    branchAbortController = undefined
    vcsAbortController?.abort()
    vcsAbortController = undefined
  }
  function resetBranches() {
    setBranches([])
    setBranchesLoading(false)
    setBranchesError(null)
  }

  createEffect(() => {
    if (!panelActive() || scopeMode() === "session" || historyRevision()) return
    const project = projectDirectoryKey(projectDirectory())
    if (!project) return
    // A hidden tab has no request key. Reactivation reads one fresh snapshot
    // regardless of the number of events emitted while it was hidden.
    const stop = subscribeWorkLedgerChanges((event) => {
      if (event.type !== "work-ledger.file-changed" &&
          !(event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated")) return
      if (event.directory && projectDirectoryKey(event.directory) !== project) return
      refreshGate.notifySseEvent()
    })
    onCleanup(() => {
      refreshGate.dispose()
      stop()
    })
  })

  const { requestKey: sessionRequestKey, resolved: resolvedGroups, refetch: refetchSession, visible } =
    createSessionChangeGroups(() => panelActive() && scopeMode() === "session")

  const knownNotGit = createMemo(() => {
    const mode = scopeMode()
    if (!panelActive() || mode === "session" || historyRevision()) return false
    return isKnownUninitializedGitWorkspace(
      projectDirectory(),
      boardStore.vcsDirectory,
      boardStore.vcs as { initialized?: boolean } | null,
    )
  })

  const vcsScopeKey = createMemo(() => {
    const mode = scopeMode()
    if (!panelActive() || mode === "session" || historyRevision() || knownNotGit()) return false
    const directory = projectDirectory()
    if (!directory) return false
    return JSON.stringify([captureApiAuthority().revision, boardStore.selectEpoch, directory, mode])
  })

  const vcsRequestKey = createMemo(() => {
    const scopeKey = vcsScopeKey()
    if (!scopeKey) return false
    return JSON.stringify([scopeKey, vcsRefreshToken()])
  })

  const [resolvedVcsGroups, { refetch: refetchVcs }] = createResource(vcsRequestKey, async (key) => {
    const scopeKey = vcsScopeKey()
    const mode = scopeMode() as VcsDiffMode
    const directory = projectDirectory()
    const authority = captureApiAuthority()
    vcsAbortController?.abort()
    const controller = new AbortController()
    vcsAbortController = controller
    try {
      if (mode !== "git") {
        return {
          key,
          scopeKey,
          groups: await loadVcsDiffChangeGroups({ directory, mode, authority, signal: controller.signal }),
          status: [],
          scopeErrors: [] as GitScopeDiffFailure[],
          failedScopes: new Set<GitScope>() as ReadonlySet<GitScope>,
        }
      }
      const status = await loadVcsStatus(directory, controller.signal, authority)
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) {
        return {
          key,
          scopeKey,
          groups: [],
          status: [],
          scopeErrors: [] as GitScopeDiffFailure[],
          failedScopes: new Set<GitScope>() as ReadonlySet<GitScope>,
        }
      }
      const workingTreePresentPaths = new Set(
        status
          .filter((entry) => entry.entryIdentity !== "absent")
          .map((entry) => entry.path),
      )
      const scopes = (["staged", "unstaged"] as const).map((scope) => ({
        scope,
        selected: new Map(status.filter((entry) => entry[scope]).map((entry) => [entry.path, entry])),
      }))
      const outcomes = await Promise.allSettled(
        scopes.map(async ({ scope, selected }) => {
          if (!selected.size) return vcsDiffToChangeGroups([], scope, directory, workingTreePresentPaths)
          return loadVcsDiffChangeGroups({
            directory,
            mode: scope,
            authority,
            signal: controller.signal,
            workingTreePresentPaths,
          })
        }),
      )
      const settled = settleGitDiffScopes({
        directory,
        status,
        results: scopes.map((item, index) => ({ ...item, outcome: outcomes[index]! })),
      })
      return { key, scopeKey, ...settled, status }
    } finally {
      if (vcsAbortController === controller) vcsAbortController = undefined
    }
  })

  const groups = createMemo<ChangeGroup[]>(() => {
    if (!panelActive()) return []
    if (scopeMode() === "session") return visible()
    const resolved = resolvedVcsGroups.error ? undefined : resolvedVcsGroups.latest
    return resolved?.scopeKey === vcsScopeKey() ? resolved.groups : []
  })

  const vcsScopeErrors = createMemo<GitScopeDiffFailure[]>(() => {
    if (!panelActive() || scopeMode() !== "git" || historyRevision() || resolvedVcsGroups.error) return []
    const resolved = resolvedVcsGroups.latest
    return resolved?.scopeKey === vcsScopeKey() ? resolved.scopeErrors : []
  })

  const failedGitScopes = createMemo<ReadonlySet<GitScope>>(() => {
    if (!panelActive() || scopeMode() !== "git" || historyRevision() || resolvedVcsGroups.error) return new Set()
    const resolved = resolvedVcsGroups.latest
    return resolved?.scopeKey === vcsScopeKey() ? resolved.failedScopes : new Set()
  })

  const currentVcsStatus = createMemo(() => {
    if (scopeMode() !== "git" || resolvedVcsGroups.loading || resolvedVcsGroups.error) return undefined
    const resolved = resolvedVcsGroups.latest
    return resolved?.scopeKey === vcsScopeKey() ? resolved.status : undefined
  })

  createEffect(() => {
    const mode = scopeMode()
    if (mode === "session") {
      setActiveReviewTabBadge(undefined)
      return
    }
    if (!panelActive()) return
    const directory = projectDirectory()
    const scopeKey = vcsScopeKey()
    if (!directory || !scopeKey) {
      setActiveReviewTabBadge(undefined)
      return
    }
    const resolved = resolvedVcsGroups.error ? undefined : resolvedVcsGroups.latest
    const count =
      resolved && resolved.scopeKey === scopeKey
        ? new Set(resolved.groups.flatMap((group) => group.changes.map((change) => change.file))).size
        : 0
    setActiveReviewTabBadge({
      authorityRevision: captureApiAuthority().revision,
      selectEpoch: boardStore.selectEpoch,
      directory,
      scope: mode,
      count,
    })
  })
  const isLoading = () =>
    panelActive() && !historyRevision() && (scopeMode() === "session" ? resolvedGroups.loading : resolvedVcsGroups.loading)

  const currentError = () =>
    panelActive() && !historyRevision() ? (scopeMode() === "session" ? resolvedGroups.error : resolvedVcsGroups.error) : undefined

  const prerequisiteNotice = () => {
    if (scopeMode() === "session") return undefined
    if (knownNotGit()) return t("diff.vcs.not_git")
    return vcsPrerequisiteMessage(currentError())
  }

  const bodyState = () => historyRevision() ? "history" :
    resolveChangesPanelBodyState({
      loading: isLoading(),
      hasError: Boolean(currentError()),
      hasPrerequisite: Boolean(prerequisiteNotice()),
      groupCount: groups().length,
    })

  const emptyMessage = () => {
    if (scopeMode() === "git") {
      return t(projectDirectory() ? "diff.vcs.clean" : "files.select_target")
    }
    if (scopeMode() === "branch") {
      return t(projectDirectory() ? "diff.vcs.branch_clean" : "files.select_target")
    }
    return t(!boardStore.selectedSource ? "files.select_target" : hasOlderConversationHistory() ? "files.none_loaded" : "files.none")
  }

  async function fetchBranches(): Promise<void> {
    const dir = projectDirectory()
    if (!dir) return
    branchAbortController?.abort()
    const controller = new AbortController()
    const authority = captureApiAuthority()
    branchAbortController = controller
    const owns = () =>
      !context.disposed() &&
      !controller.signal.aborted &&
      branchAbortController === controller &&
      isApiAuthorityCurrent(authority) &&
      projectDirectory() === dir
    setBranchesLoading(true)
    setBranchesError(null)
    try {
      const list = await loadVcsBranches(dir, authority, controller.signal)
      if (!owns()) return
      setBranches(list)
    } catch (error) {
      if (!owns()) return
      setBranchesError({ details: formatErrorDetails(error) })
    } finally {
      if (!context.disposed() && branchAbortController === controller) {
        setBranchesLoading(false)
      }
    }
  }

  const canCommitGitChanges = createMemo(() => {
    if (scopeMode() !== "git" || !projectDirectory()) return false
    return groups().some(
      (group) => group.changes.length > 0 && (!group.gitScope || !failedGitScopes().has(group.gitScope)),
    )
  })

  // When opening Review on a conversation with no edits yet in a dirty Git repo,
  // automatically present live Git working-tree changes unless the user explicitly chose a scope.
  createEffect(() => {
    if (!panelActive() || userPickedScope() || scopeMode() !== "session") return
    if (boardStore.taskSwitching || boardStore.loading) return
    const selected = boardStore.selectedSource
    if (selected) {
      const board = boardStore.board
      const matchesBoard =
        selected.kind === "session"
          ? board?.kind === "session" && board.sessionID === selected.id
          : board?.task?.id === selected.id
      if (!matchesBoard) return
    }
    const requestKey = sessionRequestKey()
    if (!requestKey || resolvedGroups.loading || resolvedGroups.latest?.key !== requestKey) return
    if (groups().length > 0) return
    const dir = projectDirectory()
    if (!dir || boardStore.vcsDirectory !== dir) return
    const vcs = boardStore.vcs as { initialized?: boolean; dirty?: boolean } | null
    if (vcs?.initialized && vcs.dirty) {
      setScopeMode("git")
    }
  })

  return {
    vcsRefreshToken, setVcsRefreshToken, refreshVcsAfterMutation: refreshGate.refreshAfterMutation, branches, branchesLoading, branchesError, cancelReads, resetBranches,
    refetchSession, refetchVcs, resolvedVcsGroups, groups, vcsScopeErrors, failedGitScopes, currentVcsStatus,
    isLoading, currentError, prerequisiteNotice, bodyState, emptyMessage, fetchBranches, canCommitGitChanges,
    vcsRequestKey,
  }
}
