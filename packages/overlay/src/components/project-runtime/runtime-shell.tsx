import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { boardStore } from "../../store/board"
import { captureApiAuthority } from "../../services/api"
import { appStore } from "../../store/app"
import { browseDirectory, openDirectory, pathRevealLabelKey } from "../../services/workspace"
import { loadMeta } from "../../services/meta"
import { formatNumber, t, tc } from "../../utils/i18n"
import { isPlainEscapeKey } from "../../utils/keyboard"
import { AppLog } from "../../utils/log"
import { canInitGit } from "../../utils/git"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { Icon } from "../ui/Icon"
import { ChangeLineStats } from "../DiffView"
import { Avatar } from "../Avatar"
import { DropdownMenu } from "../ui/DropdownMenu"
import { FilePart } from "../FilePart"
import { Button } from "../ui/Button"
import { rightDockPanelMeta } from "../RightDock"
import { TaskProgressBar } from "../TaskProgressBar"
import { Section } from "../ui/Section"
import { Feedback } from "../ui/Feedback"
import { occludeNativeSurfaces, revealNativeSurfaces } from "../../services/native-surface-occlusion"
import { errorMessage, type ProjectRuntimeStatusPanelProps } from "./model"
import { createProjectRuntimeStatusPanelController } from "./controller"

