import { DropdownMenu } from "./ui/DropdownMenu"
import { createEffect, createSignal, createUniqueId, onCleanup, Show, type JSX } from "solid-js"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { showAppDialog, type AppDialogOpenOptions } from "../services/app-dialog"
import { ApiAuthorityChangedError, ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { localeTag, t } from "../utils/i18n"
import { projectDirectoryKey, projectDisplayName, projectNameWithDirectoryHint } from "../utils/project-directory"
import { workLedgerSummaryAnchorRect } from "../utils/work-ledger-summary-anchor"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Tooltip } from "./ui/Tooltip"
import type { TooltipInputPriority } from "./ui/createTooltipInputPriority"
import { pathRevealLabelKey, readWorkspaceDirectoryFailure, workspaceDirectoryCheckSummary } from "../services/workspace"

export type ProjectActionPresentation = Pick<AppDialogOpenOptions, "openingGuard" | "returnFocusTarget">

export interface ProjectLedgerGroupProps {
  directory: string
  count: number
  collapsed: boolean
  active?: boolean
  hasRunning?: boolean
  hasUnread?: boolean
  onToggle: () => void
  onSelectProject: (directory: string) => void | Promise<void>
  projectName?: string
  directoryHint?: string
  tooltipInput: TooltipInputPriority
  pinned?: boolean
  onPinnedChange?: (pinned: boolean) => void | Promise<void>
  onCreateChat?: (directory: string) => void | Promise<void>
  onOpenProjectDirectory?: (directory: string) => void | Promise<void>
  onRenameProject?: (directory: string, currentName: string, presentation: ProjectActionPresentation) => void | Promise<void>
  onPromoteProject?: (directory: string, presentation: ProjectActionPresentation) => void | Promise<void>
  onDeleteProject?: (directory: string, presentation: ProjectActionPresentation) => void | Promise<void>
  children: JSX.Element
  class?: string
  dataUi?: string
}

