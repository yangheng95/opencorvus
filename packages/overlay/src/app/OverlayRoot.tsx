import { formatLocalizedSessionTitle, formatLocalizedSessionTitleParts, isPendingDefaultConversationTitle } from "../utils/session-title"
import { createOverlayState } from "./overlay-state"
import { App } from "../components/App"
import {
  primaryWorkspaceSurface, refreshWorkLedgerViews, panelComposerDraftKey, conversationSubmitActive,
  composerIntent, missionSubmitActive, primaryCenterPanel,
  workLedgerListRefreshToken, missionBoardRefreshToken, quoteInMain, acceptedComposerSubmissionRevision,
  selectedSubagentSessionID, logOpen, setLogOpen,
} from "./composer-runtime"
import { rightDockOpen, rightDockActiveTabID, setRightDockVisible, rightDockActiveTab } from "../store/right-dock"
import { MissionBoard } from "../components/MissionBoard"
import { ArtifactSpace } from "../components/ArtifactSpace"
import { jumpToArtifactSpaceSource, openArtifactSpace, quoteArtifactSpaceItemInChat } from "./artifact-space-actions"
import {
  missionBoardProjectDirectories, openExpertSquadMarketForProject, searchProjectMarketExpertSquads,
  installMissionMarketExpertSquad, openMissionMarketExpertSquad, createMissionBoardDraft,
  createMissionBoardWithAI, dispatchMissionBoardDraft, confirmDeleteMissionBoardMission,
  deleteMissionBoardMission, openWorkLedgerMission, selectWorkLedgerProject, copyActiveConversationDebug,
  setActiveWorkLedgerItemPinned, renameActiveWorkLedgerItem, archiveActiveWorkLedgerItem, forkWorkLedgerChat,
  openConversationsSurface, openMissionBoard, selectWorkLedgerTask, openWorkLedgerChat, abortWorkLedgerMission,
  downloadWorkLedgerMission, renameWorkLedgerMission, archiveWorkLedgerMission, cancelWorkLedgerTask,
  downloadWorkLedgerTask, renameWorkLedgerTask, archiveWorkLedgerTask, openWorkLedgerProjectDirectory,
  renameWorkLedgerProject, promoteWorkLedgerAnonymousProject, startWorkLedgerMulticaImport,
  deleteWorkLedgerProject, stopWorkLedgerChat, renameWorkLedgerChat, archiveWorkLedgerChat,
} from "./work-ledger-actions"
import { activeDirectory, browseDirectory } from "../services/workspace"
import { runUserNavigation, persistMainSettings, runMainAsync } from "./diagnostics"
import { getHostTransport } from "../services/host-transport-runtime"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent } from "../services/api"
import {
  openMissionWithUILifecycle, selectTaskWithUILifecycle, openGlobalComposer, selectConversationWithUILifecycle,
  openAutomationSession, handleComposerIntentChangeWithEpoch,
} from "./navigation"
import { editMissionDraft } from "../services/mission"
import { messageStore } from "../store/messages"
import { projectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore, setSettingsStore } from "../store/settings"
import { conversationSourceExperience, isConversationSource } from "../services/conversation-session"
import { conversationExperienceFromProductPillar } from "@opencorvus-ai/transport-protocol"
import { boardStore, activeTaskID, activeSessionID } from "../store/board"
import { workLedgerActiveItem, workLedgerDisambiguatedItemTitle, workLedgerDisambiguatedItemTitleParts, type WorkLedgerMissionRow, type WorkLedgerTaskRow } from "../services/work-ledger"
import { t } from "../utils/i18n"
import { Button } from "../components/ui/Button"
import { sidebarCollapsedForLayout, sidebarNeedsReadingSpace, setNarrowSidebarExpanded } from "./layout"
import { batch, onCleanup } from "solid-js"
import { Icon } from "../components/ui/Icon"
import { WorkLedger } from "../components/WorkLedger"
import { closeConfigDialog } from "../services/config-dialog-control"
import { MailboxPanel } from "../components/MailboxPanel"
import { QuotationSelection } from "../components/QuotationSelection"
import {
  requestSideChat, openSubagentConversation, openRightDockPanel, presentRightDockPanel, openProjectFiles, openOrFocusTerminalTab,
  openWorkspaceSearchPanel, openBlankBrowserTab, reopenLastClosedRightDockTab, openRightDockAddMenu,
  registerConversationSurfaceNavigator,
} from "./dock"
import { Conversation } from "../components/Conversation"
import { dialogStore } from "../store/dialog"
import { WorkspacePanels } from "./WorkspacePanels"
import { LogViewer } from "../components/LogViewer"
import { createOverlayComposer } from "./OverlayComposer"

