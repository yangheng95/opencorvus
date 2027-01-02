import { Tooltip } from "../ui/Tooltip"
import { createTooltipInputPriority } from "../ui/createTooltipInputPriority"
import { DropdownMenu } from "../ui/DropdownMenu"
import { createUniqueId, For, Show, type Accessor } from "solid-js"
import type { WorkLedgerOrganization, WorkLedgerSort } from "@opencorvus-ai/transport-protocol"
import { openConfigDialog } from "../../services/config-dialog-control"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { dialogStore } from "../../store/dialog"
import { activeProjectDirectory } from "../../services/project-directory"
import { browseDirectory } from "../../services/workspace"
import { settingsStore } from "../../store/settings"
import { localeTag, t } from "../../utils/i18n"
import { formatLocalizedSessionTitleParts, isPendingDefaultConversationTitle } from "../../utils/session-title"
import { isImplicitProjectDirectory } from "../../utils/project-directory"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { SidebarEvolution } from "../SidebarEvolution"
import { LedgerList } from "../LedgerList"
import type { WorkLedgerGroup, WorkLedgerProps, WorkLedgerController } from "./model"
import { WorkLedgerNavigationAction, WorkLedgerMenuButtonItem } from "./navigation"
import type { RowBindings } from "./rows"
import { WorkLedgerProjectGroupView } from "./project-group"