export function createProjectLedgerGroupCollapseState() {
  const [collapsedDirectories, setCollapsedDirectories] = createSignal<Record<string, boolean>>({})

  function isCollapsed(directory: string): boolean {
    return collapsedDirectories()[projectDirectoryKey(directory)] === true
  }

  function toggle(directory: string): void {
    const key = projectDirectoryKey(directory)
    setCollapsedDirectories((current) => {
      const next = { ...current }
      if (next[key]) delete next[key]
      else next[key] = true
      return next
    })
  }

  function expand(directory: string): void {
    const key = projectDirectoryKey(directory)
    setCollapsedDirectories((current) => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  return { isCollapsed, toggle, expand }
}

export function ProjectLedgerGroup(props: ProjectLedgerGroupProps) {
  const bodyElementID = createUniqueId()
  let groupHeadRef!: HTMLDivElement
  const [pendingAction, setPendingAction] = createSignal<"select" | "menu" | "new-chat">()
  const [menuOpen, setMenuOpen] = createSignal(false)
  const busy = () => pendingAction() !== undefined
  let disposed = false
  let actionGeneration = 0
  createEffect(() => {
    captureApiAuthority()
    props.directory
    actionGeneration += 1
    setPendingAction(undefined)
    setMenuOpen(false)
  })
  onCleanup(() => {
    disposed = true
    actionGeneration += 1
  })

  async function runProjectAction(
    source: "select" | "menu" | "new-chat",
    owner: string,
    action: (presentation: ProjectActionPresentation) => void | Promise<void>,
  ): Promise<void> {
    if (disposed || busy()) return
    const authority = captureApiAuthority()
    const directory = props.directory
    const generation = ++actionGeneration
    const title = label().name
    const ownsAction = () =>
      !disposed && generation === actionGeneration && isApiAuthorityCurrent(authority) && props.directory === directory
    const presentation: ProjectActionPresentation = {
      openingGuard: ownsAction,
      returnFocusTarget: () => {
        if (!ownsAction()) return null
        const target = groupHeadRef?.querySelector<HTMLButtonElement>('[data-ui="project-group-select"]')
        return target?.isConnected ? target : null
      },
    }
    setPendingAction(source)
    try {
      await action(presentation)
    } catch (error) {
      if (!ownsAction() || error instanceof ApiAuthorityChangedError || (error instanceof DOMException && error.name === "AbortError")) return
      const promotionError = owner === `promote:${directory}` && error instanceof ApiError ? error : undefined
      const body = promotionError?.body
      const promotionBody =
        body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined
      const data = promotionBody?.data
      const promotionData =
        data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined
      const ownedPrompt = promotionError?.status === 409 && promotionBody?.name === "OwnedPromptControllersError"
      const invalidName =
        promotionError?.status === 400 &&
        promotionBody?.name === "AnonymousProjectPromotionError" &&
        promotionData?.reason === "invalid_name"
      const directoryFailure = readWorkspaceDirectoryFailure(error)
      const specificError = ownedPrompt || invalidName || directoryFailure
      const errorTitle = t(
        ownedPrompt
          ? "project.promote_anonymous_busy_title"
          : invalidName
            ? "project.promote_anonymous_invalid_name_title"
            : "work_ledger.action_failed_title",
      )
      const errorMessage = directoryFailure ? workspaceDirectoryCheckSummary(error) : t(
        ownedPrompt
          ? "project.promote_anonymous_busy_message"
          : invalidName
            ? "project.promote_anonymous_invalid_name_message"
            : "work_ledger.action_failed_message",
        { title },
      )
      reportError({
        id: `project-ledger:${owner}`,
        title: specificError ? errorTitle : t("common.error"),
        message: specificError ? errorMessage : error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      })
      await showAppDialog({
        ...presentation,
        title: errorTitle,
        message: errorMessage,
        details: formatErrorDetails(error),
        kind: "error",
      }).catch((cause) => {
        if (ownsAction()) reportError({ title: t("common.error"), details: formatErrorDetails(cause) })
      })
    } finally {
      if (ownsAction()) setPendingAction(undefined)
    }
  }
  const label = () => ({
    name: projectDisplayName({
      directory: props.directory,
      customName: props.projectName,
      unknownName: t("task.project.unknown"),
    }),
  })
  const accessibleName = () => projectNameWithDirectoryHint(label().name, props.directoryHint)
  const projectActionsLabel = () => t("project.more_actions", { name: accessibleName() })
  const startProjectWorkLabel = () => t("project.new_chat_button_title", { name: accessibleName() })
  const className = () => ["project-group", props.class].filter(Boolean).join(" ")
  const countText = () => new Intl.NumberFormat(localeTag()).format(props.count)
  const tooltipDirectory = () => props.directory.trim()
  const hasTooltipSummary = () => Boolean(props.count > 0 || tooltipDirectory())
  const canCreateChat = () => !!props.onCreateChat && !!props.directory.trim()
  const canPinProject = () => !!props.onPinnedChange && !!props.directory.trim()
  const canOpenProjectDirectory = () => !!props.onOpenProjectDirectory && !!props.directory.trim()
  const canRenameProject = () => !!props.onRenameProject && !!props.directory.trim()
  const canPromoteProject = () => !!props.onPromoteProject && !!props.directory.trim()
  const canDeleteProject = () => !!props.onDeleteProject && !!props.directory.trim()
  const canManageProject = () =>
    canPinProject() || canOpenProjectDirectory() || canRenameProject() || canPromoteProject() || canDeleteProject()
  const hasProjectActions = () => canManageProject() || canCreateChat()

  return (
    <section
      class={className()}
      data-ui={props.dataUi}
      data-active={props.active ? "true" : undefined}
      data-collapsed={props.collapsed ? "true" : undefined}
      data-has-unread={props.collapsed && props.hasUnread ? "true" : undefined}
      data-project-directory={props.directory}
      data-project-actions={hasProjectActions() ? "true" : undefined}
      data-directory-hint={props.directoryHint ? "true" : undefined}
    >
      <div ref={groupHeadRef} class="project-group-head oc-navigation-row" data-density="compact">
        <Button
          type="button"
          variant="ghost"
          size="mini"
          tone="neutral"
          data-ui="project-group-toggle"
          aria-disabled={busy() || undefined}
          aria-expanded={props.collapsed ? "false" : "true"}
          aria-controls={props.collapsed ? undefined : bodyElementID}
          aria-label={t(props.collapsed ? "task.project.expand" : "task.project.collapse", { name: accessibleName() })}
          title={t(props.collapsed ? "task.project.expand" : "task.project.collapse", { name: accessibleName() })}
          onClick={() => {
            if (!busy()) props.onToggle()
          }}
        >
          <span class="project-group-icon" aria-hidden="true">
            <Icon name={props.collapsed ? "chevron" : "chevron-down"} size="compact" />
          </span>
        </Button>
        <Tooltip.Root
          triggerOnFocusOnly={props.tooltipInput.focusOnly()}
          openDelay={350}
          closeDelay={0}
          ignoreSafeArea
          placement="right-start"
          flip={false}
          gutter={8}
          getAnchorRect={() => workLedgerSummaryAnchorRect(groupHeadRef)}
        >
          <Tooltip.Trigger
            as={Button}
            type="button"
            variant="ghost"
            size="mini"
            tone="neutral"
            data-ui="project-group-select"
            data-active={props.active ? "true" : undefined}
            aria-current={props.active ? "true" : undefined}
            aria-disabled={busy() || undefined}
            aria-busy={pendingAction() === "select" || undefined}
            aria-label={`${t("work_ledger.open_project")}: ${accessibleName()}`}
            onPointerEnter={props.tooltipInput.trackPointer}
            onClick={() => void runProjectAction("select", `select:${props.directory}`, () => props.onSelectProject(props.directory))}
          >
            <span class="project-group-copy">
              <span class="project-group-name">{label().name}</span>
              <Show when={props.directoryHint}>
                <span class="project-group-parent">{props.directoryHint}</span>
              </Show>
            </span>
          </Tooltip.Trigger>
          <Show when={hasTooltipSummary()}>
            <Tooltip.Portal>
              <Tooltip.Content
                class="card-meta-tooltip project-group-summary-tooltip"
                data-ui="project-group-summary-tooltip"
              >
                <Show when={tooltipDirectory()}>
                  <div class="project-group-summary-tooltip__headline">
                    <Icon name="folder" size="medium" />
                    <strong>{label().name}</strong>
                  </div>
                </Show>
                <Show when={props.count > 0}>
                  <div class="work-ledger-tooltip__fact" data-ui="project-group-summary-count">
                    <Icon name="message" size="medium" />
                    <span class="work-ledger-tooltip__fact-value">
                      {t("work_ledger.tooltip.item_count", { count: countText() })}
                    </span>
                  </div>
                </Show>
                <Show when={tooltipDirectory()}>
                  <div
                    class="work-ledger-tooltip__fact project-group-summary-tooltip__path"
                    data-ui="project-group-summary-path"
                  >
                    <Icon name="folder" size="medium" />
                    <span class="work-ledger-tooltip__fact-value">{tooltipDirectory()}</span>
                  </div>
                </Show>
              </Tooltip.Content>
            </Tooltip.Portal>
          </Show>
        </Tooltip.Root>
        <Show when={props.collapsed && props.hasRunning}>
          <span
            class="project-group-loading-icon"
            data-ui="project-group-loading"
            role="img"
            aria-label={t("work_ledger.project_running")}
            title={t("work_ledger.project_running")}
          >
            <Icon name="loading" />
          </span>
        </Show>
        <Show when={props.collapsed && !props.hasRunning && props.hasUnread}>
          <span
            class="project-group-unread-dot"
            data-ui="project-group-unread-dot"
            role="img"
            aria-label={t("work_ledger.project_unread")}
            title={t("work_ledger.project_unread")}
          />
        </Show>
        <div class="project-group-actions" role="group" aria-label={projectActionsLabel()}>
          <Show when={canManageProject()}>
            <DropdownMenu.Root
              placement="bottom-start"
              gutter={6}
              fitViewport
              open={menuOpen()}
              onOpenChange={(open) => {
                if (!open) setMenuOpen(false)
                else if (!busy()) setMenuOpen(true)
              }}
            >
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="project-group-more"
                aria-disabled={busy() || undefined}
                aria-busy={pendingAction() === "menu" || undefined}
                title={projectActionsLabel()}
                aria-label={projectActionsLabel()}
              >
                <Icon name="more-horizontal" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="project-group-menu" data-ui="project-group-menu">
                  <Show when={canPinProject()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="project-group-menu-item"
                      data-ui="project-group-pin"
                      data-pinned={props.pinned ? "true" : "false"}
                      onSelect={() => {
                        void runProjectAction("menu", `pin:${props.directory}`, () => props.onPinnedChange?.(!props.pinned))
                      }}
                    >
                      <Icon name="pin" size="medium" />
                      <span>{props.pinned ? t("work_ledger.action.unpin") : t("work_ledger.action.pin")}</span>
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={canOpenProjectDirectory()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="project-group-menu-item"
                      data-ui="project-group-open-directory"
                      onSelect={() => {
                        void runProjectAction("menu", `open-directory:${props.directory}`, () =>
                          props.onOpenProjectDirectory?.(props.directory),
                        )
                      }}
                    >
                      <Icon name="folder-open" size="medium" />
                      <span>{t(pathRevealLabelKey())}</span>
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={canRenameProject()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="project-group-menu-item"
                      data-ui="project-group-rename"
                      onSelect={() => {
                        void runProjectAction("menu", `rename:${props.directory}`, (presentation) =>
                          props.onRenameProject?.(props.directory, label().name, presentation),
                        )
                      }}
                    >
                      <Icon name="edit" size="medium" />
                      <span>{t("project.rename_menu_label")}</span>
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={canPromoteProject()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="project-group-menu-item"
                      data-ui="project-group-promote-anonymous"
                      onSelect={() => {
                        void runProjectAction("menu", `promote:${props.directory}`, (presentation) => props.onPromoteProject?.(props.directory, presentation))
                      }}
                    >
                      <Icon name="project-add" size="medium" />
                      <span>{t("project.promote_anonymous_menu_label")}</span>
                    </DropdownMenu.Item>
                  </Show>
                  <Show
                    when={
                      canDeleteProject() &&
                      (canPinProject() || canOpenProjectDirectory() || canRenameProject() || canPromoteProject())
                    }
                  >
                    <DropdownMenu.Separator />
                  </Show>
                  <Show when={canDeleteProject()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      class="project-group-menu-item"
                      data-tone="danger"
                      data-ui="project-group-delete"
                      data-project-delete={props.directory}
                      onSelect={() => {
                        void runProjectAction("menu", `delete:${props.directory}`, (presentation) => props.onDeleteProject?.(props.directory, presentation))
                      }}
                    >
                      <Icon name="delete" size="medium" />
                      <span>{t("project.delete_title")}</span>
                    </DropdownMenu.Item>
                  </Show>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </Show>
          <Show when={canCreateChat()}>
            <Tooltip.Root triggerOnFocusOnly={props.tooltipInput.focusOnly()} placement="right" gutter={8} fitViewport>
              <Tooltip.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="project-group-new-chat"
                aria-disabled={busy() || undefined}
                aria-busy={pendingAction() === "new-chat" || undefined}
                data-project-new-chat={props.directory}
                aria-label={startProjectWorkLabel()}
                onPointerEnter={props.tooltipInput.trackPointer}
                onClick={(event) => {
                  event.stopPropagation()
                  if (!busy()) {
                    void runProjectAction("new-chat", `new-chat:${props.directory}`, () => props.onCreateChat?.(props.directory))
                  }
                }}
              >
                <Icon name="plus" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content>{startProjectWorkLabel()}</Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Show>
        </div>
      </div>
      <Show when={!props.collapsed}>
        <div id={bodyElementID} class="project-group-body">
          {props.children}
        </div>
      </Show>
    </section>
  )
}