export function OverlayRoot() {
  onCleanup(registerConversationSurfaceNavigator(openConversationsSurface))
  const openLedgerWork = (row: WorkLedgerMissionRow | WorkLedgerTaskRow) =>
    row.kind === "mission"
      ? runUserNavigation("work-ledger.select-mission", () => openWorkLedgerMission(row))
      : runUserNavigation("work-ledger.select-task", () => selectWorkLedgerTask(row))
  const state = createOverlayState()
  const {
    taskBrowserPreview, selection, selectionRead, readableSelectedItem, selectedItem, selectionReadError,
    openArchivedItem, retrySelectionRead, restoringSelection, restoreFailure, restoreSelection, homeActive,
  } = state
  return (
    <App
      primarySurface={primaryWorkspaceSurface}
      sideChatVisible={rightDockOpen() && rightDockActiveTabID() === "side-chat"}
      missionBoard={
        <MissionBoard
          selectedSessionID={activeSessionID()}
          projectDirectories={missionBoardProjectDirectories()}
          defaultProjectDirectory={activeDirectory()}
          onInstallMoreExpertSquads={(directory) =>
            void runUserNavigation("expert-squad.open-market", () => openExpertSquadMarketForProject(directory))
          }
          onMarketExpertSquadQuery={searchProjectMarketExpertSquads}
          onInstallMarketExpertSquad={installMissionMarketExpertSquad}
          onOpenMarketExpertSquad={openMissionMarketExpertSquad}
          canOpenMarketWebPage={getHostTransport().capabilities.nativeCommands["open-url"]}
          onOpenMission={(mission) =>
            runUserNavigation("mission-board.open-mission", async () => {
              const authority = captureApiAuthority()
              const opener = document.activeElement
              const boardHadFocus = Boolean(opener?.closest("#centerWorkbenchMissionBoard"))
              await openMissionWithUILifecycle(mission, mission.directory)
              const focused = document.activeElement
              if (
                !boardHadFocus ||
                (focused !== opener && focused !== document.body) ||
                !isApiAuthorityCurrent(authority) ||
                primaryWorkspaceSurface() !== "conversation"
              )
                return
              const viewport = document.getElementById("chatScroll")
              if (viewport?.getClientRects().length && !viewport.closest('[inert], [hidden], [aria-hidden="true"]')) {
                viewport.focus({ preventScroll: true })
              }
            })
          }
          onOpenTask={(task) =>
            runUserNavigation("mission-board.open-task", () => selectTaskWithUILifecycle(task.id, task.directory))
          }
          onCreateManual={createMissionBoardDraft}
          onCreateWithAI={createMissionBoardWithAI}
          onDispatchMission={dispatchMissionBoardDraft}
          onEditMissionDraft={async (input) => {
            const authority = input.authority ?? captureApiAuthority()
            const title = await editMissionDraft({ ...input, authority })
            assertApiAuthorityCurrent(authority)
            refreshWorkLedgerViews({ sessionID: input.sessionID })
            return title
          }}
          onConfirmDeleteMission={confirmDeleteMissionBoardMission}
          onDeleteConfirmedMission={deleteMissionBoardMission}
        />
      }
      artifactSpace={
        <ArtifactSpace
          active={() => primaryWorkspaceSurface() === "space" && !dialogStore.config.open}
          projectDirectories={missionBoardProjectDirectories()}
          onJumpToSource={(item) =>
            runUserNavigation("artifact-space.jump-to-source", () => jumpToArtifactSpaceSource(item))
          }
          onQuoteInChat={(item, formatted) =>
            runUserNavigation("artifact-space.quote-in-chat", () => quoteArtifactSpaceItemInChat(item, formatted))
          }
        />
      }
      onOpenConversations={() =>
        runMainAsync("work-ledger.open-conversations", async () => {
          await closeConfigDialog()
          openConversationsSurface()
        })
      }
      onOpenMissionBoard={() =>
        runMainAsync("work-ledger.open-mission-board", async () => {
          await closeConfigDialog()
          openMissionBoard()
        })
      }
      onOpenSpace={() =>
        runMainAsync("artifact-space.open", async () => {
          await closeConfigDialog()
          openArtifactSpace()
        })
      }
      composerDraftKey={panelComposerDraftKey()}
      hasStagedAttachments={messageStore.chatAttachments.length > 0}
      onNewChat={() => openGlobalComposer(projectComposerIntent(settingsStore.serverUrl, activeDirectory()))}
      onSelectMission={openWorkLedgerMission}
      onSelectProject={selectWorkLedgerProject}
      onSelectTask={selectTaskWithUILifecycle}
      onOpenRelatedWork={openLedgerWork}
      onSelectChat={(sessionID, directory, experience) =>
        selectConversationWithUILifecycle(sessionID, directory, experience)
      }
      conversationExperience={() =>
        conversationSourceExperience() ??
        (conversationSubmitActive()
          ? conversationExperienceFromProductPillar(composerIntent().productPillar)
          : undefined)
      }
      conversationTitleParts={() => {
        settingsStore.locale
        if (missionSubmitActive() || conversationSubmitActive()) return undefined
        const selected = boardStore.selectedSource
        const activeItem =
          readableSelectedItem() ??
          (selected?.kind === "task"
            ? workLedgerActiveItem({ taskID: selected.id })
            : selected?.kind === "session"
              ? workLedgerActiveItem({ sessionID: selected.id })
              : null)
        if (!activeItem?.title) return undefined
        if (activeItem.kind === "task" || activeItem.kind === "mission") {
          return workLedgerDisambiguatedItemTitleParts(activeItem)
        }
        return formatLocalizedSessionTitleParts(activeItem.title, {
          experience: activeItem.experience,
          pendingDefaultTitle: isPendingDefaultConversationTitle(activeItem),
        })
      }}
      conversationTitle={() => {
        settingsStore.locale
        const selected = boardStore.selectedSource
        const activeItem =
          readableSelectedItem() ??
          (selected?.kind === "task"
            ? workLedgerActiveItem({ taskID: selected.id })
            : selected?.kind === "session"
              ? workLedgerActiveItem({ sessionID: selected.id })
              : null)
        return missionSubmitActive()
          ? t("mission.launcher.title")
          : conversationSubmitActive()
            ? composerIntent().productPillar === "work"
              ? t("work.launcher.title")
              : t("coding_assistant.launcher.title")
            : activeItem?.title
              ? activeItem.kind === "task" || activeItem.kind === "mission"
                ? workLedgerDisambiguatedItemTitle(activeItem)
                : formatLocalizedSessionTitle(activeItem.title, {
                    experience: activeItem.experience,
                    pendingDefaultTitle: isPendingDefaultConversationTitle(activeItem),
                  })
              : (primaryCenterPanel() === "mission"
                ? t("mission.title")
                : primaryCenterPanel() === "chat" || isConversationSource()
                  ? conversationSourceExperience() === "work" || composerIntent().productPillar === "work"
                    ? t("chat.composer_mode_work")
                    : t("chat.composer_mode_code")
                  : t("task.panel_title"))
      }}
      conversationItem={selectedItem}
      conversationReadError={selectionReadError}
      conversationReadRetained={() => selectionRead()?.kind === "unavailable" && !!readableSelectedItem()}
      conversationReadRetrying={!!selectionReadError() && selection.loading}
      onRetryConversationRead={retrySelectionRead}
      restoringConversation={restoringSelection()}
      conversationRestoreError={restoreFailure()}
      onRestoreConversation={() => restoreSelection()}
      onCopyConversationDebug={copyActiveConversationDebug}
      onConversationPinnedChange={(row, pinned) => setActiveWorkLedgerItemPinned(row, pinned)}
      onRenameConversationItem={(row) => renameActiveWorkLedgerItem(row)}
      onArchiveConversationItem={(row) => archiveActiveWorkLedgerItem(row)}
      onForkConversation={(row, isolation) =>
        runUserNavigation("chat.fork", () => forkWorkLedgerChat(row, { isolation }))
      }
      onOpenAutomationSession={openAutomationSession}
      onOpenArchivedItem={openArchivedItem}
      sidebarToggle={
        <Button
          variant="ghost"
          size="icon"
          tone="neutral"
          type="button"
          data-ui="titlebar-sidebar-toggle"
          data-chrome="icon-action"
          title={t(sidebarCollapsedForLayout() ? "titlebar.sidebar_show" : "titlebar.sidebar_hide")}
          aria-label={t(sidebarCollapsedForLayout() ? "titlebar.sidebar_show" : "titlebar.sidebar_hide")}
          aria-controls="sidebar workspaceMain"
          aria-expanded={!sidebarCollapsedForLayout()}
          onClick={() => {
            const show = sidebarCollapsedForLayout()
            const narrow = sidebarNeedsReadingSpace()
            if (narrow && !rightDockOpen()) {
              setNarrowSidebarExpanded(show)
              return
            }
            batch(() => {
              if (show && narrow) setRightDockVisible(false)
              setNarrowSidebarExpanded(show)
              setSettingsStore("sidebarCollapsed", !show)
            })
            persistMainSettings("settings.persist-sidebar-collapse", "sidebarCollapsed")
          }}
        >
          <Icon name="panel-left" />
        </Button>
      }
      leftPanelActions={
        <Button
          variant="ghost"
          size="icon"
          tone="neutral"
          type="button"
          data-ui="left-panel-open-project"
          data-chrome="icon-action"
          title={t("work_ledger.open_project")}
          aria-label={t("work_ledger.open_project")}
          onClick={() => runMainAsync("projects.open-folder", () => browseDirectory())}
        >
          <Icon name="project-add" size="medium" />
        </Button>
      }
      workLedger={
        <WorkLedger
          primarySurface={primaryWorkspaceSurface()}
          onOpenConversations={() =>
            runMainAsync("work-ledger.open-conversations", async () => {
              await closeConfigDialog()
              openConversationsSurface()
            })
          }
          selectedTaskID={activeTaskID()}
          selectedSessionID={activeSessionID()}
          refreshToken={workLedgerListRefreshToken()}
          missionBoardRefreshToken={missionBoardRefreshToken()}
          onOpenMissionBoard={() =>
            runMainAsync("work-ledger.open-mission-board", async () => {
              await closeConfigDialog()
              openMissionBoard()
            })
          }
          onOpenArtifactSpace={() =>
            runMainAsync("work-ledger.open-space", async () => {
              await closeConfigDialog()
              openArtifactSpace()
            })
          }
          onSelectMission={openLedgerWork}
          onSelectTask={openLedgerWork}
          onSelectChat={(row) => runUserNavigation("work-ledger.select-chat", () => openWorkLedgerChat(row))}
          onAbortMission={abortWorkLedgerMission}
          onDownloadMission={downloadWorkLedgerMission}
          onRenameMission={renameWorkLedgerMission}
          onArchiveMission={archiveWorkLedgerMission}
          onCancelTask={cancelWorkLedgerTask}
          onDownloadTask={downloadWorkLedgerTask}
          onRenameTask={renameWorkLedgerTask}
          onArchiveTask={archiveWorkLedgerTask}
          onCreateGlobalChat={() =>
            openGlobalComposer(projectComposerIntent(settingsStore.serverUrl, activeDirectory()))
          }
          onCreateChat={selectWorkLedgerProject}
          onOpenProjectDirectory={openWorkLedgerProjectDirectory}
          onRenameProject={renameWorkLedgerProject}
          onPromoteProject={promoteWorkLedgerAnonymousProject}
          onStartMulticaImport={(directory) =>
            runUserNavigation("work-ledger.multica-import", () => startWorkLedgerMulticaImport(directory))
          }
          onDeleteProject={deleteWorkLedgerProject}
          onSelectProject={selectWorkLedgerProject}
          onStopChat={stopWorkLedgerChat}
          onForkChat={(row, isolation) =>
            runUserNavigation("work-ledger.fork-chat", () => forkWorkLedgerChat(row, { isolation }))
          }
          onRenameChat={renameWorkLedgerChat}
          onArchiveChat={archiveWorkLedgerChat}
        />
      }
      mailbox={<MailboxPanel onSelectTask={selectTaskWithUILifecycle} />}
      conversation={(container) => (
        <QuotationSelection onQuote={quoteInMain} onSideChat={(quotation) => requestSideChat(quotation)}>
          <Conversation
            container={container}
            item={readableSelectedItem}
            selectionReadFailed={!!selectionReadError()}
            homeActive={homeActive()}
            launcherIntent={composerIntent()}
            composerDraftKey={panelComposerDraftKey()}
            onComposerIntentChange={async (intent) => {
              let epoch: number | undefined
              await runUserNavigation("composer.mode-change", async () => {
                epoch = await handleComposerIntentChangeWithEpoch(intent)
              })
              return epoch
            }}
            acceptedSubmissionRevision={acceptedComposerSubmissionRevision()}
            activeSubagentSessionID={() =>
              rightDockOpen() && rightDockActiveTab()?.panel === "subagent" ? selectedSubagentSessionID() : ""
            }
            onOpenSubagentConversation={openSubagentConversation}
            onOpenMissionBoard={openMissionBoard}
          />
        </QuotationSelection>
      )}
      homeActive={homeActive()}
      composer={createOverlayComposer(state)}
      rightDock={<WorkspacePanels state={state} />}
      onOpenRightDockPanel={openRightDockPanel}
      onPresentRightDockPanel={presentRightDockPanel}
      onOpenProjectFiles={openProjectFiles}
      onOpenTerminal={openOrFocusTerminalTab}
      onOpenWorkspaceSearch={openWorkspaceSearchPanel}
      onNewBrowserTab={() => openBlankBrowserTab()}
      onReopenClosedRightDockTab={reopenLastClosedRightDockTab}
      taskBrowserPreview={taskBrowserPreview}
      onOpenSubagentConversation={openSubagentConversation}
      onOpenRightDockAddMenu={openRightDockAddMenu}
      logViewer={<LogViewer open={logOpen()} onClose={() => setLogOpen(false)} />}
    />
  )
}
