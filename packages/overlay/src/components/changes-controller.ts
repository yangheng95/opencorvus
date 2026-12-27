import { untrack, createEffect, createMemo, createResource, createSignal, on, onCleanup } from "solid-js"
import { createSessionChangeGroups } from "./session-change-groups"
import { type GitMutation } from "./GitDrawers"
import { showAppDialog } from "../services/app-dialog"
import { stageVcs, unstageVcs, discardVcs, loadVcsStatus } from "../services/meta"
import type { GitReviewActions } from "../services/diff"
import { boardStore, selectedTaskDirectory } from "../store/board"
import { loadVcsBranches, switchVcsBranch, type VcsBranch } from "../services/meta"
import { createVcsCommitController, ownsCommitScope } from "../services/vcs-commit-controller"
import { formatErrorDetails } from "../utils/error-details"
import { conflictStageRequest } from "../utils/git-review"
import { settleGitDiffScopes, type GitScopeDiffFailure } from "../utils/git-review-partial"
import {
  loadVcsDiffChangeGroups, vcsDiffToChangeGroups, type ChangeGroup, type GitScope, type VcsDiffMode,
} from "../services/diff"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { hasOlderConversationHistory } from "../services/conversation"
import { projectDirectoryKey } from "../utils/project-directory"
import { activeProjectDirectory } from "../services/project-directory"
import {
  cancelReviewFocus, pendingReviewFocus, reviewFocusSessionScopeKey, reviewPanelSessionRequestID,
  setActiveReviewTabBadge,
} from "../services/review-focus"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { resolveChangesPanelBodyState } from "../utils/changes-panel-state"
import { t, type LocalizedFeedback } from "../utils/i18n"

export type ReviewScopeMode = "session" | "git" | "branch"

export interface ChangesPanelProps {
  /** Whether the file changes surface is visible enough to run broad card-tree projections. */
  active?: () => boolean
}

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

// Review navigation can replace a panel while a write is still awaiting its receipt.
const [mutations, setMutations] = createSignal(new Map<string, "write" | "switch">())

