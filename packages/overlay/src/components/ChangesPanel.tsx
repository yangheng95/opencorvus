// ── ChangesPanel Component ──
// Shows changed files for the selected conversation/task or live Git working tree / branch diff.
// Clicking a row resolves the same shared diff data that the workspace preview uses;
// FileChangesView renders the result inline below the row.

import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js"
import { createSessionChangeGroups } from "./session-change-groups"
import { GitCommitReview, GitDrawers, type GitMutation } from "./GitDrawers"
import { showAppDialog } from "../services/app-dialog"
import { stageVcs, unstageVcs, discardVcs, createVcsBranch, loadVcsStatus } from "../services/meta"
import type { GitReviewActions } from "../services/diff"
import { activeTaskID, boardStore, selectedTaskDirectory } from "../store/board"
import {
  loadVcsBranches,
  switchVcsBranch,
  type VcsBranch,
} from "../services/meta"
import { VcsCommitForm } from "./VcsCommitForm"
import { createVcsCommitController, ownsCommitScope } from "../services/vcs-commit-controller"
import { formatErrorDetails } from "../utils/error-details"
import { isValidGitBranchName } from "../utils/git"
import { reviewedGitChanges, conflictStageRequest } from "../utils/git-review"
import { guardNativeFormEnter, isPlainEscapeKey, shouldStopDropdownFormKeyDown } from "../utils/keyboard"
import {
  loadVcsDiffChangeGroups,
  summarizeFileChanges,
  vcsDiffToChangeGroups,
  type ChangeGroup,
  type VcsDiffMode,
} from "../services/diff"
import { FileChangesView } from "./FileChangesView"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { hasOlderConversationHistory } from "../services/conversation"
import { projectDirectoryKey } from "../utils/project-directory"
import { activeProjectDirectory } from "../services/project-directory"
import {
  cancelReviewFocus,
  pendingReviewFocus,
  reviewFocusSessionScopeKey,
  reviewPanelSessionRequestID,
  setActiveReviewTabBadge,
} from "../services/review-focus"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { resolveChangesPanelBodyState } from "../utils/changes-panel-state"
import { feedbackText, t, type LocalizedFeedback } from "../utils/i18n"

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

