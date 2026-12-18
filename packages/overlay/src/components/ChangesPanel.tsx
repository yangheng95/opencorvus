// ── ChangesPanel Component ──
// Shows changed files for the selected conversation/task or live Git working tree / branch diff.
// Clicking a row resolves the same shared diff data that the workspace preview uses;
// FileChangesView renders the result inline below the row.

import { createEffect, createMemo, createResource, createSignal, onCleanup, Show } from "solid-js"
import { activeTaskID, boardStore, selectedTaskDirectory } from "../store/board"
import {
  changeGroupsRevisionKey,
  currentChangeGroups,
  loadVcsDiffChangeGroups,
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
    const groups = await loadVcsDiffChangeGroups({ directory, mode, authority })
    return { key, groups }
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
              <span class="changes-panel-branch-pill" data-ui="changes-branch-pill" title={branch()}>
                <Icon name="git-branch" size="compact" />
                <span>{branch()}</span>
              </span>
            )}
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