export function createChangesController(props: ChangesPanelProps) {
  const panelActive = () => props.active?.() ?? true
  const [scopeMode, setScopeMode] = createSignal<ReviewScopeMode>("session")
  const [selectedCommit, setSelectedCommit] = createSignal<string>()
  const historyRevision = () => scopeMode() === "git" && selectedCommit()
  const [userPickedScope, setUserPickedScope] = createSignal(false)
  const [vcsRefreshToken, setVcsRefreshToken] = createSignal(0)
  const [branchName, setBranchName] = createSignal("")
  const [branches, setBranches] = createSignal<VcsBranch[]>([])
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false)
  const [branchesLoading, setBranchesLoading] = createSignal(false)
  const [branchesError, setBranchesError] = createSignal<{ details: string } | null>(null)
  const [branchFeedback, setBranchFeedback] = createSignal<{
    tone: "success" | "error"
    message: LocalizedFeedback
    details?: string
  } | null>(null)
  let branchAbortController: AbortController | undefined
  let vcsAbortController: AbortController | undefined
  let commitFocusFrame = 0
  let commitToggleButton: HTMLButtonElement | undefined
  let commitInput: HTMLTextAreaElement | undefined
  let commitDrawerOwnedFocus = false
  let disposed = false
  const scheduleCommitFocus = (callback: () => void) => {
    if (commitFocusFrame) window.cancelAnimationFrame(commitFocusFrame)
    commitFocusFrame = window.requestAnimationFrame(() => {
      commitFocusFrame = 0
      if (!disposed) callback()
    })
  }
  onCleanup(() => {
    disposed = true
    if (commitFocusFrame) {
      window.cancelAnimationFrame(commitFocusFrame)
      commitFocusFrame = 0
    }
    branchAbortController?.abort()
    branchAbortController = undefined
    vcsAbortController?.abort()
    vcsAbortController = undefined
    setActiveReviewTabBadge(undefined)
  })

  const selectScope = (next: ReviewScopeMode) => {
    if (next !== "session") cancelReviewFocus()
    setSelectedCommit(undefined)
    if (next !== "git") git.close()
    setUserPickedScope(true)
    setScopeMode(next)
  }

  const projectDirectory = createMemo(
    () => (boardStore.selectedSource?.directory?.trim() || selectedTaskDirectory().trim() || activeProjectDirectory().trim()),
  )

  const mutationKey = () => JSON.stringify([captureApiAuthority().revision, projectDirectoryKey(projectDirectory())])
  const mutation = () => mutations().get(mutationKey())
  const switchingBranch = () => mutation() === "switch"
  function beginMutation(kind: "write" | "switch") {
    const key = mutationKey()
    setMutations(current => new Map(current).set(key, kind))
    return () => setMutations(current => {
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }

  const sessionScopeKey = createMemo(() => reviewFocusSessionScopeKey(boardStore.selectedSource, projectDirectory()))

  // Reset manual scope override when switching to a different conversation/project.
  createEffect(() => {
    const ownerScope = sessionScopeKey()
    void captureApiAuthority().revision
    void boardStore.selectEpoch
    const pending = untrack(pendingReviewFocus)
    if (pending && pending.target.taskID !== ownerScope) cancelReviewFocus(pending.id)
    branchAbortController?.abort()
    branchAbortController = undefined
    vcsAbortController?.abort()
    vcsAbortController = undefined
    setBranchMenuOpen(false)
    setBranches([])
    setBranchName("")
    setBranchesLoading(false)
    setBranchesError(null)
    setBranchFeedback(null)
    setUserPickedScope(false)
    setSelectedCommit(undefined)
    setScopeMode("session")
  })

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
      setVcsRefreshToken((value) => value + 1)
    })
    onCleanup(stop)
  })

  const { requestKey: sessionRequestKey, resolved: resolvedGroups, refetch: refetchSession, visible } =
    createSessionChangeGroups(() => panelActive() && scopeMode() === "session")

  const vcsScopeKey = createMemo(() => {
    const mode = scopeMode()
    if (!panelActive() || mode === "session" || historyRevision()) return false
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
      const scopes = (["staged", "unstaged"] as const).map((scope) => ({
        scope,
        selected: new Map(status.filter((entry) => entry[scope]).map((entry) => [entry.path, entry])),
      }))
      const outcomes = await Promise.allSettled(
        scopes.map(async ({ scope, selected }) => {
          if (!selected.size) return vcsDiffToChangeGroups([], scope, directory)
          return loadVcsDiffChangeGroups({ directory, mode: scope, authority, signal: controller.signal })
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

  const git = createVcsCommitController({
    directory: projectDirectory,
    blocked: () => Boolean(mutation()),
    reviewScope: () => {
      const data = resolvedVcsGroups.error || resolvedVcsGroups.loading ? undefined : resolvedVcsGroups()
      if (!data || data.key !== vcsRequestKey() || !data.status.length || data.status.some(item => item.conflicted)) return
      if (data.status.some(item => item.staged)) return data.failedScopes.has("staged") ? undefined : "staged"
      return data.failedScopes.has("unstaged") ? undefined : "all"
    },
    onActionStart: () => {
      commitDrawerOwnedFocus = Boolean(
        commitInput?.closest('[data-ui="changes-commit-drawer"]')?.contains(document.activeElement),
      )
      setBranchFeedback(null)
    },
    onCommitted: () => {
      setVcsRefreshToken(value => value + 1)
      if (!commitDrawerOwnedFocus) return
      commitDrawerOwnedFocus = false
      scheduleCommitFocus(() => {
        const active = document.activeElement
        if (active && active !== document.body && active.isConnected && !active.matches(":disabled")) return
        if (git.open() && commitInput?.isConnected && !commitInput.disabled) {
          commitInput.focus({ preventScroll: true })
          return
        }
        if (commitToggleButton?.isConnected && !commitToggleButton.disabled) {
          commitToggleButton.focus({ preventScroll: true })
        }
      })
    },
  })
  const clearStaleCommitFeedback = () => {
    git.clearFeedback()
    if (git.open() && !git.scope() && !git.message() && !git.generating()) {
      git.close()
    }
  }
  const busy = () => Boolean(mutation()) || git.busy()
  const runGit: GitMutation = async (write, confirm) => {
    const directory = projectDirectory()
    const owner = { directory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
    if (!directory || busy()) return false
    const owns = () => !disposed && ownsCommitScope(owner, projectDirectory())
    if (confirm) {
      const result = await showAppDialog({
        title: confirm.label, message: confirm.message, kind: "warning", cancel: true,
        okLabel: confirm.label, openingGuard: owns,
        returnFocusTarget: () => (owns() && confirm.opener?.isConnected ? confirm.opener : null),
      })
      if (!result.confirmed || !owns() || busy()) return false
    }
    const finish = beginMutation("write")
    setBranchFeedback(null)
    try {
      git.stop()
      clearStaleCommitFeedback()
      await write(directory)
      return owns()
    } catch (error) {
      if (owns()) {
        const conflict = error instanceof ApiError && error.status === 409
          ? error.body as { name?: string; data?: { reason?: string; target?: string } } : undefined
        const prereq = error instanceof ApiError && error.status === 412 && error.body && typeof error.body === "object"
          ? error.body as { name?: string; data?: { reason?: string } } : undefined
        if (conflict?.name === "VcsReviewConflictError") {
          setBranchFeedback({ tone: "error", message: { key: conflict.data?.reason === "stash_changed"
            ? "git_review.stash_changed" : "git_review.file_changed" }, details: conflict.data?.target })
        } else if (prereq?.name === "VcsPrerequisiteError" && prereq.data?.reason === "nothing_to_commit") {
          setBranchFeedback({ tone: "error", message: { key: "git_review.nothing_to_stash" } })
        } else if (prereq?.name === "VcsPrerequisiteError" && prereq.data?.reason === "invalid_branch") {
          setBranchFeedback({ tone: "error", message: { key: "git_review.invalid_branch" } })
        } else setBranchFeedback({ tone: "error", message: { key: "git_review.failed" }, details: formatErrorDetails(error) })
      }
      return false
    } finally {
      finish()
      if (owns()) {
        setVcsRefreshToken(value => value + 1)
      }
    }
  }
  let pendingIndexFocus:
    | {
        kind: "index" | "discard"
        host: HTMLElement
        isBulk: boolean
        targetPath?: string
        rowIndex?: number
        targetScope: "staged" | "unstaged"
        sourceScope: "staged" | "unstaged"
        baselineGroups: ReturnType<typeof resolvedVcsGroups>
        owner: { directory: string; authority: ReturnType<typeof captureApiAuthority>; selectionEpoch: number }
      }
    | undefined

  createEffect(() => {
    const loadingVcs = resolvedVcsGroups.loading
    if (!pendingIndexFocus || loadingVcs || resolvedVcsGroups.error || busy()) return
    const nextGroups = resolvedVcsGroups.latest
    if (nextGroups === pendingIndexFocus.baselineGroups) return
    const pending = pendingIndexFocus
    pendingIndexFocus = undefined
    requestAnimationFrame(() => {
      if (disposed || !ownsCommitScope(pending.owner, projectDirectory())) return
      const active = document.activeElement
      const lostFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected ||
        active.matches(":disabled")
      if (!lostFocus) return
      const focusUsable = (el: HTMLElement | null | undefined): boolean => {
        if (
          el?.isConnected &&
          !el.matches(":disabled") &&
          el.getClientRects().length > 0 &&
          !el.closest('[hidden], [inert], [aria-hidden="true"]')
        ) {
          el.focus({ preventScroll: true })
          return document.activeElement === el
        }
        return false
      }
      const { kind, host, isBulk, targetPath, rowIndex, targetScope, sourceScope } = pending
      if (kind === "discard") {
        const discardButtons = Array.from(host.querySelectorAll<HTMLElement>('[data-ui="git-discard-file"]:not(:disabled)'))
        if (discardButtons.length > 0) {
          const neighbor = discardButtons[Math.min(Math.max(0, rowIndex ?? 0), discardButtons.length - 1)]
          if (focusUsable(neighbor)) return
        }
        const stageButtons = Array.from(host.querySelectorAll<HTMLElement>('[data-ui="git-stage-file"]:not(:disabled)'))
        if (stageButtons.length > 0) {
          const neighbor = stageButtons[Math.min(Math.max(0, rowIndex ?? 0), stageButtons.length - 1)]
          if (focusUsable(neighbor)) return
        }
        if (focusUsable(host.querySelector<HTMLElement>('[data-git-scope-toggle="unstaged"]'))) return
        if (focusUsable(host.querySelector<HTMLElement>('[data-git-scope-toggle="staged"]'))) return
        focusUsable(host.querySelector<HTMLElement>("button:not(:disabled)"))
        return
      }
      if (!isBulk && targetPath) {
        const destUI = targetScope === "staged" ? "git-unstage-file" : "git-stage-file"
        const movedBtn = host.querySelector<HTMLElement>(
          `[data-ui="${destUI}"][data-git-file-path="${CSS.escape(targetPath)}"]`,
        )
        if (focusUsable(movedBtn)) return
      }
      if (isBulk) {
        const destBulkUI = targetScope === "staged" ? "git-unstage-all" : "git-stage-all"
        if (focusUsable(host.querySelector<HTMLElement>(`[data-ui="${destBulkUI}"]:not(:disabled)`))) return
      }
      if (focusUsable(host.querySelector<HTMLElement>(`[data-git-scope-toggle="${targetScope}"]`))) return
      focusUsable(host.querySelector<HTMLElement>(`[data-git-scope-toggle="${sourceScope}"]`))
    })
  })

  const gitActions: GitReviewActions = {
    get busy() { return busy() || resolvedVcsGroups.loading },
    isScopeDisabled(scope) {
      return failedGitScopes().has(scope)
    },
    index(scope, input) {
      if (failedGitScopes().has(scope)) return
      const active = document.activeElement
      const activeUI = active instanceof HTMLElement ? active.getAttribute("data-ui") : null
      const isBulk = activeUI === "git-stage-all" || activeUI === "git-unstage-all"
      const isRowAction = activeUI === "git-stage-file" || activeUI === "git-unstage-file"
      const host = active instanceof HTMLElement ? active.closest<HTMLElement>(".file-changes-view") : null
      if ((isBulk || isRowAction) && host) {
        pendingIndexFocus = {
          kind: "index",
          host,
          isBulk,
          targetPath: isRowAction && "paths" in input && input.paths.length === 1 ? input.paths[0] : undefined,
          targetScope: scope === "staged" ? "unstaged" : "staged",
          sourceScope: scope,
          baselineGroups: resolvedVcsGroups.error ? undefined : resolvedVcsGroups.latest,
          owner: { directory: projectDirectory(), authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch },
        }
      } else {
        pendingIndexFocus = undefined
      }
      const captured = pendingIndexFocus
      void runGit(dir => scope === "staged" ? unstageVcs(dir, input) : stageVcs(dir, input)).then((ok) => {
        if (!ok && pendingIndexFocus === captured) pendingIndexFocus = undefined
      })
    },
    resolveConflict(entry) {
      if (failedGitScopes().has("unstaged")) return
      if (!entry.conflicted || !currentVcsStatus()?.includes(entry)) return
      const request = conflictStageRequest(entry)
      void runGit(dir => stageVcs(dir, request), {
        label: t("git_review.stage"),
        message: `${t("rsi.operation.conflict")} · ${t("git_review.stage_file", { file: entry.path })}?`,
      })
    },
    discard(entry) {
      if (failedGitScopes().has("unstaged")) return
      const file = entry.path
      const currentVcs = resolvedVcsGroups.error ? undefined : resolvedVcsGroups.latest
      if (!currentVcs?.status.includes(entry) || resolvedVcsGroups.loading) return
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const host = active?.closest<HTMLElement>(".file-changes-view") ?? null
      const discardButtons = host ? Array.from(host.querySelectorAll<HTMLElement>('[data-ui="git-discard-file"]')) : []
      const rowIndex = active ? discardButtons.indexOf(active) : -1
      const captured = host
        ? {
            kind: "discard" as const,
            host,
            isBulk: false,
            targetPath: file,
            rowIndex: rowIndex >= 0 ? rowIndex : 0,
            targetScope: "unstaged" as const,
            sourceScope: "unstaged" as const,
            baselineGroups: resolvedVcsGroups.error ? undefined : resolvedVcsGroups.latest,
            owner: { directory: projectDirectory(), authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch },
          }
        : undefined
      pendingIndexFocus = captured
      void runGit(dir => discardVcs(dir, {
        entries: [{ path: file, expectedRevision: entry.revision, expectedEntryIdentity: entry.entryIdentity }],
        includeUntracked: entry.untracked,
      }), {
        label: t("git_review.discard"),
        message: t(entry.untracked ? "git_review.confirm_delete" : "git_review.confirm_discard", { file }),
        opener: active,
      }).then((ok) => {
        if (!ok && pendingIndexFocus === captured) pendingIndexFocus = undefined
      })
    },
  }

  const isLoading = () =>
    panelActive() && !historyRevision() && (scopeMode() === "session" ? resolvedGroups.loading : resolvedVcsGroups.loading)

  const currentError = () =>
    panelActive() && !historyRevision() ? (scopeMode() === "session" ? resolvedGroups.error : resolvedVcsGroups.error) : undefined

  const prerequisiteNotice = () => (scopeMode() === "session" ? undefined : vcsPrerequisiteMessage(currentError()))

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

  const vcsBranchLabel = createMemo(() => {
    const info = git.observedInfo()
    if (!info?.initialized) return ""
    return info.branch || (info.commit ? info.commit.slice(0, 8) : "")
  })

  async function fetchBranches(): Promise<void> {
    const dir = projectDirectory()
    if (!dir) return
    branchAbortController?.abort()
    const controller = new AbortController()
    const authority = captureApiAuthority()
    branchAbortController = controller
    const owns = () =>
      !disposed &&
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
      if (!disposed && branchAbortController === controller) {
        setBranchesLoading(false)
      }
    }
  }

  let branchTriggerRef: HTMLButtonElement | undefined
  async function handleSwitchBranch(branch: string): Promise<void> {
    const dir = projectDirectory()
    if (!dir || busy()) return
    const owner = { directory: dir, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
    const owns = () => !disposed && ownsCommitScope(owner, projectDirectory())
    git.stop()
    clearStaleCommitFeedback()
    const finish = beginMutation("switch")
    setBranchFeedback(null)
    try {
      await switchVcsBranch(branch, dir, owner.authority)
      if (!owns()) return
      setBranchFeedback({
        tone: "success",
        message: { key: "diff.branch.switched", vars: { branch } },
      })
      setVcsRefreshToken((value) => value + 1)
    } catch (error) {
      if (!owns()) return
      const prereq =
        error instanceof ApiError && error.status === 412 && error.body && typeof error.body === "object"
          ? (error.body as { name?: string; data?: { reason?: string; blockingPaths?: unknown } })
          : undefined
      const blockingPaths = Array.isArray(prereq?.data?.blockingPaths)
        ? prereq.data.blockingPaths.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : []
      if (prereq?.name === "VcsPrerequisiteError" && prereq.data?.reason === "local_changes_conflict" && blockingPaths.length > 0) {
        setBranchFeedback({
          tone: "error",
          message: {
            key: "diff.branch.switch_local_conflict",
            vars: {
              branch,
              files: blockingPaths.slice(0, 5).join(", "),
            },
          },
          details: formatErrorDetails(error),
        })
      } else {
        setBranchFeedback({
          tone: "error",
          message: { key: "diff.branch.switch_failed", vars: { branch } },
          details: formatErrorDetails(error),
        })
      }
    } finally {
      finish()
      if (owns()) {
        requestAnimationFrame(() => {
          if (
            disposed ||
            !owns() ||
            !branchTriggerRef?.isConnected ||
            branchTriggerRef.disabled ||
            (document.activeElement && document.activeElement !== document.body)
          ) {
            return
          }
          branchTriggerRef.focus({ preventScroll: true })
        })
      }
    }
  }

  const canCommitGitChanges = createMemo(() => {
    if (scopeMode() !== "git" || !projectDirectory()) return false
    return groups().some(
      (group) => group.changes.length > 0 && (!group.gitScope || !failedGitScopes().has(group.gitScope)),
    )
  })

  // Explicit requests to review conversation changes (from the chat artifact summary or
  // runtime panel) must restore the Session scope even if Git or Branch was previously active.
  createEffect(
    on(
      reviewPanelSessionRequestID,
      () => {
        git.close()
        setSelectedCommit(undefined)
        setUserPickedScope(Boolean(pendingReviewFocus()))
        setScopeMode("session")
      },
      { defer: true },
    ),
  )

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
    panelActive, scopeMode, selectedCommit, setSelectedCommit, historyRevision, vcsRefreshToken,
    setVcsRefreshToken, branchName, setBranchName, branches, branchMenuOpen, setBranchMenuOpen, branchesLoading,
    branchesError, switchingBranch, branchFeedback, setBranchFeedback, scheduleCommitFocus, selectScope,
    projectDirectory, sessionScopeKey, refetchSession, refetchVcs, resolvedVcsGroups, groups, vcsScopeErrors,
    failedGitScopes, currentVcsStatus, git, busy,
    runGit, gitActions, isLoading, currentError, prerequisiteNotice, bodyState, emptyMessage, vcsBranchLabel,
    fetchBranches, handleSwitchBranch, canCommitGitChanges,
    get commitToggleButton() { return commitToggleButton },
    set commitToggleButton(value: typeof commitToggleButton) { commitToggleButton = value },
    get commitInput() { return commitInput },
    set commitInput(value: typeof commitInput) { commitInput = value },
    get branchTriggerRef() { return branchTriggerRef },
    set branchTriggerRef(value: typeof branchTriggerRef) { branchTriggerRef = value },
  }
}
