import { untrack, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { type GitMutation } from "./GitDrawers"
import { showAppDialog } from "../services/app-dialog"
import { stageVcs, unstageVcs, discardVcs } from "../services/meta"
import type { GitReviewActions } from "../services/diff"
import { boardStore, selectedTaskDirectory } from "../store/board"
import { switchVcsBranch } from "../services/meta"
import { createVcsCommitController, ownsCommitScope } from "../services/vcs-commit-controller"
import { formatErrorDetails } from "../utils/error-details"
import { conflictStageRequest } from "../utils/git-review"
import { ApiError, captureApiAuthority } from "../services/api"
import { projectDirectoryKey } from "../utils/project-directory"
import { activeProjectDirectory } from "../services/project-directory"
import {
  cancelReviewFocus, pendingReviewFocus, reviewFocusSessionScopeKey, reviewPanelSessionRequestID,
  setActiveReviewTabBadge,
} from "../services/review-focus"
import { t, type LocalizedFeedback } from "../utils/i18n"

import { createChangesRead, reviewRefreshState, type ReviewScopeMode } from "./changes-read"
export type { ReviewScopeMode } from "./changes-read"

export interface ChangesPanelProps {
  /** Whether the file changes surface is visible enough to run broad card-tree projections. */
  active?: () => boolean
}

// Review navigation can replace a panel while a write is still awaiting its receipt.
const [mutations, setMutations] = createSignal(new Map<string, "write" | "switch">())

export function createChangesController(props: ChangesPanelProps) {
  const panelActive = () => props.active?.() ?? true
  const [scopeMode, setScopeMode] = createSignal<ReviewScopeMode>("session")
  const [selectedCommit, setSelectedCommit] = createSignal<string>()
  const historyRevision = () => scopeMode() === "git" && selectedCommit()
  const [userPickedScope, setUserPickedScope] = createSignal(false)
  const [branchName, setBranchName] = createSignal("")
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false)
  const [branchFeedback, setBranchFeedback] = createSignal<{
    tone: "success" | "error"
    message: LocalizedFeedback
    details?: string
  } | null>(null)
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
    cancelReads()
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

  let gitBusy = () => false
  const mutationKey = () => JSON.stringify([captureApiAuthority().revision, projectDirectoryKey(projectDirectory())])
  const mutation = () => mutations().get(mutationKey())
  const {
    vcsRefreshToken, setVcsRefreshToken, refreshVcsAfterMutation, branches, branchesLoading, branchesError, cancelReads, resetBranches,
    refetchSession, refetchVcs, resolvedVcsGroups, groups, vcsScopeErrors, failedGitScopes, currentVcsStatus,
    isLoading, currentError, prerequisiteNotice, bodyState, emptyMessage, fetchBranches, canCommitGitChanges,
    vcsRequestKey,
  } = createChangesRead({
    panelActive, projectDirectory, scopeMode, historyRevision, userPickedScope, setScopeMode,
    disposed: () => disposed,
    isMutating: () => Boolean(mutation()) || gitBusy(),
  })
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
    cancelReads()
    resetBranches()
    pendingIndexFocus = undefined
    setBranchMenuOpen(false)
    setBranchName("")
    setBranchFeedback(null)
    setUserPickedScope(false)
    setSelectedCommit(undefined)
    setScopeMode("session")
  })

  const git = createVcsCommitController({
    directory: projectDirectory,
    blocked: () => Boolean(mutation()),
    reviewLoading: () => resolvedVcsGroups.loading,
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
      refreshVcsAfterMutation()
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
  gitBusy = () => git.busy()
  const clearStaleCommitFeedback = () => {
    git.clearFeedback()
    if (git.open() && !git.scope() && !git.message() && !git.generating()) {
      git.close()
    }
  }
  const busy = () => Boolean(mutation()) || git.busy()
  type IndexFocus = {
    kind: "index" | "discard"
    host: HTMLElement
    isBulk: boolean
    targetPath?: string
    rowIndex?: number
    targetScope: "staged" | "unstaged"
    sourceScope: "staged" | "unstaged"
  }
  let pendingIndexFocus: (IndexFocus & {
    key: string
    owner: { directory: string; authority: ReturnType<typeof captureApiAuthority>; selectionEpoch: number }
  }) | undefined
  const [pendingMovedFile, setPendingMovedFile] = createSignal<
    { path: string; sourceScope: "staged" | "unstaged"; targetScope: "staged" | "unstaged"; revision: number } | undefined
  >(undefined)
  let movedFileRevision = 0

  const runGit = async (
    write: Parameters<GitMutation>[0], confirm?: Parameters<GitMutation>[1], candidate?: IndexFocus,
  ): Promise<boolean> => {
    const directory = projectDirectory()
    const owner = { directory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
    if (!directory || busy()) return false
    const owns = () => !disposed && ownsCommitScope(owner, projectDirectory())
    if (confirm) {
      const result = await showAppDialog({
        title: confirm.label, message: confirm.message, kind: "warning", cancel: true,
        okLabel: confirm.label, okTone: confirm.tone, openingGuard: owns,
        returnFocusTarget: () => (owns() && confirm.opener?.isConnected ? confirm.opener : null),
      })
      if (!result.confirmed || !owns() || busy()) return false
    }
    const finish = beginMutation("write")
    setBranchFeedback(null)
    let committed = false
    try {
      git.stop()
      clearStaleCommitFeedback()
      await write(directory)
      committed = owns()
      return committed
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
      try {
        if (owns()) {
          if (
            committed &&
            candidate &&
            candidate.kind === "index" &&
            !candidate.isBulk &&
            candidate.targetPath &&
            scopeMode() === "git"
          ) {
            setPendingMovedFile({
              path: candidate.targetPath,
              sourceScope: candidate.sourceScope,
              targetScope: candidate.targetScope,
              revision: ++movedFileRevision,
            })
          }
          refreshVcsAfterMutation()
          const key = vcsRequestKey()
          pendingIndexFocus = committed && candidate && key && scopeMode() === "git"
            ? { ...candidate, owner, key }
            : undefined
        }
      } finally {
        finish()
      }
    }
  }

  createEffect(() => {
    const key = vcsRequestKey()
    const loading = resolvedVcsGroups.loading
    const writing = busy()
    const pending = pendingIndexFocus
    if (!pending || writing) return
    const failed = Boolean(resolvedVcsGroups.error)
    const receipt = !loading && !failed ? resolvedVcsGroups.latest : undefined
    const state = reviewRefreshState(pending.key, key, receipt?.key, loading, failed)
    if (state === "pending") return
    pendingIndexFocus = undefined
    if (state !== "accepted" || receipt?.failedScopes.has(pending.sourceScope)) return
    requestAnimationFrame(() => {
      if (disposed || vcsRequestKey() !== pending.key || !ownsCommitScope(pending.owner, projectDirectory())) return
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
          const row = el.closest<HTMLElement>('[role="option"], .change-row') ?? el
          row.scrollIntoView({ block: "nearest", inline: "nearest" })
          const scrollHost = el.closest<HTMLElement>('.changes-list, [role="listbox"]')
          if (scrollHost) {
            const hostRect = scrollHost.getBoundingClientRect()
            const stickyInset = Number.parseFloat(getComputedStyle(scrollHost).scrollPaddingBlockStart) || 0
            const visibleTop = hostRect.top + stickyInset
            const visibleBottom = hostRect.bottom
            let rect = el.getBoundingClientRect()
            if (
              rect.top < visibleTop ||
              rect.bottom > visibleBottom ||
              rect.left < hostRect.left ||
              rect.right > hostRect.right
            ) {
              row.scrollIntoView({ block: "center", inline: "nearest" })
              rect = el.getBoundingClientRect()
            }
            if (
              rect.bottom <= visibleTop ||
              rect.top >= visibleBottom ||
              rect.right <= hostRect.left ||
              rect.left >= hostRect.right
            ) {
              return false
            }
          }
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
      const candidate: IndexFocus | undefined = (isBulk || isRowAction) && host ? {
        kind: "index",
        host,
        isBulk,
        targetPath: isRowAction && "paths" in input && input.paths.length === 1 ? input.paths[0] : undefined,
        targetScope: scope === "staged" ? "unstaged" : "staged",
        sourceScope: scope,
      } : undefined
      void runGit(dir => scope === "staged" ? unstageVcs(dir, input) : stageVcs(dir, input), undefined, candidate)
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
          }
        : undefined
      void runGit(dir => discardVcs(dir, {
        entries: [{ path: file, expectedRevision: entry.revision, expectedEntryIdentity: entry.entryIdentity }],
        includeUntracked: entry.untracked,
      }), {
        label: t("git_review.discard"),
        message: t(entry.untracked ? "git_review.confirm_delete" : "git_review.confirm_discard", { file }),
        opener: active,
        tone: "danger",
      }, captured)
    },
  }

  const vcsBranchLabel = createMemo(() => {
    const info = git.observedInfo()
    if (!info?.initialized) return ""
    return info.branch || (info.commit ? info.commit.slice(0, 8) : "")
  })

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
      refreshVcsAfterMutation()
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

  return {
    panelActive, scopeMode, selectedCommit, setSelectedCommit, historyRevision, vcsRefreshToken,
    setVcsRefreshToken, branchName, setBranchName, branches, branchMenuOpen, setBranchMenuOpen, branchesLoading,
    branchesError, switchingBranch, branchFeedback, setBranchFeedback, scheduleCommitFocus, selectScope,
    projectDirectory, sessionScopeKey, refetchSession, refetchVcs, resolvedVcsGroups, groups, vcsScopeErrors,
    failedGitScopes, currentVcsStatus, git, busy,
    runGit, gitActions, pendingMovedFile, isLoading, currentError, prerequisiteNotice, bodyState, emptyMessage, vcsBranchLabel,
    fetchBranches, handleSwitchBranch, canCommitGitChanges,
    get commitToggleButton() { return commitToggleButton },
    set commitToggleButton(value: typeof commitToggleButton) { commitToggleButton = value },
    get commitInput() { return commitInput },
    set commitInput(value: typeof commitInput) { commitInput = value },
    get branchTriggerRef() { return branchTriggerRef },
    set branchTriggerRef(value: typeof branchTriggerRef) { branchTriggerRef = value },
  }
}