export function WorkLedgerView(props: WorkLedgerProps & {
  controller: WorkLedgerController
  childRowStyle: RowBindings["childRowStyle"]
}) {
  const {
    refs, missionCounts, busyMissionLanes, oneListGroups, loading, error, directoryCollapse, reload,
    pinnedProjects, unpinnedGroups, directoryHints, recentGroup, conversationOrdinals, itemDisplayTitleParts, selected, canLocate,
    finishLocate, focusFirstExpandedProject, focusExpandedRow, locateCurrentWork, revealGroup, revealRow,
    selectRow, createRowActions, startMulticaImportInCurrentDirectory, startGlobalChat, prepareStartFromScratch,
    finishCreateMenuClose, updateProjectPinned, updateWorkLedgerOrganization, updateWorkLedgerSort,
  } = props.controller
  const rows = { createRowActions, childRowStyle: props.childRowStyle }
  const tooltipInput = createTooltipInputPriority()

  const checkedMenuIcon = (checked: boolean) => (
    <span class="work-ledger-toolbar-menu-check" aria-hidden="true">
      <Show when={checked}>
        <Icon name="check" size="medium" />
      </Show>
    </span>
  )
  const layoutHeadingID = createUniqueId()
  const sortHeadingID = createUniqueId()

  const projectGroupView = (
    group: Accessor<WorkLedgerGroup>,
    dataUi: string,
    showProjectHeader: boolean,
    anonymousProjectHeader = false,
  ) => (
    <WorkLedgerProjectGroupView
      tooltipInput={tooltipInput}
      group={group()}
      conversationOrdinal={(row) => row.kind === "chat" ? conversationOrdinals().get(row.id) : undefined}
      itemTitleParts={(row) =>
        row.kind === "task" || row.kind === "mission"
          ? itemDisplayTitleParts().get(`${row.kind}:${row.id}`)
          : row.kind === "chat" && !conversationOrdinals().has(row.id)
            ? formatLocalizedSessionTitleParts(row.title || row.id, {
                experience: row.experience,
                pendingDefaultTitle: isPendingDefaultConversationTitle(row),
              })
            : undefined
      }
      dataUi={dataUi}
      directoryHint={directoryHints().get(group().directory)}
      directoryHintFor={(directory) => directoryHints().get(directory)}
      directoryCollapse={directoryCollapse}
      selected={selected}
      onSelect={selectRow}
      rows={rows}
      focusExpandedRow={focusExpandedRow}
      onCreateChat={props.onCreateChat}
      onOpenProjectDirectory={props.onOpenProjectDirectory}
      onRenameProject={props.onRenameProject}
      onPromoteProject={props.onPromoteProject}
      onSetProjectPinned={updateProjectPinned}
      onDeleteProject={props.onDeleteProject}
      onSelectProject={props.onSelectProject}
      showProjectHeader={showProjectHeader}
      anonymousProjectHeader={anonymousProjectHeader}
      revealItem={dataUi === "work-ledger-recents" ? undefined : revealRow(group())}
      onRevealReady={finishLocate}
    />
  )

  return (
    <div class="work-ledger" data-ui="work-ledger">
      <div class="sidebar-codex-static-nav sidebar-codex-primary-nav" aria-label={t("work_ledger.navigation")}>
        <div class="sidebar-codex-primary-row">
          <WorkLedgerNavigationAction
            data-ui="work-ledger-new-chat"
            icon="edit"
            label={t("work_ledger.new_chat")}
            description={t("work_ledger.tooltip.new_chat")}
            onClick={startGlobalChat}
          />
        </div>
      </div>
      <nav class="sidebar-codex-static-nav sidebar-codex-shortcuts" aria-label={t("work_ledger.shortcuts")}>
        <WorkLedgerNavigationAction
          data-ui="work-ledger-home"
          icon="home"
          label={t("work_ledger.home")}
          description={t("work_ledger.navigation")}
          active={!dialogStore.config.open && props.primarySurface === "conversation"}
          onClick={props.onOpenConversations}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-mission-board"
          icon="tasks"
          label={t("mission_board.navigation")}
          description={t("mission_board.navigation_description")}
          active={!dialogStore.config.open && props.primarySurface === "mission-board"}
          onTooltipOpenChange={props.controller.setMissionSummaryOpen}
          trailing={<Icon name="arrow-up-right" size="compact" class="mission-board-nav-arrow" />}
          tooltipDetail={
            busyMissionLanes().length > 0 ? (
              <span class="mission-board-nav-summary">
                <For each={busyMissionLanes()}>
                  {(lane) => (
                    <span class="mission-board-nav-summary__lane" data-lane={lane}>
                      <i aria-hidden="true" />
                      <strong>{new Intl.NumberFormat(localeTag()).format(missionCounts()[lane])}</strong>
                      {t(`mission_board.lane.${lane}`)}
                    </span>
                  )}
                </For>
              </span>
            ) : undefined
          }
          onClick={() => void props.onOpenMissionBoard()}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-space"
          icon="expert-squad-catalog"
          label={t("space.navigation")}
          description={t("space.navigation_description")}
          active={!dialogStore.config.open && props.primarySurface === "space"}
          onClick={() => void props.onOpenArtifactSpace()}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-automations"
          icon="scheduled"
          label={t("automations.menu")}
          description={t("work_ledger.tooltip.automations")}
          active={dialogStore.config.open && dialogStore.config.activeTab === "scheduled"}
          onClick={() => void openConfigDialog("scheduled").catch(() => {})}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-expert-squads"
          icon="expert-squad"
          label={t("expert_squad.title")}
          description={t("work_ledger.tooltip.expert_squads")}
          active={
            dialogStore.config.open && ["expert-squad-install", "expert-squad"].includes(dialogStore.config.activeTab)
          }
          onClick={() => void openConfigDialog("expert-squad-install").catch(() => {})}
        />
        <SidebarEvolution />
        {(() => {
          let moreTriggerRef: HTMLButtonElement | undefined
          let pendingConfigSection: string | undefined
          return (
            <DropdownMenu.Root placement="bottom-start" fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                ref={(el: HTMLButtonElement) => {
                  moreTriggerRef = el
                }}
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                data-ui="work-ledger-more"
                class="sidebar-codex-action oc-navigation-row"
                aria-label={t("common.more")}
                title={t("common.more")}
              >
                <Icon name="more-horizontal" size="medium" />
                <span class="sidebar-codex-action-label">{t("common.more")}</span>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  onCloseAutoFocus={(event) => {
                    if (!pendingConfigSection) return
                    event.preventDefault()
                    const section = pendingConfigSection
                    pendingConfigSection = undefined
                    void openConfigDialog(section, { returnFocus: moreTriggerRef }).catch(() => {})
                  }}
                >
                  <DropdownMenu.Item as="button" type="button" onSelect={() => { pendingConfigSection = "archive" }}>
                    <Icon name="archive" />
                    {t("archive.title")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    disabled={!activeProjectDirectory()}
                    onSelect={startMulticaImportInCurrentDirectory}
                  >
                    <Icon name="download" />
                    {t("multica_import.sidebar_action")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item as="button" type="button" onSelect={() => { pendingConfigSection = "channel" }}>
                    <Icon name="config-channel" />
                    {t("channel.title")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item as="button" type="button" onSelect={() => { pendingConfigSection = "about" }}>
                    <Icon name="interaction-question" />
                    {t("about.title")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )
        })()}
      </nav>
      <nav class="sidebar-codex-static-nav sidebar-codex-settings-region" aria-label={t("config.title")}>
        <WorkLedgerNavigationAction
          data-ui="work-ledger-settings"
          icon="config-general"
          label={t("config.title")}
          description={t("work_ledger.tooltip.settings")}
          active={
            dialogStore.config.open &&
            !["scheduled", "expert-squad-install", "expert-squad"].includes(dialogStore.config.activeTab)
          }
          onClick={() => void openConfigDialog("general").catch(() => {})}
        />
      </nav>
      <div
        ref={(element) => { refs.projectsScrollRef = element }}
        class="work-ledger-projects-scroll"
        id="workLedgerProjectsScroll"
        data-ui="work-ledger-projects-scroll"
        on:keydown={tooltipInput.preferFocus}
        on:focusin={(event) => {
          if (event.target instanceof Element && event.target.matches(":focus-visible")) tooltipInput.preferFocus()
        }}
        onPointerMove={tooltipInput.trackPointer}
        onPointerDown={tooltipInput.trackPointer}
      >
        <Show when={pinnedProjects().length > 0}>
          <div class="work-ledger-section-title oc-section-heading">{t("work_ledger.pinned")}</div>
          <div class="work-ledger-pinned-groups" data-ui="work-ledger-pinned-groups">
            <For each={pinnedProjects()}>
              {(group) =>
                projectGroupView(
                  () => group,
                  "work-ledger-pinned-project-group",
                  true,
                  isImplicitProjectDirectory(group.directory),
                )
              }
            </For>
          </div>
        </Show>
        <div class="work-ledger-projects-toolbar" data-ui="work-ledger-projects-toolbar">
          <div ref={(element) => { refs.projectsHeading = element }} class="work-ledger-section-title oc-section-heading" role="heading" aria-level={2} tabIndex={-1}>
            {t(settingsStore.workLedgerOrganization === "one-list" ? "work_ledger.title_one_list" : "work_ledger.title")}
          </div>
          <div class="work-ledger-projects-toolbar-actions">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-chrome="icon-action"
              data-ui="work-ledger-locate-current"
              title={t(canLocate() ? "work_ledger.locate_current" : "work_ledger.locate_unavailable")}
              aria-label={t("work_ledger.locate_current")}
              disabled={Boolean(error()) || !canLocate()}
              aria-disabled={loading() || undefined}
              aria-busy={loading() || undefined}
              onClick={(event) => locateCurrentWork(event.currentTarget)}
            >
              <Icon name="locate-current" />
            </Button>
            <DropdownMenu.Root placement="bottom-start" gutter={6} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="work-ledger-organize-trigger"
                title={t("work_ledger.organize")}
                aria-label={t("work_ledger.organize")}
              >
                <Icon name="more-horizontal" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="work-ledger-toolbar-menu" data-ui="work-ledger-organize-menu">
                  <DropdownMenu.RadioGroup<WorkLedgerOrganization>
                    class="work-ledger-toolbar-menu-group"
                    aria-labelledby={layoutHeadingID}
                    value={settingsStore.workLedgerOrganization}
                    onChange={(value) => void updateWorkLedgerOrganization(value)}
                  >
                    <div id={layoutHeadingID} class="work-ledger-toolbar-menu-heading oc-section-heading">
                      {t("work_ledger.organization.label")}
                    </div>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-organization-by-project"
                        value="by-project"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerOrganization === "by-project")}
                        <span>{t("work_ledger.organization.by_project")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-organization-by-project-tooltip"
                          heading={t("work_ledger.organization.by_project")}
                          description={t("work_ledger.tooltip.organization.by_project")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-organization-one-list"
                        value="one-list"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerOrganization === "one-list")}
                        <span>{t("work_ledger.organization.one_list")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-organization-one-list-tooltip"
                          heading={t("work_ledger.organization.one_list")}
                          description={t("work_ledger.tooltip.organization.one_list")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </DropdownMenu.RadioGroup>
                  <DropdownMenu.RadioGroup<WorkLedgerSort>
                    class="work-ledger-toolbar-menu-group"
                    aria-labelledby={sortHeadingID}
                    value={settingsStore.workLedgerSort}
                    onChange={(value) => void updateWorkLedgerSort(value)}
                  >
                    <div id={sortHeadingID} class="work-ledger-toolbar-menu-heading oc-section-heading">
                      {t("work_ledger.sort_by")}
                    </div>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-sort-priority"
                        value="priority"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerSort === "priority")}
                        <span>{t("work_ledger.sort.priority")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-sort-priority-tooltip"
                          heading={t("work_ledger.sort.priority")}
                          description={t("work_ledger.tooltip.sort.priority")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-sort-updated"
                        value="updated"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerSort === "updated")}
                        <span>{t("work_ledger.sort.updated")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-sort-updated-tooltip"
                          heading={t("work_ledger.sort.updated")}
                          description={t("work_ledger.tooltip.sort.updated")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-sort-manual"
                        value="manual"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerSort === "manual")}
                        <span>{t("work_ledger.sort.manual")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-sort-manual-tooltip"
                          heading={t("work_ledger.sort.manual")}
                          description={t("work_ledger.tooltip.sort.manual")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <DropdownMenu.Root placement="bottom-start" gutter={6} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="work-ledger-create-trigger"
                title={t("work_ledger.create")}
                aria-label={t("work_ledger.create")}
              >
                <Icon name="plus" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  class="work-ledger-toolbar-menu work-ledger-create-menu"
                  data-ui="work-ledger-create-menu"
                  onCloseAutoFocus={finishCreateMenuClose}
                >
                  <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                    <Tooltip.Trigger
                      as={WorkLedgerMenuButtonItem}
                      type="button"
                      class="work-ledger-toolbar-menu-item"
                      data-ui="work-ledger-start-from-scratch"
                      onSelect={prepareStartFromScratch}
                    >
                      <Icon name="plus" size="medium" />
                      <span>{t("work_ledger.create.from_scratch")}</span>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.ExplainerContent
                        data-ui="work-ledger-start-from-scratch-tooltip"
                        heading={t("work_ledger.create.from_scratch")}
                        description={t("work_ledger.tooltip.create.from_scratch")}
                      />
                    </Tooltip.Portal>
                  </Tooltip.Root>
                  <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                    <Tooltip.Trigger
                      as={WorkLedgerMenuButtonItem}
                      type="button"
                      class="work-ledger-toolbar-menu-item"
                      data-ui="work-ledger-use-existing-folder"
                      onSelect={() => {
                        void browseDirectory().catch((cause) => {
                          reportError({
                            id: "work-ledger:browse-directory",
                            title: t("common.error"),
                            message: cause instanceof Error ? cause.message : String(cause),
                            details: formatErrorDetails(cause),
                          })
                        })
                      }}
                    >
                      <Icon name="folder" size="medium" />
                      <span>{t("work_ledger.create.existing_folder")}</span>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.ExplainerContent
                        data-ui="work-ledger-use-existing-folder-tooltip"
                        heading={t("work_ledger.create.existing_folder")}
                        description={t("work_ledger.tooltip.create.existing_folder")}
                      />
                    </Tooltip.Portal>
                  </Tooltip.Root>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
        <LedgerList
          items={settingsStore.workLedgerOrganization === "by-project" ? unpinnedGroups() : oneListGroups}
          loading={loading()}
          loadingLabel={t("work_ledger.loading")}
          error={error()}
          emptyLabel={t("work_ledger.empty")}
          retryLabel={t("common.retry")}
          retryRef={(button) => { refs.listRetryButton = button }}
          onRetry={() => void reload()}
          revealItem={revealGroup()}
          onRevealReady={finishLocate}
          onExpansionFocus={focusFirstExpandedProject}
        >
          {(group) =>
            projectGroupView(
              () => group,
              "work-ledger-project-group",
              settingsStore.workLedgerOrganization === "by-project",
              isImplicitProjectDirectory(group.directory),
            )
          }
        </LedgerList>
        <Show when={settingsStore.workLedgerOrganization === "by-project" && recentGroup().items.length > 0}>
          <section class="work-ledger-recents" aria-label={t("work_ledger.recents")}>
            <div class="work-ledger-section-title oc-section-heading">{t("work_ledger.recents")}</div>
            {projectGroupView(recentGroup, "work-ledger-recents", false)}
          </section>
        </Show>
      </div>
    </div>
  )
}