export function ChangesPanel(props: ChangesPanelProps) {
  const panelActive = () => props.active?.() ?? true
  const [scopeMode, setScopeMode] = createSignal<ReviewScopeMode>("session")
  const [selectedCommit, setSelectedCommit] = createSignal<string>()
  const historyRevision = () => scopeMode() === "git" && selectedCommit()
  const [userPickedScope, setUserPickedScope] = createSignal(false)
  const [vcsRefreshToken, setVcsRefreshToken] = createSignal(0)
  const [branchName, setBranchName] = createSignal("")
  const [writing, setWriting] = createSignal(false)
  const [branches, setBranches] = createSignal<VcsBranch[]>([])
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false)
  const [branchesLoading, setBranchesLoading] = createSignal(false)
  const [branchesError, setBranchesError] = createSignal<{ details: string } | null>(null)
  const [switchingBranch, setSwitchingBranch] = createSignal(false)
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

  const sessionScopeKey = createMemo(() => reviewFocusSessionScopeKey(boardStore.selectedSource, projectDirectory()))

  // Reset manual scope override when switching to a different conversation/project.
  createEffect(() => {
    const ownerScope = sessionScopeKey()
    void captureApiAuthority().revision
    void boardStore.selectEpoch
    const pending = pendingReviewFocus()
    if (pending && pending.target.taskID !== ownerScope) cancelReviewFocus(pending.id)
    setWriting(false)
    branchAbortController?.abort()
    branchAbortController = undefined
    vcsAbortController?.abort()
    vcsAbortController = undefined
    setBranchMenuOpen(false)
    setBranches([])
    setBranchName("")
    setBranchesLoading(false)
    setBranchesError(null)
    setSwitchingBranch(false)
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
        return { key, scopeKey, groups: await loadVcsDiffChangeGroups({ directory, mode, authority, signal: controller.signal }), status: [] }
      }
      const status = await loadVcsStatus(directory, controller.signal, authority)
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) {
        return { key, scopeKey, groups: [], status: [] }
      }
      const grouped = await Promise.all((["staged", "unstaged"] as const).map(async scope => {
        const selected = new Map(status.filter(entry => entry[scope]).map(entry => [entry.path, entry]))
        if (!selected.size) return vcsDiffToChangeGroups([], scope, directory)
        const result = await loadVcsDiffChangeGroups({ directory, mode: scope, authority, signal: controller.signal })
        return result.map(group => {
          const changes = reviewedGitChanges(group.changes, selected)
          return { ...group, ...summarizeFileChanges(changes), reviewedFiles: selected, changes }
        })
      }))
      return { key, scopeKey, groups: grouped.flat(), status }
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
    if (!directory || !scopeKey || resolvedVcsGroups.error) return
    const resolved = resolvedVcsGroups.latest
    if (!resolved || resolved.scopeKey !== scopeKey) return
    const count = new Set(resolved.groups.flatMap((group) => group.changes.map((change) => change.file))).size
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
    blocked: () => writing() || switchingBranch(),
    reviewScope: () => {
      const data = resolvedVcsGroups.error || resolvedVcsGroups.loading ? undefined : resolvedVcsGroups()
      if (!data || data.key !== vcsRequestKey() || !data.status.length || data.status.some(item => item.conflicted)) return
      return data.status.some(item => item.staged) ? "staged" : "all"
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
  const busy = () => writing() || git.busy() || switchingBranch()
  const runGit: GitMutation = async (write, confirm) => {
    const directory = projectDirectory()
    const owner = { directory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
    if (!directory || busy()) return false
    const owns = () => !disposed && ownsCommitScope(owner, projectDirectory())
    if (confirm) {
      const result = await showAppDialog({
        title: confirm.label, message: confirm.message, kind: "warning", cancel: true,
        okLabel: confirm.label, openingGuard: owns,
      })
      if (!result.confirmed || !owns() || busy()) return false
    }
    setWriting(true)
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
      if (owns()) {
        setWriting(false)
        setVcsRefreshToken(value => value + 1)
      }
    }
  }
  const gitActions: GitReviewActions = {
    get busy() { return busy() || resolvedVcsGroups.loading },
    index(scope, input) {
      void runGit(dir => scope === "staged" ? unstageVcs(dir, input) : stageVcs(dir, input))
    },
    resolveConflict(entry) {
      if (!entry.conflicted || !currentVcsStatus()?.includes(entry)) return
      const request = conflictStageRequest(entry)
      void runGit(dir => stageVcs(dir, request), {
        label: t("git_review.stage"),
        message: `${t("rsi.operation.conflict")} · ${t("git_review.stage_file", { file: entry.path })}?`,
      })
    },
    discard(entry) {
      const file = entry.path
      if (!resolvedVcsGroups()?.status.includes(entry) || resolvedVcsGroups.loading) return
      void runGit(dir => discardVcs(dir, {
        entries: [{ path: file, expectedRevision: entry.revision, expectedEntryIdentity: entry.entryIdentity }],
        includeUntracked: entry.untracked,
      }), {
        label: t("git_review.discard"),
        message: t(entry.untracked ? "git_review.confirm_delete" : "git_review.confirm_discard", { file }),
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
    setSwitchingBranch(true)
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
      if (owns()) {
        setSwitchingBranch(false)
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
    return groups().some((group) => group.changes.length > 0)
  })

  // Explicit requests to review conversation changes (from the chat artifact summary or
  // runtime panel) must restore the Session scope even if Git or Branch was previously active.
  createEffect(
    on(
      reviewPanelSessionRequestID,
      () => {
        git.close()
        setSelectedCommit(undefined)
        setUserPickedScope(false)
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

  return (
    <>
      <div class="changes-panel-toolbar" data-ui="changes-panel-toolbar">
        <SegmentedControl<ReviewScopeMode>
          size="sm"
          value={scopeMode()}
          ariaLabel={t("diff.scope.label")}
          options={[
            { value: "session", label: t("diff.scope.session") },
            { value: "git", label: t("diff.scope.git") },
            { value: "branch", label: t("diff.scope.branch") },
          ]}
          onChange={selectScope}
        />
        <div class="changes-panel-toolbar__trailing">
          <Show when={!historyRevision() && scopeMode() !== "session" && vcsBranchLabel()}>
            {(branch) => (
              <DropdownMenu.Root
                placement="bottom-start"
                gutter={4}
                fitViewport
                open={branchMenuOpen()}
                onOpenChange={(open) => {
                  setBranchMenuOpen(open)
                  if (open) void fetchBranches()
                  else setBranchName("")
                }}
              >
                <DropdownMenu.Trigger
                  as="button"
                  type="button"
                  ref={(el: HTMLButtonElement) => {
                    branchTriggerRef = el
                  }}
                  class="changes-panel-branch-pill"
                  data-ui="changes-branch-switcher"
                  disabled={busy()}
                  aria-busy={switchingBranch() || undefined}
                  title={t("diff.branch.switch_hint", { branch: branch() })}
                  aria-label={t("diff.branch.switch_hint", { branch: branch() })}
                >
                  <Icon name={switchingBranch() ? "loading" : "git-branch"} size="compact" />
                  <span class="changes-panel-branch-pill__name">{branch()}</span>
                  <Icon name="chevron-down" size="compact" class="changes-panel-branch-pill__caret" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class="right-dock-menu changes-branch-menu" data-ui="changes-branch-menu">
                    <form
                      class="git-form"
                      onKeyDown={(event) => {
                        if (guardNativeFormEnter(event)) {
                          event.stopPropagation()
                          return
                        }
                        if (isPlainEscapeKey(event) && branchName()) {
                          event.preventDefault()
                          event.stopPropagation()
                          setBranchName("")
                          return
                        }
                        if (shouldStopDropdownFormKeyDown(event)) event.stopPropagation()
                      }}
                      onSubmit={async (event) => {
                      event.preventDefault()
                      const name = branchName().trim()
                      if (isValidGitBranchName(name) && await runGit(dir => createVcsBranch(dir, { name }))) {
                        setBranchName("")
                        setBranchMenuOpen(false)
                        void fetchBranches()
                      }
                    }}>
                      <input class="dock-input" data-ui="git-create-branch-input" spellcheck={false} autocomplete="off" autocapitalize="off" disabled={busy()} value={branchName()}
                        aria-invalid={branchName().trim() && !isValidGitBranchName(branchName()) ? "true" : undefined}
                        onInput={event => setBranchName(event.currentTarget.value)}
                        aria-label={t("git_review.new_branch")} placeholder={t("git_review.new_branch")} />
                      <Button type="submit" size="sm" tone="neutral" variant="outline" data-ui="git-create-branch-submit"
                        disabled={!isValidGitBranchName(branchName()) || busy()} aria-busy={busy() || undefined}>{t("git_review.create")}</Button>
                    </form>
                    <Show when={branchName().trim() && !isValidGitBranchName(branchName())}>
                      <div class="changes-branch-menu__status" data-tone="error" data-ui="git-create-branch-error" role="alert">
                        <span>{t("git_review.invalid_branch")}</span>
                      </div>
                    </Show>
                    <div class="right-dock-menu-heading">{t("diff.branch.switch_title")}</div>
                    <Show
                      when={!branchesLoading()}
                      fallback={<div class="changes-branch-menu__status">{t("common.loading")}</div>}
                    >
                      <Show
                        when={!branchesError()}
                        fallback={
                          <div
                            class="changes-branch-menu__status changes-branch-menu__status--action"
                            data-tone="error"
                            data-ui="changes-branch-error"
                            role="alert"
                            title={branchesError()?.details || t("diff.branch.load_failed")}
                          >
                            <span>{t("diff.branch.load_failed")}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              tone="neutral"
                              data-ui="changes-branch-retry"
                              aria-disabled={branchesLoading() || busy() || undefined}
                              aria-busy={branchesLoading() || undefined}
                              onClick={(event) => {
                                event.stopPropagation()
                                if (!branchesLoading() && !busy()) void fetchBranches()
                              }}
                            >
                              {t(branchesLoading() ? "common.retrying" : "common.retry")}
                            </Button>
                          </div>
                        }
                      >
                        <Show
                          when={branches().length > 0}
                          fallback={<div class="changes-branch-menu__status">{t("diff.branch.none")}</div>}
                        >
                          <For each={branches()}>
                            {(entry) => {
                              const occupiedDir = () => entry.worktreeDirectory
                              const occupiedName = () => {
                                const dir = occupiedDir()
                                if (!dir) return ""
                                const parts = dir.replace(/[\\/]+$/, "").split(/[\\/]/)
                                return parts[parts.length - 1] || dir
                              }
                              return (
                                <DropdownMenu.Item
                                  as="button"
                                  type="button"
                                  class="right-dock-menu-item"
                                  data-ui="changes-branch-option"
                                  data-branch={entry.name}
                                  data-checked={entry.current ? "" : undefined}
                                  data-occupied-worktree={occupiedDir() || undefined}
                                  disabled={entry.current || busy() || Boolean(occupiedDir())}
                                  title={
                                    occupiedDir()
                                      ? t("diff.branch.occupied_by_worktree", { worktree: occupiedName() })
                                      : undefined
                                  }
                                  onSelect={() => {
                                    if (!occupiedDir()) void handleSwitchBranch(entry.name)
                                  }}
                                >
                                  <Icon name="git-branch" size="compact" />
                                  <span class="right-dock-overflow-item__label">
                                    {occupiedDir() ? `${entry.name} (${occupiedName()})` : entry.name}
                                  </span>
                                  <Show when={entry.current}>
                                    <Icon name="check" size="compact" />
                                  </Show>
                                </DropdownMenu.Item>
                              )
                            }}
                          </For>
                        </Show>
                      </Show>
                    </Show>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
          </Show>
          <Show when={!historyRevision() && (canCommitGitChanges() || git.open())}>
            <Button
              ref={(element) => {
                commitToggleButton = element
              }}
              type="button"
              variant={git.open() ? "solid" : "outline"}
              size="sm"
              tone={git.open() ? "accent" : "neutral"}
              data-ui="changes-commit-toggle"
              aria-expanded={git.open()}
              title={t("diff.commit.toggle_hint")}
              disabled={!git.open() && (!git.info() || busy() || !git.scope())}
              onClick={() => {
                if (git.open()) {
                  git.close()
                  return
                }
                git.show()
                scheduleCommitFocus(() => {
                  if (git.open() && commitInput?.isConnected) commitInput.focus()
                })
              }}
            >
              <Icon name="check" size="compact" />
              <span>{t("diff.commit.button")}</span>
            </Button>
          </Show>
          <Show when={!historyRevision() && scopeMode() !== "session" && projectDirectory()}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="changes-vcs-refresh"
              aria-disabled={resolvedVcsGroups.loading || undefined}
              aria-busy={resolvedVcsGroups.loading || undefined}
              title={t("common.refresh")}
              aria-label={t("common.refresh")}
              onClick={() => {
                if (!resolvedVcsGroups.loading) setVcsRefreshToken((value) => value + 1)
              }}
            >
              <Icon name={resolvedVcsGroups.loading ? "loading" : "refresh"} size="compact" />
            </Button>
          </Show>
        </div>
      </div>
      <Show when={scopeMode() !== "session" && branchFeedback()}>
        {(feedback) => (
          <Feedback
            tone={feedback().tone}
            details={feedback().details}
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                onClick={() => setBranchFeedback(null)}
              >
                {t("common.close")}
              </Button>
            }
          >
            {feedbackText(feedback().message)}
          </Feedback>
        )}
      </Show>
      <Show when={panelActive() && scopeMode() === "git" && !prerequisiteNotice() && projectDirectory()} keyed>
        {dir => (
          <GitDrawers
            directory={dir}
            revision={vcsRefreshToken()}
            busy={busy()}
            status={currentVcsStatus()}
            run={runGit}
            selectedCommit={selectedCommit()}
            onSelectCommit={revision => {
              if (revision) git.close()
              setSelectedCommit(revision)
            }}
          />
        )}
      </Show>
      <Show when={panelActive() && historyRevision()} keyed>
        {revision => <GitCommitReview directory={projectDirectory()} revision={revision} onClose={() => setSelectedCommit(undefined)} />}
      </Show>
      <Show when={!historyRevision() && scopeMode() === "git" && git.open()}>
        <div
          class="changes-commit-drawer"
          data-ui="changes-commit-drawer"
          onKeyDown={(event) => {
            if (event.defaultPrevented || !isPlainEscapeKey(event)) return
            event.preventDefault()
            event.stopPropagation()
            if (git.busy()) return
            git.close()
            scheduleCommitFocus(() => {
              if (commitToggleButton?.isConnected && !commitToggleButton.disabled) commitToggleButton.focus()
            })
          }}
        >
          <VcsCommitForm
            controller={git}
            branchLabel={vcsBranchLabel()}
            drawer
            inputRef={(element) => {
              commitInput = element
            }}
          />
        </div>
      </Show>
      <Show when={panelActive() && scopeMode() === "session" && hasOlderConversationHistory()}>
        <p class="empty-hint">{t("files.loaded_changes_hint")}</p>
      </Show>
      <Show when={isLoading() && groups().length > 0}>
        <p class="empty-hint" role="status">
          {t("diff.loading")}
        </p>
      </Show>
      <Show when={prerequisiteNotice()}>
        {(notice) => <Feedback tone="neutral">{notice()}</Feedback>}
      </Show>
      <Show when={currentError() && !prerequisiteNotice()}>
        <Feedback
          tone="error"
          data-ui="changes-load-error"
          details={formatErrorDetails(currentError())}
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="changes-load-retry"
              aria-disabled={isLoading() || undefined}
              aria-busy={isLoading() || undefined}
              onClick={() => {
                if (isLoading()) return
                if (scopeMode() === "session") void refetchSession()
                else void refetchVcs()
              }}
            >
              {t(isLoading() ? "common.retrying" : "common.retry")}
            </Button>
          }
        >
          {t("diff.load_failed")}
        </Feedback>
      </Show>
      <Show when={bodyState() === "ready"} fallback={
        <Show when={bodyState() === "loading_empty"}>
          <div class="right-dock-panel-empty" role="status" aria-live="polite">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="loading" size="medium" />
            </span>
            <p>{t("diff.loading")}</p>
          </div>
        </Show>
      }>
        <FileChangesView
          git={scopeMode() === "git" ? gitActions : undefined}
          groups={groups()}
          directory={projectDirectory()}
          scopeKey={scopeMode() === "session" ? sessionScopeKey() : `${scopeMode()}:${projectDirectory()}`}
          emptyMessage={emptyMessage()}
          groupsSettled={panelActive() && !isLoading()}
        />
      </Show>
    </>
  )
}