export function createRuntimeShell(props: ProjectRuntimeStatusPanelProps) {
  const controller = createProjectRuntimeStatusPanelController(props)
  const {
    dir, ownsAuthority, projectName, panelExpanded, setPanelExpanded, localMenuOpen, setLocalMenuOpen,
    branchMenuOpen, branchMenuReading, branchError, gitBusy, worktreeDirectory, worktreeRead, cleanupWarning,
    operationError, deletingWorktrees, visibleWorktrees, bulkDeleteBusy, pathReadFailure, gitReadFailure,
    metadataBusy, lastVcs, vcs, gitMetadataFresh, canDeleteAll, canReadWorktrees, metadataRefreshLabel,
    worktreeRefreshLabel, gitTone, gitArrows, gitStatusLabel, branchLabel, repositoryCounts, changeTotals,
    changedFileCount, hasLineChanges, requestSources, subagentRecords, workingSubagentCount, doneSubagentCount,
    recordedSubagentCount, subagentSummaryLabel, hasGoalInformation, browserReadSummary, taskInformationShortcuts,
    resourceToolShortcuts, hasRuntimeResourceSections, closeRuntimePanel, openChanges, editingLocalEnvironment,
    localEnvironmentActionLabel, openLocalEnvironmentEditor, toggleGitAction, openRuntimeShortcut, openGoalSummary,
    openSubagentSummary, openRightDockAddMenu, closeBranchMenu, openLocalMenu, openBranchMenu, refreshWorktrees,
    handleInitGit, removeWorktree, deleteAllWorktrees, bindings,
  } = controller

  const ActionsMenu = () => {
    const [open, setOpen] = createSignal(false)
    const owner = "project-runtime-actions"
    let generation = 0
    const handleError = (error: unknown) => {
      reportError({
        id: owner,
        title: t("common.error"),
        message: errorMessage(error),
        details: formatErrorDetails(error),
      })
    }
    async function changeOpen(next: boolean): Promise<void> {
      const authority = captureApiAuthority()
      const selectionEpoch = boardStore.selectEpoch
      const current = ++generation
      try {
        if (!next) {
          setOpen(false)
          await revealNativeSurfaces(owner)
          return
        }
        setLocalMenuOpen(false)
        closeBranchMenu()
        await occludeNativeSurfaces(owner)
        if (generation === current && ownsAuthority(authority) && boardStore.selectEpoch === selectionEpoch)
          setOpen(true)
      } catch (error) {
        if (generation === current && ownsAuthority(authority) && boardStore.selectEpoch === selectionEpoch)
          handleError(error)
      }
    }
    onCleanup(() => {
      generation++
      void revealNativeSurfaces(owner).catch((error) => {
        AppLog.warn("ui", "Failed to release project runtime menu surface", { error: errorMessage(error) })
      })
    })
    createEffect(() => {
      dir()
      captureApiAuthority()
      boardStore.selectEpoch
      void changeOpen(false)
    })
    return (
      <DropdownMenu.Root
        open={open()}
        onOpenChange={(next) => void changeOpen(next)}
        placement="left-start"
        getAnchorRect={() => bindings.panelShell.getBoundingClientRect()}
        gutter={12}
        fitViewport
      >
        <DropdownMenu.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          class="project-runtime-panel-trailing-control"
          data-ui="project-runtime-actions"
          title={t("common.more")}
          aria-label={`${projectName()}: ${t("common.more")}`}
        >
          <Icon name="more-horizontal" size="medium" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="project-runtime-actions-menu">
            <DropdownMenu.Item as="button" type="button" onSelect={openLocalEnvironmentEditor}>
              <Icon name={editingLocalEnvironment() ? "edit" : "plus"} />
              {localEnvironmentActionLabel()}
            </DropdownMenu.Item>
            <DropdownMenu.Item as="button" type="button" onSelect={() => void browseDirectory()}>
              <Icon name="folder" />
              {t("cwd.browse")}
            </DropdownMenu.Item>
            <DropdownMenu.Item as="button" type="button" onSelect={openRightDockAddMenu}>
              <Icon name="plus" />
              {t("right_dock.add")}
            </DropdownMenu.Item>
            <Show when={vcs()?.initialized}>
              <DropdownMenu.Separator />
              <DropdownMenu.Item as="button" type="button" disabled={!gitMetadataFresh()} onSelect={toggleGitAction}>
                <Icon name="git-compare" />
                {t(vcs()?.hasRemote ? "project_runtime.commit_or_push" : "project_runtime.commit")}
              </DropdownMenu.Item>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    )
  }

  const PanelShell = () => (
    <div ref={bindings.panelShell} class="project-runtime-panel-shell">
      <div class="project-runtime-panel-head">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          class="project-runtime-panel-disclosure"
          data-chrome="text-disclosure"
          data-ui="project-runtime-panel-disclosure"
          aria-expanded={panelExpanded()}
          aria-controls="projectRuntimeExpandedBody"
          title={dir()}
          onClick={() => setPanelExpanded((value) => !value)}
        >
          <span class="project-runtime-panel-title-group">
            <span class="project-runtime-panel-title oc-section-heading">{projectName()}</span>
            <Icon name={panelExpanded() ? "chevron-up" : "chevron"} size="compact" aria-hidden="true" />
          </span>
        </Button>
        <Show when={!panelExpanded() && changedFileCount() > 0}>
          <span class="project-runtime-change-totals project-runtime-collapsed-totals">
            <Show when={hasLineChanges()} fallback={<span>{tc("files.changed", changedFileCount())}</span>}>
              <ChangeLineStats {...changeTotals()} aggregate />
            </Show>
          </span>
        </Show>
        <ActionsMenu />
      </div>
      <Show when={panelExpanded()}>
        <div class="project-runtime-expanded-body" id="projectRuntimeExpandedBody">
          <Show when={changedFileCount() > 0}>
            <div class="project-runtime-menu-region">
              <Button
                type="button"
                variant="ghost"
                size="md"
                tone="neutral"
                class="project-runtime-info-row project-runtime-info-action"
                data-ui="project-runtime-changes"
                onClick={openChanges}
              >
                <Icon name="files" size="medium" />
                <span class="project-runtime-info-label">{t("project_runtime.recorded_changes")}</span>
                <span class="project-runtime-change-totals">
                  <Show when={hasLineChanges()} fallback={<span>{tc("files.changed", changedFileCount())}</span>}>
                    <ChangeLineStats {...changeTotals()} aggregate />
                  </Show>
                </span>
              </Button>
            </div>
          </Show>
          <div
            class="project-runtime-environment-body project-runtime-menu-region"
            data-ui="project-runtime-environment-details"
          >
            <div class="project-runtime-project-row">
              <Show
                when={lastVcs()?.initialized}
                fallback={
                  <div class="project-runtime-info-row" data-ui="project-runtime-git-uninitialized">
                    <Icon name="git-branch" size="medium" />
                    <span class="project-runtime-info-label">{gitStatusLabel()}</span>
                    <Show when={vcs()?.initialized === false && canInitGit()}>
                      <Button
                        type="button"
                        variant="outline"
                        size="mini"
                        tone="accent"
                        data-ui="project-init-git"
                        data-busy={gitBusy() ? "true" : "false"}
                        aria-disabled={gitBusy() || undefined}
                        aria-busy={gitBusy() || undefined}
                        onClick={(event) => {
                          if (!gitBusy()) void handleInitGit(event)
                        }}
                      >
                        <span>{gitBusy() ? t("common.loading") : t("git.init")}</span>
                      </Button>
                    </Show>
                  </div>
                }
              >
                <Button
                  ref={bindings.branchMenuAnchor}
                  type="button"
                  variant="ghost"
                  size="md"
                  tone="neutral"
                  class="project-runtime-info-action project-runtime-control-trigger project-runtime-branch-trigger"
                  data-ui="project-runtime-branch"
                  data-expanded={branchMenuOpen() ? "" : undefined}
                  title={`${branchLabel()} · ${gitStatusLabel()}`}
                  aria-label={`${t("chat.git.branch")}: ${branchLabel()}${branchMenuReading() ? ` · ${t("common.loading")}` : ""}`}
                  disabled={!appStore.connected || !lastVcs()?.commit}
                  aria-disabled={!gitMetadataFresh() || undefined}
                  aria-haspopup="menu"
                  aria-expanded={branchMenuOpen()}
                  aria-busy={branchMenuReading() || undefined}
                  onKeyDown={(event) => {
                    if (!isPlainEscapeKey(event) || !branchMenuReading()) return
                    event.preventDefault()
                    event.stopPropagation()
                    closeBranchMenu()
                  }}
                  onClick={() => void openBranchMenu(bindings.branchMenuAnchor)}
                >
                  <span class="project-runtime-info-value project-runtime-branch-value">{branchLabel()}</span>
                  <Icon class="project-runtime-info-caret" name="chevron" />
                  <Show when={branchMenuReading()}>
                    <span class="project-runtime-branch-progress" aria-hidden="true">
                      {t("common.loading")}
                    </span>
                  </Show>
                </Button>
              </Show>
              <Button
                ref={bindings.localMenuAnchor}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="project-runtime-local-control"
                data-ui="project-runtime-local"
                title={dir()}
                aria-label={`${t("project_runtime.local")}: ${dir()}`}
                aria-haspopup="menu"
                aria-expanded={localMenuOpen()}
                onClick={() => void openLocalMenu(bindings.localMenuAnchor)}
              >
                <Icon name="more-horizontal" size="medium" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="project-runtime-local-control"
                data-ui="project-runtime-meta-refresh"
                data-busy={metadataBusy() ? "true" : "false"}
                title={metadataRefreshLabel()}
                aria-label={metadataRefreshLabel()}
                aria-busy={metadataBusy() || undefined}
                aria-disabled={metadataBusy() || !appStore.connected || !dir() || undefined}
                onClick={() => {
                  if (!metadataBusy() && appStore.connected && dir()) void loadMeta(dir()).catch(() => undefined)
                }}
              >
                <Icon name="refresh" size="medium" />
              </Button>
            </div>
            <Show when={lastVcs()?.initialized && (repositoryCounts() || gitArrows() || gitReadFailure())}>
              <div class="project-runtime-repository-status" data-tone={gitTone()}>
                <span>{gitStatusLabel()}</span>
                <Show when={repositoryCounts()}>
                  <span>{repositoryCounts()}</span>
                </Show>
                <Show when={gitArrows()}>
                  <span>{gitArrows()}</span>
                </Show>
              </div>
            </Show>
            <Show when={pathReadFailure()}>
              {(failure) => (
                <Feedback
                  class="project-runtime-meta-feedback"
                  tone="error"
                  details={formatErrorDetails(failure().cause)}
                >
                  {t("project_runtime.path_read_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={gitReadFailure()}>
              {(failure) => (
                <Feedback
                  class="project-runtime-meta-feedback"
                  tone="error"
                  details={formatErrorDetails(failure().cause)}
                >
                  {t("project_runtime.git_read_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={branchError() && !branchMenuOpen()}>
              <div
                class="project-runtime-operation-error"
                data-ui="project-runtime-branch-operation-error"
                role="alert"
              >
                <Icon name="status-failed" />
                <span>{branchError()}</span>
              </div>
            </Show>
            <Show when={cleanupWarning()}>
              {(warning) => <Feedback tone="warning" details={warning().details}>{warning().message}</Feedback>}
            </Show>
            <Show when={operationError()}>
              {(failure) => (
                <Feedback
                  tone="error"
                  data-ui="project-worktree-operation-error"
                  details={failure().details}
                >
                  {failure().message}
                </Feedback>
              )}
            </Show>
          </div>
          <Show when={subagentRecords().length > 0}>
            <section
              class="project-runtime-subagent-section project-runtime-menu-region"
              aria-labelledby="projectRuntimeSubagentsTitle"
              data-ui="project-runtime-subagents"
            >
              <div
                id="projectRuntimeSubagentsTitle"
                class="project-runtime-menu-region-head project-runtime-subagent-head oc-section-heading"
              >
                {t("project_runtime.subagents")}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="project-runtime-subagent-summary"
                data-ui="project-runtime-subagent-summary"
                aria-label={subagentSummaryLabel()}
                onClick={openSubagentSummary}
              >
                <span class="project-runtime-subagent-avatars" aria-hidden="true">
                  <For each={subagentRecords()}>
                    {(record) => (
                      <span class="project-runtime-subagent-avatar">
                        <Avatar role="assistant" status={record.status} />
                      </span>
                    )}
                  </For>
                </span>
                <span class="project-runtime-subagent-counts">
                  <Show when={workingSubagentCount() > 0}>
                    <span class="project-runtime-subagent-working">
                      {t("project_runtime.subagents_working", { count: formatNumber(workingSubagentCount()) })}
                    </span>
                  </Show>
                  <Show when={doneSubagentCount() > 0}>
                    <span class="project-runtime-subagent-done">
                      {t("project_runtime.subagents_done", { count: formatNumber(doneSubagentCount()) })}
                    </span>
                  </Show>
                  <Show when={recordedSubagentCount() > 0}>
                    <span class="project-runtime-subagent-done">
                      {t("project_runtime.subagents_recorded", { count: formatNumber(recordedSubagentCount()) })}
                    </span>
                  </Show>
                </span>
                <Icon class="project-runtime-subagent-chevron" name="chevron" size="compact" />
              </Button>
            </section>
          </Show>
          <Show when={requestSources().length > 0}>
            <div class="project-runtime-source-section project-runtime-menu-region">
              <div class="project-runtime-menu-region-head project-runtime-source-head oc-section-heading">
                <span>{t("project_runtime.sources")}</span>
              </div>
              <div class="project-runtime-source-list project-runtime-bounded-list" data-runtime-list="sources">
                <For each={requestSources()}>
                  {(part) => (
                    <div class="project-runtime-source-row" title={part.filename || part.url || ""}>
                      <div class="project-runtime-source-thumb">
                        <FilePart part={part} />
                      </div>
                      <span>{part.filename || part.url || ""}</span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <Show when={hasRuntimeResourceSections()}>
            <div class="project-runtime-resource-sections project-runtime-menu-region">
              <Show when={hasGoalInformation()}>
                <TaskProgressBar
                  onOpenGoals={() => {
                    props.onOpenRightDockPanel("goals")
                    closeRuntimePanel()
                  }}
                  onOpenGoal={openGoalSummary}
                />
              </Show>
              <For each={taskInformationShortcuts()}>
                {(shortcut) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="project-runtime-category-link"
                    data-ui={`project-runtime-category-${shortcut.id}`}
                    onClick={() => openRuntimeShortcut(shortcut)}
                  >
                    <span class="project-runtime-panel-title oc-section-heading">{shortcut.label}</span>
                    <span class="project-runtime-category-summary">{shortcut.summary}</span>
                    <Icon name="chevron" size="compact" aria-hidden="true" />
                  </Button>
                )}
              </For>
              <Show when={canReadWorktrees()}>
                <Section
                  title={t("project_runtime.category_workspace")}
                  indicatorPosition="end"
                  class="project-runtime-category"
                  data-ui="project-runtime-category-workspace"
                  defaultOpen
                >
                  <section class="project-worktree-section" aria-labelledby="projectWorktreeSectionTitle">
                    <div class="project-worktree-head project-runtime-section-title-row">
                      <Icon name="git-branch" size="compact" aria-hidden="true" />
                      <span id="projectWorktreeSectionTitle" class="project-runtime-section-title oc-section-heading">
                        {t("worktree.title")}
                      </span>
                      <div class="project-worktree-head-actions">
                        <Button
                          ref={bindings.worktreeRefreshButton}
                          type="button"
                          variant="ghost"
                          size="icon"
                          tone="neutral"
                          data-chrome="icon-action"
                          data-ui="project-worktree-refresh"
                          data-busy={worktreeRead().loading ? "true" : "false"}
                          aria-disabled={worktreeRead().loading || bulkDeleteBusy() || undefined}
                          aria-busy={worktreeRead().loading || undefined}
                          title={worktreeRefreshLabel()}
                          aria-label={worktreeRefreshLabel()}
                          onClick={refreshWorktrees}
                        >
                          <Icon name="refresh" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          tone="danger"
                          data-chrome="icon-action"
                          data-ui="project-worktree-delete-all"
                          data-busy={bulkDeleteBusy() ? "true" : "false"}
                          disabled={!visibleWorktrees().some((item) => item.removable)}
                          aria-disabled={!canDeleteAll() || undefined}
                          aria-busy={bulkDeleteBusy() || undefined}
                          title={bulkDeleteBusy() ? t("common.loading") : t("worktree.delete_all")}
                          aria-label={bulkDeleteBusy() ? t("common.loading") : t("worktree.delete_all")}
                          onClick={(event) => {
                            if (canDeleteAll()) void deleteAllWorktrees(event)
                          }}
                        >
                          <Icon name={bulkDeleteBusy() ? "refresh" : "delete"} />
                        </Button>
                      </div>
                    </div>
                    <Show when={worktreeRead().failure}>
                      {(failure) => (
                        <Feedback
                          ref={bindings.worktreeReadFeedback}
                          tone="error"
                          data-ui="project-worktree-load-error"
                          details={formatErrorDetails(failure().cause)}
                        >
                          {t("worktree.read_failed")}
                          <Show when={visibleWorktrees().length > 0}>
                            <p>{t("worktree.last_confirmed")}</p>
                          </Show>
                        </Feedback>
                      )}
                    </Show>
                    <Show when={!worktreeRead().failure && visibleWorktrees().length === 0}>
                      <p class="empty-hint" role="status">
                        {t(worktreeDirectory() === dir().trim() ? "worktree.empty" : "worktree.loading")}
                      </p>
                    </Show>
                    <div class="project-worktree-list project-runtime-bounded-list" data-runtime-list="worktrees">
                      <For each={visibleWorktrees()}>
                        {(item) => {
                          const revealLabel = () => t(pathRevealLabelKey())
                          return (
                            <div class="project-worktree-row" data-status={item.status}>
                              <Button
                                type="button"
                                variant="ghost"
                                size="mini"
                                tone="neutral"
                                class="project-worktree-item"
                                aria-disabled={deletingWorktrees().has(item.directory) || bulkDeleteBusy() || undefined}
                                aria-busy={deletingWorktrees().has(item.directory) || undefined}
                                aria-label={`${item.branch} — ${revealLabel()}`}
                                title={`${revealLabel()}: ${item.directory}`}
                                onClick={() => {
                                  if (!deletingWorktrees().has(item.directory) && !bulkDeleteBusy()) {
                                    void openDirectory(item.directory)
                                  }
                                }}
                              >
                                <Icon name="git-branch" aria-hidden="true" />
                                <span class="project-worktree-name">
                                  {item.branch}
                                </span>
                                <span class="project-worktree-action" data-ui="project-worktree-reveal">
                                  {revealLabel()}
                                </span>
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                tone="danger"
                                data-chrome="icon-action"
                                data-ui="project-worktree-remove"
                                data-worktree-id={item.occurrenceID}
                                data-busy={deletingWorktrees().has(item.directory) ? "true" : "false"}
                              title={
                                deletingWorktrees().has(item.directory)
                                  ? t("common.loading")
                                  : !item.removable
                                    ? t("worktree.in_use")
                                    : t("worktree.delete")
                              }
                              aria-label={
                                deletingWorktrees().has(item.directory)
                                  ? t("common.loading")
                                  : !item.removable
                                    ? t("worktree.in_use")
                                    : t("worktree.delete")
                              }
                              disabled={!item.removable}
                              aria-disabled={
                                !gitMetadataFresh() ||
                                deletingWorktrees().has(item.directory) ||
                                bulkDeleteBusy() ||
                                undefined
                              }
                              aria-busy={deletingWorktrees().has(item.directory) || undefined}
                              onClick={(event) => void removeWorktree(item, event)}
                            >
                              <Icon
                                name={deletingWorktrees().has(item.directory) ? "refresh" : "close"}
                                size="compact"
                              />
                            </Button>
                          </div>
                          )
                        }}
                      </For>
                    </div>
                  </section>
                </Section>
              </Show>
              <Show when={resourceToolShortcuts().length > 0}>
                <Section
                  title={t("project_runtime.category_tools")}
                  indicatorPosition="end"
                  class="project-runtime-category"
                  data-ui="project-runtime-category-tools"
                  defaultOpen
                >
                  <nav
                    class="project-runtime-tool-shortcuts project-runtime-bounded-list"
                    data-runtime-list="tools"
                    aria-label={t("project_runtime.category_tools")}
                  >
                    <For each={resourceToolShortcuts()}>
                      {(shortcut) => (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          class="project-runtime-tool-shortcut project-runtime-section-title-row oc-navigation-row"
                          data-ui={`project-runtime-tool-${shortcut.id}`}
                          data-resource=""
                          onClick={() => openRuntimeShortcut(shortcut)}
                        >
                          <Icon name={rightDockPanelMeta(shortcut.id).icon} size="compact" />
                          <span class="project-runtime-tool-shortcut-label project-runtime-section-title oc-section-heading">
                            {shortcut.label}
                          </span>
                          <span class="project-runtime-tool-shortcut-summary">
                            {shortcut.id === "browser" ? browserReadSummary() : shortcut.summary}
                          </span>
                        </Button>
                      )}
                    </For>
                  </nav>
                </Section>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )

  return {
    controller, PanelShell,
  }
}
