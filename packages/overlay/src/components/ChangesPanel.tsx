// ── ChangesPanel Component ──
// Shows changed files for the selected conversation/task or live Git working tree / branch diff.
// Clicking a row resolves the same shared diff data that the workspace preview uses;
// FileChangesView renders the result inline below the row.

import { createEffect, createSignal, For, Show } from "solid-js"
import { GitCommitReview, GitDrawers } from "./GitDrawers"
import { captureApiAuthority } from "../services/api"
import { boardStore } from "../store/board"
import { createVcsBranch, loadMeta } from "../services/meta"
import { VcsCommitForm } from "./VcsCommitForm"
import { formatErrorDetails } from "../utils/error-details"
import { isValidGitBranchName } from "../utils/git"
import { guardNativeFormEnter, isPlainEscapeKey, shouldStopDropdownFormKeyDown } from "../utils/keyboard"
import { FileChangesView } from "./FileChangesView"
import { hasOlderConversationHistory } from "../services/conversation"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { feedbackText, t } from "../utils/i18n"
import { createChangesController, type ChangesPanelProps, type ReviewScopeMode } from "./changes-controller"

export type { ChangesPanelProps, ReviewScopeMode } from "./changes-controller"

export function ChangesPanel(props: ChangesPanelProps) {
  const controller = createChangesController(props)
  let toolbarEl: HTMLDivElement | undefined
  let sawRetryLoading = false
  const [pendingRetryFocus, setPendingRetryFocus] = createSignal(false)
  const {
    panelActive, scopeMode, selectedCommit, setSelectedCommit, historyRevision, vcsRefreshToken,
    setVcsRefreshToken, branchName, setBranchName, branches, branchMenuOpen, setBranchMenuOpen, branchesLoading,
    branchesError, switchingBranch, branchFeedback, setBranchFeedback, scheduleCommitFocus, selectScope,
    projectDirectory, sessionScopeKey, refetchSession, refetchVcs, resolvedVcsGroups, groups, vcsScopeErrors,
    currentVcsStatus, git, busy,
    runGit, gitActions, isLoading, currentError, prerequisiteNotice, bodyState, emptyMessage, vcsBranchLabel,
    fetchBranches, handleSwitchBranch, canCommitGitChanges,
  } = controller
  createEffect(() => {
    const mode = scopeMode()
    const dir = projectDirectory()
    if (!panelActive() || mode === "session" || !dir || boardStore.vcsLoading) return
    if (boardStore.vcsError || (boardStore.vcsDirectory !== dir) || !boardStore.vcs) {
      void loadMeta(dir, captureApiAuthority()).catch(() => undefined)
    }
  })
  createEffect(() => {
    scopeMode()
    projectDirectory()
    sawRetryLoading = false
    setPendingRetryFocus(false)
  })
  createEffect(() => {
    if (!pendingRetryFocus()) return
    if (isLoading()) {
      sawRetryLoading = true
      return
    }
    if (currentError() || vcsScopeErrors().length > 0) {
      if (sawRetryLoading) {
        sawRetryLoading = false
        setPendingRetryFocus(false)
      }
      return
    }
    sawRetryLoading = false
    setPendingRetryFocus(false)
    const host = toolbarEl?.parentElement
    if (!host) return
    window.requestAnimationFrame(() => {
      if (currentError() || vcsScopeErrors().length > 0 || !host.isConnected) return
      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
      const nextTarget =
        host.querySelector<HTMLElement>(
          '.file-changes-view button:not(:disabled), [data-ui="changes-vcs-refresh"]:not(:disabled), [data-ui="changes-panel-toolbar"] button:not(:disabled)',
        ) ?? null
      if (nextTarget?.isConnected && nextTarget.getClientRects().length > 0) {
        nextTarget.focus({ preventScroll: true })
      }
    })
  })
  return (
    <>
      <div ref={(el) => { toolbarEl = el }} class="changes-panel-toolbar" data-ui="changes-panel-toolbar">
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
                    controller.branchTriggerRef = el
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
                        if (!isValidGitBranchName(name)) return
                        const ok = await runGit(dir => createVcsBranch(dir, { name }))
                        if (ok) {
                          setBranchName("")
                          void fetchBranches()
                        }
                        setBranchMenuOpen(false)
                        requestAnimationFrame(() => {
                          const trigger = document.querySelector<HTMLButtonElement>('[data-ui="changes-branch-switcher"]')
                          if (
                            trigger?.isConnected &&
                            !trigger.disabled &&
                            (!document.activeElement || document.activeElement === document.body)
                          ) {
                            trigger.focus({ preventScroll: true })
                          }
                        })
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
                controller.commitToggleButton = element
              }}
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="changes-commit-toggle"
              aria-expanded={git.open()}
              title={t(git.open() ? "diff.commit.close_hint" : "diff.commit.toggle_hint")}
              disabled={!git.open() && (!git.info() || busy() || !git.scope())}
              onClick={() => {
                if (git.open()) {
                  const trigger = controller.commitToggleButton
                  const active = document.activeElement
                  const ownedFocus = Boolean(
                    trigger && (active === trigger || trigger.contains(active) || active === document.body),
                  )
                  git.close()
                  if (ownedFocus) {
                    scheduleCommitFocus(() => {
                      const current = document.activeElement
                      if (
                        current &&
                        current !== document.body &&
                        current !== document.documentElement &&
                        current.isConnected &&
                        !current.matches(":disabled")
                      ) {
                        return
                      }
                      const target =
                        (controller.commitToggleButton?.isConnected && !controller.commitToggleButton.disabled
                          ? controller.commitToggleButton
                          : undefined) ??
                        document.querySelector<HTMLButtonElement>('[data-ui="changes-vcs-refresh"]:not(:disabled)') ??
                        controller.branchTriggerRef
                      if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true })
                    })
                  }
                  return
                }
                git.show()
                scheduleCommitFocus(() => {
                  if (git.open() && controller.commitInput?.isConnected) controller.commitInput.focus()
                })
              }}
            >
              <Icon name={git.open() ? "close" : "check"} size="compact" />
              <span>{t(git.open() ? "diff.commit.close" : "diff.commit.button")}</span>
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
                if (resolvedVcsGroups.loading) return
                const dir = projectDirectory()
                if (dir) void loadMeta(dir, captureApiAuthority()).catch(() => undefined)
                setVcsRefreshToken((value) => value + 1)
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
              if (controller.commitToggleButton?.isConnected && !controller.commitToggleButton.disabled) controller.commitToggleButton.focus()
            })
          }}
        >
          <VcsCommitForm
            controller={git}
            branchLabel={vcsBranchLabel()}
            drawer
            inputRef={(element) => {
              controller.commitInput = element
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
              onClick={(event) => {
                if (isLoading()) return
                const trigger = event.currentTarget
                const hadFocus = document.activeElement === trigger || trigger.contains(document.activeElement)
                if (hadFocus) {
                  sawRetryLoading = false
                  setPendingRetryFocus(true)
                }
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
      <Show when={vcsScopeErrors().length > 0 && !currentError() && !prerequisiteNotice()}>
        <Feedback
          tone="error"
          data-ui="changes-partial-load-error"
          details={
            vcsScopeErrors()
              .map((item) => formatErrorDetails(item.error))
              .filter(Boolean)
              .join("\n") || undefined
          }
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="changes-partial-load-retry"
              aria-disabled={isLoading() || undefined}
              aria-busy={isLoading() || undefined}
              onClick={(event) => {
                if (isLoading()) return
                const trigger = event.currentTarget
                const hadFocus = document.activeElement === trigger || trigger.contains(document.activeElement)
                if (hadFocus) {
                  sawRetryLoading = false
                  setPendingRetryFocus(true)
                }
                void refetchVcs()
              }}
            >
              {t(isLoading() ? "common.retrying" : "common.retry")}
            </Button>
          }
        >
          {t(
            vcsScopeErrors().some((item) => item.scope === "staged") &&
              vcsScopeErrors().some((item) => item.scope === "unstaged")
              ? "diff.partial_load_failed_both"
              : vcsScopeErrors().some((item) => item.scope === "staged")
                ? "diff.partial_load_failed_staged"
                : "diff.partial_load_failed_unstaged",
          )}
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
          pendingMovedFile={scopeMode() === "git" ? controller.pendingMovedFile() : undefined}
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
