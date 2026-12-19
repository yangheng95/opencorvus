// ── ChangesPanel Component ──
// Shows changed files for the selected conversation/task or live Git working tree / branch diff.
// Clicking a row resolves the same shared diff data that the workspace preview uses;
// FileChangesView renders the result inline below the row.

import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { GitDrawers, type GitMutation } from "./GitDrawers"
import { showAppDialog } from "../services/app-dialog"
import { stageVcs, unstageVcs, discardVcs, createVcsBranch, loadVcsStatus } from "../services/meta"
import type { GitReviewActions } from "../services/diff"
import { activeSessionID, activeTaskID, boardStore, selectedTaskDirectory } from "../store/board"
import {
  commitVcsChanges,
  loadVcsBranches,
  pushVcsBranch,
  streamVcsCommitMessage,
  switchVcsBranch,
  type VcsBranch,
} from "../services/meta"
import type { StreamHandle } from "../services/host-transport"
import { formatErrorDetails } from "../utils/error-details"
import {
  changeGroupsRevisionKey,
  currentChangeGroups,
  loadVcsDiffChangeGroups,
  vcsDiffToChangeGroups,
  resolveCurrentChangeGroups,
  type ChangeGroup,
  type VcsDiffMode,
} from "../services/diff"
import {
  currentConversationFileChangeSource,
  reduceToolFileChangeGroups,
  resolveConversationFileChangeSource,
  mergeChangeGroups,
} from "../utils/file-change-summary"
import { FileChangesView } from "./FileChangesView"
import { ApiError, captureApiAuthority } from "../services/api"
import { hasOlderConversationHistory } from "../services/conversation"
import { activeProjectDirectory } from "../services/project-directory"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { t } from "../utils/i18n"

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
  const [userPickedScope, setUserPickedScope] = createSignal(false)
  const [vcsRefreshToken, setVcsRefreshToken] = createSignal(0)
  const [commitDrawerOpen, setCommitDrawerOpen] = createSignal(false)
  const [branchName, setBranchName] = createSignal("")
  const [writing, setWriting] = createSignal(false)
  const [commitMessage, setCommitMessage] = createSignal("")
  const [generatingMessage, setGeneratingMessage] = createSignal(false)
  const [committing, setCommitting] = createSignal(false)
  const [commitFeedback, setCommitFeedback] = createSignal<{
    tone: "success" | "error"
    message: string
    details?: string
  } | null>(null)
  const [branches, setBranches] = createSignal<VcsBranch[]>([])
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false)
  const [branchesLoading, setBranchesLoading] = createSignal(false)
  const [branchesError, setBranchesError] = createSignal<string | null>(null)
  const [switchingBranch, setSwitchingBranch] = createSignal(false)
  const [branchFeedback, setBranchFeedback] = createSignal<{
    tone: "success" | "error"
    message: string
    details?: string
  } | null>(null)
  let branchAbortController: AbortController | undefined
  let commitStreamHandle: StreamHandle | undefined
  let commitStreamController: AbortController | undefined

  function stopCommitMessageStream(): void {
    commitStreamController?.abort()
    commitStreamController = undefined
    commitStreamHandle?.close("consumer-dispose")
    commitStreamHandle = undefined
    setGeneratingMessage(false)
  }

  onCleanup(() => {
    stopCommitMessageStream()
    branchAbortController?.abort()
    branchAbortController = undefined
  })

  const selectScope = (next: ReviewScopeMode) => {
    setUserPickedScope(true)
    setScopeMode(next)
  }

  const projectDirectory = createMemo(
    () => (boardStore.selectedSource?.directory?.trim() || selectedTaskDirectory().trim() || activeProjectDirectory().trim()),
  )

  // Reset manual scope override when switching to a different conversation/project.
  createEffect(() => {
    void boardStore.selectedSource?.kind
    void boardStore.selectedSource?.id
    void projectDirectory()
    stopCommitMessageStream()
    branchAbortController?.abort()
    branchAbortController = undefined
    setBranches([])
    setBranchName("")
    setBranchesLoading(false)
    setBranchesError(null)
    setSwitchingBranch(false)
    setBranchFeedback(null)
    setCommitDrawerOpen(false)
    setCommitMessage("")
    setCommitFeedback(null)
    setUserPickedScope(false)
    setScopeMode("session")
  })

  createEffect(() => {
    if (!panelActive() || scopeMode() === "session") return
    const stop = subscribeWorkLedgerChanges((event) => {
      if (event.type === "work-ledger.file-changed" || (event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated")) {
        setVcsRefreshToken((value) => value + 1)
      }
    })
    onCleanup(stop)
  })

  const conversationSource = createMemo(() =>
    panelActive() && scopeMode() === "session" ? currentConversationFileChangeSource() : undefined,
  )

  const agentGroups = createMemo<ChangeGroup[]>(() => {
    const source = conversationSource()
    return source ? reduceToolFileChangeGroups(source.inputs, source.facts, source.directory) : []
  })

  const sourceGroups = createMemo<ChangeGroup[]>(() => {
    if (!panelActive() || scopeMode() !== "session") return []
    return currentChangeGroups()
  })

  const sessionRequestKey = createMemo(() => {
    if (!panelActive() || scopeMode() !== "session") return false
    const groups = sourceGroups()
    const agentKey = changeGroupsRevisionKey(agentGroups())
    return JSON.stringify([
      captureApiAuthority().revision,
      boardStore.selectedSource?.kind,
      boardStore.selectedSource?.id,
      conversationSource()?.directory,
      activeTaskID(),
      agentKey,
      changeGroupsRevisionKey(groups),
    ])
  })

  const [resolvedGroups, { refetch: refetchSession }] = createResource(sessionRequestKey, async (key) => {
    const source = conversationSource()!
    const authority = captureApiAuthority()
    const [agents, persisted] = await Promise.all([
      resolveConversationFileChangeSource(source, authority),
      resolveCurrentChangeGroups(),
    ])
    return { key, groups: mergeChangeGroups([...agents, ...persisted]) }
  })

  const vcsRequestKey = createMemo(() => {
    const mode = scopeMode()
    if (!panelActive() || mode === "session") return false
    const directory = projectDirectory()
    if (!directory) return false
    return JSON.stringify([captureApiAuthority().revision, directory, mode, vcsRefreshToken()])
  })

  const [resolvedVcsGroups, { refetch: refetchVcs }] = createResource(vcsRequestKey, async (key) => {
    const mode = scopeMode() as VcsDiffMode
    const directory = projectDirectory()
    const authority = captureApiAuthority()
    if (mode !== "git") return { key, groups: await loadVcsDiffChangeGroups({ directory, mode, authority }), status: [] }
    const status = await loadVcsStatus(directory)
    const grouped = await Promise.all((["staged", "unstaged"] as const).map(async scope => {
      const selected = new Set(status.filter(entry => entry[scope]).map(entry => entry.path))
      if (!selected.size) return vcsDiffToChangeGroups([], scope, directory)
      const result = await loadVcsDiffChangeGroups({ directory, mode: scope, authority })
      return result.map(group => ({ ...group, changes: group.changes.filter(item => selected.has(item.file)) }))
    }))
    return { key, groups: grouped.flat(), status }
  })

  const groups = createMemo<ChangeGroup[]>(() => {
    if (!panelActive()) return []
    if (scopeMode() === "session") {
      const resolved = resolvedGroups.error ? undefined : resolvedGroups()
      return resolved?.key === sessionRequestKey() ? resolved.groups : mergeChangeGroups([...agentGroups(), ...sourceGroups()])
    }
    const resolved = resolvedVcsGroups.error ? undefined : resolvedVcsGroups()
    return resolved?.key === vcsRequestKey() ? resolved.groups : []
  })

  const busy = () => writing() || committing() || switchingBranch()
  const runGit: GitMutation = async (write, confirm) => {
    const directory = projectDirectory()
    const revision = captureApiAuthority().revision
    if (!directory || busy()) return false
    const owns = () => directory === projectDirectory() && captureApiAuthority().revision === revision
    setWriting(true)
    setBranchFeedback(null)
    try {
      if (confirm) {
        const result = await showAppDialog({
          title: confirm.label, message: confirm.message, kind: "warning", cancel: true,
          okLabel: confirm.label, openingGuard: owns,
        })
        if (!result.confirmed || !owns()) return false
      }
      stopCommitMessageStream()
      await write(directory)
      return owns()
    } catch (error) {
      if (owns()) setBranchFeedback({ tone: "error", message: t("git_review.failed"), details: formatErrorDetails(error) })
      return false
    } finally {
      setWriting(false)
      if (owns()) setVcsRefreshToken(value => value + 1)
    }
  }
  const gitActions: GitReviewActions = {
    get busy() { return busy() || resolvedVcsGroups.loading },
    index(scope, input) {
      void runGit(dir => scope === "staged" ? unstageVcs(dir, input) : stageVcs(dir, input))
    },
    discard(file) {
      const entry = resolvedVcsGroups()?.status.find(item => item.path === file && item.unstaged)
      if (!entry) return
      void runGit(dir => discardVcs(dir, { paths: [file], includeUntracked: entry.untracked }), {
        label: t("git_review.discard"),
        message: t(entry.untracked ? "git_review.confirm_delete" : "git_review.confirm_discard", { file }),
      })
    },
  }

  const isLoading = () =>
    panelActive() && (scopeMode() === "session" ? resolvedGroups.loading : resolvedVcsGroups.loading)

  const currentError = () =>
    panelActive() ? (scopeMode() === "session" ? resolvedGroups.error : resolvedVcsGroups.error) : undefined

  const prerequisiteNotice = () => (scopeMode() === "session" ? undefined : vcsPrerequisiteMessage(currentError()))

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
    const dir = projectDirectory()
    if (!dir || boardStore.vcsDirectory !== dir) return ""
    const info = boardStore.vcs as { initialized?: boolean; branch?: string; commit?: string } | null
    if (!info?.initialized) return ""
    return info.branch || (info.commit ? info.commit.slice(0, 8) : "")
  })

  async function fetchBranches(): Promise<void> {
    const dir = projectDirectory()
    if (!dir) return
    branchAbortController?.abort()
    const controller = new AbortController()
    branchAbortController = controller
    setBranchesLoading(true)
    setBranchesError(null)
    try {
      const list = await loadVcsBranches(dir, captureApiAuthority(), controller.signal)
      if (branchAbortController !== controller) return
      setBranches(list)
    } catch (error) {
      if (controller.signal.aborted || branchAbortController !== controller) return
      setBranchesError(formatErrorDetails(error) || t("diff.branch.load_failed"))
    } finally {
      if (branchAbortController === controller) {
        setBranchesLoading(false)
      }
    }
  }

  async function handleSwitchBranch(branch: string): Promise<void> {
    const dir = projectDirectory()
    if (!dir || busy()) return
    setSwitchingBranch(true)
    setBranchFeedback(null)
    try {
      await switchVcsBranch(branch, dir, captureApiAuthority())
      setBranchFeedback({
        tone: "success",
        message: t("diff.branch.switched", { branch }),
      })
      setVcsRefreshToken((value) => value + 1)
    } catch (error) {
      setBranchFeedback({
        tone: "error",
        message: t("diff.branch.switch_failed", { branch }),
        details: formatErrorDetails(error),
      })
    } finally {
      setSwitchingBranch(false)
    }
  }

  const canCommitGitChanges = createMemo(() => {
    if (scopeMode() !== "git" || !projectDirectory()) return false
    return groups().some((group) => group.changes.length > 0)
  })

  function handleGenerateCommitMessage(): void {
    if (generatingMessage()) {
      stopCommitMessageStream()
      return
    }
    const dir = projectDirectory()
    if (!dir) return
    stopCommitMessageStream()
    const controller = new AbortController()
    commitStreamController = controller
    setGeneratingMessage(true)
    setCommitFeedback(null)
    setCommitMessage("")
    let accumulated = ""
    commitStreamHandle = streamVcsCommitMessage({
      taskID: activeTaskID() || undefined,
      sessionID: activeSessionID() || undefined,
      signal: controller.signal,
      onDelta: (delta) => {
        if (commitStreamController !== controller) return
        accumulated += delta
        setCommitMessage(accumulated)
      },
      onDone: (message) => {
        if (commitStreamController !== controller) return
        setCommitMessage(message || accumulated)
        stopCommitMessageStream()
      },
      onError: (error) => {
        if (commitStreamController !== controller) return
        setCommitFeedback({
          tone: "error",
          message: t("diff.commit.generate_failed"),
          details: formatErrorDetails(error),
        })
        stopCommitMessageStream()
      },
    })
  }

  async function handleCommit(andPush: boolean): Promise<void> {
    const dir = projectDirectory()
    const message = commitMessage().trim()
    if (!dir || !message || busy() || resolvedVcsGroups.loading) return
    stopCommitMessageStream()
    setCommitting(true)
    setCommitFeedback(null)
    const info = boardStore.vcsDirectory === dir ? (boardStore.vcs as { branch?: string } | null) : null
    const expectedBranch = info?.branch ?? null
    try {
      const result = await commitVcsChanges(message, dir, expectedBranch)
      if (andPush) {
        await pushVcsBranch(dir, expectedBranch)
      }
      setCommitMessage("")
      setCommitFeedback({
        tone: "success",
        message: t(andPush ? "diff.commit.pushed" : "diff.commit.committed", {
          hash: result.commit.slice(0, 8),
        }),
      })
      setVcsRefreshToken((value) => value + 1)
    } catch (error) {
      setCommitFeedback({
        tone: "error",
        message: t(andPush ? "diff.commit.push_failed" : "diff.commit.failed"),
        details: formatErrorDetails(error),
      })
    } finally {
      setCommitting(false)
    }
  }

  // When opening Review on a conversation with no edits yet in a dirty Git repo,
  // automatically present live Git working-tree changes unless the user explicitly chose a scope.
  createEffect(() => {
    if (!panelActive() || userPickedScope() || scopeMode() !== "session") return
    if (resolvedGroups.loading) return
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
          <Show when={scopeMode() !== "session" && vcsBranchLabel()}>
            {(branch) => (
              <DropdownMenu.Root
                placement="bottom-end"
                gutter={4}
                fitViewport
                open={branchMenuOpen()}
                onOpenChange={(open) => {
                  setBranchMenuOpen(open)
                  if (open) void fetchBranches()
                }}
              >
                <DropdownMenu.Trigger
                  as="button"
                  type="button"
                  class="changes-panel-branch-pill"
                  data-ui="changes-branch-switcher"
                  disabled={busy()}
                  title={t("diff.branch.switch_hint", { branch: branch() })}
                  aria-label={t("diff.branch.switch_hint", { branch: branch() })}
                >
                  <Icon name={switchingBranch() ? "loading" : "git-branch"} size="compact" />
                  <span class="changes-panel-branch-pill__name">{branch()}</span>
                  <Icon name="chevron-down" size="compact" class="changes-panel-branch-pill__caret" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class="right-dock-menu changes-branch-menu" data-ui="changes-branch-menu">
                    <form class="git-form" onKeyDown={event => event.stopPropagation()} onSubmit={async event => {
                      event.preventDefault()
                      const name = branchName().trim()
                      if (name && await runGit(dir => createVcsBranch(dir, { name }))) {
                        setBranchName("")
                        setBranchMenuOpen(false)
                        void fetchBranches()
                      }
                    }}>
                      <input class="dock-input" data-ui="git-create-branch-input" value={branchName()}
                        onInput={event => setBranchName(event.currentTarget.value)}
                        aria-label={t("git_review.new_branch")} placeholder={t("git_review.new_branch")} />
                      <Button type="submit" size="sm" tone="neutral" variant="outline" data-ui="git-create-branch-submit"
                        disabled={!branchName().trim() || busy()}>{t("git_review.create")}</Button>
                    </form>
                    <div class="right-dock-menu-heading">{t("diff.branch.switch_title")}</div>
                    <Show
                      when={!branchesLoading()}
                      fallback={<div class="changes-branch-menu__status">{t("common.loading")}</div>}
                    >
                      <Show
                        when={!branchesError()}
                        fallback={
                          <div class="changes-branch-menu__status" data-tone="error">
                            <span>{t("diff.branch.load_failed")}</span>
                          </div>
                        }
                      >
                        <Show
                          when={branches().length > 0}
                          fallback={<div class="changes-branch-menu__status">{t("diff.branch.none")}</div>}
                        >
                          <For each={branches()}>
                            {(entry) => (
                              <DropdownMenu.Item
                                as="button"
                                type="button"
                                class="right-dock-menu-item"
                                data-ui="changes-branch-option"
                                data-branch={entry.name}
                                data-checked={entry.current ? "" : undefined}
                                disabled={entry.current || busy()}
                                onSelect={() => void handleSwitchBranch(entry.name)}
                              >
                                <Icon name="git-branch" size="compact" />
                                <span class="right-dock-overflow-item__label">{entry.name}</span>
                                <Show when={entry.current}>
                                  <Icon name="check" size="compact" />
                                </Show>
                              </DropdownMenu.Item>
                            )}
                          </For>
                        </Show>
                      </Show>
                    </Show>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            )}
          </Show>
          <Show when={canCommitGitChanges() || commitDrawerOpen()}>
            <Button
              type="button"
              variant={commitDrawerOpen() ? "solid" : "outline"}
              size="sm"
              tone={commitDrawerOpen() ? "accent" : "neutral"}
              data-ui="changes-commit-toggle"
              aria-expanded={commitDrawerOpen()}
              title={t("diff.commit.toggle_hint")}
              onClick={() => {
                setCommitFeedback(null)
                setCommitDrawerOpen((open) => !open)
              }}
            >
              <Icon name="check" size="compact" />
              <span>{t("diff.commit.button")}</span>
            </Button>
          </Show>
          <Show when={scopeMode() !== "session" && projectDirectory()}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="changes-vcs-refresh"
              disabled={resolvedVcsGroups.loading}
              title={t("common.refresh")}
              aria-label={t("common.refresh")}
              onClick={() => setVcsRefreshToken((value) => value + 1)}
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
            {feedback().message}
          </Feedback>
        )}
      </Show>
      <Show when={panelActive() && scopeMode() === "git" && !prerequisiteNotice() && projectDirectory()} keyed>
        {dir => <GitDrawers directory={dir} revision={vcsRefreshToken()} busy={busy()} run={runGit} />}
      </Show>
      <Show when={scopeMode() === "git" && commitDrawerOpen()}>
        <div class="changes-commit-drawer" data-ui="changes-commit-drawer">
          <div class="changes-commit-drawer__header">
            <span class="changes-commit-drawer__title">{t(groups().some(group => group.gitScope === "staged" && group.changes.length)
              ? "git_review.commit_staged" : "git_review.commit_all")}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone={generatingMessage() ? "danger" : "accent"}
              data-ui="changes-commit-generate"
              disabled={committing()}
              onClick={handleGenerateCommitMessage}
            >
              <Icon name={generatingMessage() ? "stop" : "mission"} size="compact" />
              <span>{t(generatingMessage() ? "common.stop" : "diff.commit.generate")}</span>
            </Button>
          </div>
          <textarea
            class="changes-commit-drawer__input"
            data-ui="changes-commit-input"
            rows={3}
            value={commitMessage()}
            placeholder={t("diff.commit.placeholder")}
            aria-label={t("diff.commit.placeholder")}
            disabled={committing()}
            onInput={(event) => setCommitMessage(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                void handleCommit(false)
              }
            }}
          />
          <div class="changes-commit-drawer__actions">
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              data-ui="changes-commit-submit"
              disabled={!commitMessage().trim() || busy() || generatingMessage()}
              aria-busy={committing() || undefined}
              onClick={() => void handleCommit(false)}
            >
              <span>{t("diff.commit.button")}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="changes-commit-push"
              disabled={!commitMessage().trim() || busy() || generatingMessage()}
              onClick={() => void handleCommit(true)}
            >
              <Icon name="arrow-up-right" size="compact" />
              <span>{t("diff.commit.commit_and_push")}</span>
            </Button>
          </div>
          <Show when={commitFeedback()}>
            {(feedback) => (
              <Feedback tone={feedback().tone} details={feedback().details}>
                {feedback().message}
              </Feedback>
            )}
          </Show>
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
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              onClick={() => (scopeMode() === "session" ? refetchSession() : refetchVcs())}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {t("diff.load_failed")}
        </Feedback>
      </Show>
      <Show when={!prerequisiteNotice() && !(isLoading() && groups().length === 0)} fallback={
        <Show when={!prerequisiteNotice() && isLoading() && groups().length === 0}>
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
          scopeKey={`${scopeMode()}:${activeTaskID() || projectDirectory()}`}
          emptyMessage={emptyMessage()}
          groupsSettled={panelActive() && !isLoading()}
        />
      </Show>
    </>
  )
}
