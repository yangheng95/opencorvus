import { compactConversationSession } from "../services/conversation-session"
import { currentOpenCorvusVariant } from "../services/task"
import { formatLocalizedSessionTitle, isPendingDefaultConversationTitle } from "../utils/session-title"
import { createOverlayState } from "./overlay-state"
import { App } from "../components/App"
import {
  primaryWorkspaceSurface,
  refreshWorkLedgerViews,
  panelComposerDraftKey,
  conversationSubmitActive,
  composerIntent,
  missionSubmitActive,
  primaryCenterPanel,
  setPrimaryWorkspaceSurface,
  workLedgerListRefreshToken,
  missionBoardRefreshToken,
  quoteInMain,
  acceptedComposerSubmissionRevision,
  selectedSubagentSessionID,
  setAcceptedComposerSubmissionRevision,
  missionLauncherSubmitting,
  expertSquadLauncherSubmitting,
  setExpertSquadLauncherSubmitting,
  logOpen,
  setLogOpen,
  sideChatSource,
} from "./composer-runtime"
import { rightDockOpen, rightDockActiveTabID, setRightDockVisible, rightDockActiveTab } from "../store/right-dock"
import { MissionBoard } from "../components/MissionBoard"
import { ArtifactSpace } from "../components/ArtifactSpace"
import {
  jumpToArtifactSpaceSource,
  openArtifactSpace,
  quoteArtifactSpaceItemInChat,
} from "./artifact-space-actions"
import {
  missionBoardProjectDirectories,
  openExpertSquadMarketForProject,
  searchProjectMarketExpertSquads,
  installMissionMarketExpertSquad,
  openMissionMarketExpertSquad,
  createMissionBoardDraft,
  createMissionBoardWithAI,
  dispatchMissionBoardDraft,
  confirmDeleteMissionBoardMission,
  deleteMissionBoardMission,
  openWorkLedgerMission,
  selectWorkLedgerProject,
  copyActiveConversationDebug,
  setActiveWorkLedgerItemPinned,
  renameActiveWorkLedgerItem,
  archiveActiveWorkLedgerItem,
  forkWorkLedgerChat,
  openMissionBoard,
  selectWorkLedgerTask,
  openWorkLedgerChat,
  abortWorkLedgerMission,
  downloadWorkLedgerMission,
  renameWorkLedgerMission,
  archiveWorkLedgerMission,
  cancelWorkLedgerTask,
  downloadWorkLedgerTask,
  renameWorkLedgerTask,
  archiveWorkLedgerTask,
  openWorkLedgerProjectDirectory,
  renameWorkLedgerProject,
  promoteWorkLedgerAnonymousProject,
  startWorkLedgerMulticaImport,
  deleteWorkLedgerProject,
  stopWorkLedgerChat,
  renameWorkLedgerChat,
  archiveWorkLedgerChat,
} from "./work-ledger-actions"
import {
  activeDirectory,
  browseDirectory,
  resolveGlobalComposerProject,
  requestWorkspaceSelection,
  resolveGlobalComposerSubmissionContext,
  ownsWorkspaceSelection,
} from "../services/workspace"
import { runUserNavigation, persistMainSettings, runMainAsync } from "./diagnostics"
import { getHostTransport } from "../services/host-transport-runtime"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent } from "../services/api"
import {
  openMissionWithUILifecycle,
  selectTaskWithUILifecycle,
  openGlobalComposer,
  selectConversationWithUILifecycle,
  openAutomationSession,
  handleComposerIntentChange,
  assertUserNavigationCurrent,
  openMissionSession,
} from "./navigation"
import { editMissionDraft, wakeMission } from "../services/mission"
import { messageStore } from "../store/messages"
import { projectComposerIntent, rememberProjectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore, setSettingsStore } from "../store/settings"
import {
  conversationSourceExperience,
  isConversationSource,
  createConversationSession,
  createGlobalConversationSession,
} from "../services/conversation-session"
import {
  conversationExperienceFromProductPillar,
  resolveComposerIntentRoute,
  visibleComposerReferences,
} from "@opencorvus-ai/transport-protocol"
import { boardStore, activeTaskID, activeSessionID, setBoardStore } from "../store/board"
import { workLedgerActiveItem } from "../services/work-ledger"
import { t } from "../utils/i18n"
import { Button } from "../components/ui/Button"
import { sidebarCollapsedForLayout, sidebarNeedsReadingSpace, setNarrowSidebarExpanded } from "./layout"
import { batch } from "solid-js"
import { Icon } from "../components/ui/Icon"
import { WorkLedger } from "../components/WorkLedger"
import { closeConfigDialog } from "../services/config-dialog-control"
import { MailboxPanel } from "../components/MailboxPanel"
import { QuotationSelection } from "../components/QuotationSelection"
import {
  requestSideChat,
  openSubagentConversation,
  resetCenterWorkbenchToPrimaryPanel,
  openRightDockPanel,
  openProjectFiles,
  openOrFocusTerminalTab,
  openWorkspaceSearchPanel,
  openBlankBrowserTab,
  reopenLastClosedRightDockTab,
  openRightDockAddMenu,
} from "./dock"
import { Conversation } from "../components/Conversation"
import { ChatComposer } from "../components/ChatComposer"
import { canComposeChat, panelMessage, panelSlashCommand } from "../services/chat"
import { ComposerCommandError, loadServerSlashCommands, requireServerSlashCommand } from "../services/composer-command"
import { composerReferenceCatalogError } from "../services/composer-expert-squad-catalog"
import {
  retryComposerReferenceCatalog,
  searchComposerExpertSquads,
  searchComposerMarketExpertSquads,
  installComposerMarketExpertSquad,
} from "./expert-catalog"
import { composerReferenceCatalogRequestKey, composerReferenceCatalogScopeKey } from "../services/expert-squad-scope"
import { optionalConversationSourceDirectory } from "../services/conversation"
import { moveComposerDraft, workspaceComposerDraftKey } from "../services/composer-draft"
import { resolveComposerSubmitRoute } from "../services/composer-submit-route"
import { appStore } from "../store/app"
import { dialogStore } from "../store/dialog"
import { isMissionSessionSource } from "./work-ledger-stream"
import { WorkspacePanels } from "./WorkspacePanels"
import { LogViewer } from "../components/LogViewer"

export function OverlayRoot() {
  const state = createOverlayState()
  const {
    taskBrowserPreview,
    selection,
    selectionRead,
    readableSelectedItem,
    activeComposerContext,
    selectedItem,
    selectionReadError,
    openArchivedItem,
    stopOwner,
    composerStopAction,
    selectionUnavailable,
    selectedArchived,
    archivedComposerReason,
    composerUnavailableReason,
    retrySelectionRead,
    restoringSelection,
    restoreFailure,
    restoreSelection,
    homeActive,
    composerExpertSquadCatalog,
    composerLaunchContext,
  } = state
  return (
    <App
      primarySurface={primaryWorkspaceSurface}
      sideChatVisible={rightDockOpen() && rightDockActiveTabID() === "side-chat"}
      missionBoard={
        <MissionBoard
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
          onQuoteInChat={(item) =>
            runUserNavigation("artifact-space.quote-in-chat", () => quoteArtifactSpaceItemInChat(item))
          }
        />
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
      onSelectChat={(sessionID, directory, experience) =>
        selectConversationWithUILifecycle(sessionID, directory, experience)
      }
      conversationExperience={() =>
        conversationSourceExperience() ??
        (conversationSubmitActive()
          ? conversationExperienceFromProductPillar(composerIntent().productPillar)
          : undefined)
      }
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
              ? formatLocalizedSessionTitle(activeItem.title, {
                  experience: activeItem.kind === "chat" ? activeItem.experience : undefined,
                  pendingDefaultTitle: activeItem.kind === "chat" && isPendingDefaultConversationTitle(activeItem),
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
              setPrimaryWorkspaceSurface("conversation")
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
          onSelectMission={(row) => runUserNavigation("work-ledger.select-mission", () => openWorkLedgerMission(row))}
          onSelectTask={(row) => runUserNavigation("work-ledger.select-task", () => selectWorkLedgerTask(row))}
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
            onComposerIntentChange={(intent) =>
              runUserNavigation("composer.mode-change", () => handleComposerIntentChange(intent))
            }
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
      composer={(onGoal, goalHud) => (
        <ChatComposer
          onGoal={onGoal()}
          goalHud={goalHud}
          onAcceptedSubmit={() => setAcceptedComposerSubmissionRevision((revision) => revision + 1)}
          onSideChat={
            sideChatSource()
              ? async (prompt, sourceDraft) => requestSideChat(undefined, prompt, sourceDraft)
              : undefined
          }
          onForkConversation={
            readableSelectedItem()?.kind === "chat" && !selectedArchived() && !selectionReadError()
              ? async (prompt, sourceDraft) => {
                  const item = readableSelectedItem()
                  if (!item || item.kind !== "chat" || item.archived !== undefined) {
                    throw new ComposerCommandError({
                      code: "chat_required",
                      command: "fork",
                      message: "fork.error.chat_required",
                    })
                  }
                  await runUserNavigation("composer.fork-chat", () =>
                    forkWorkLedgerChat(item, {
                      initialDraft: prompt,
                      sourceDraft,
                    }),
                  )
                }
              : undefined
          }
          onCompactConversation={
            readableSelectedItem()?.kind === "chat" && !selectedArchived() && !selectionReadError()
              ? async () => {
                  const item = readableSelectedItem()
                  if (!item || item.kind !== "chat" || item.archived !== undefined) {
                    throw new ComposerCommandError({
                      code: "failed",
                      command: "compact",
                      message: t("chat.compact.unavailable"),
                    })
                  }
                  const model = appStore.composerModel.trim() || String(appStore.config?.model || "").trim()
                  await compactConversationSession({
                    sessionID: item.sessionID,
                    directory: item.directory,
                    model,
                  })
                }
              : undefined
          }
          availability={
            !canComposeChat() || selectionUnavailable() || selectedArchived()
              ? "unavailable"
              : !activeTaskID() && !activeSessionID() && (missionLauncherSubmitting() || expertSquadLauncherSubmitting())
                ? "submitting"
                : "ready"
          }
          unavailableReason={composerUnavailableReason()}
          stopAction={composerStopAction()}
          stopping={stopOwner.pending()}
          draftKey={panelComposerDraftKey()}
          placeholder={
            archivedComposerReason() ??
            (missionSubmitActive()
              ? t("mission.launcher.placeholder")
              : conversationSubmitActive()
                ? composerIntent().productPillar === "work"
                  ? t("work.launcher.placeholder")
                  : t("coding_assistant.launcher.placeholder")
                : undefined)
          }
          textareaDataUI={
            missionSubmitActive()
              ? "mission-composer-input"
              : conversationSubmitActive()
                ? composerIntent().productPillar === "work"
                  ? "work-composer-input"
                  : "coding-assistant-composer-input"
                : undefined
          }
          sendDataUI={
            missionSubmitActive()
              ? "mission-composer-submit"
              : conversationSubmitActive()
                ? composerIntent().productPillar === "work"
                  ? "work-composer-submit"
                  : "coding-assistant-composer-submit"
                : undefined
          }
          skills={
            composerIntent().conversationTarget === "chat"
              ? composerExpertSquadCatalog().chatSkills
              : composerExpertSquadCatalog().skills
          }
          missionSkills={composerExpertSquadCatalog().missionSkills}
          referenceCatalogError={composerReferenceCatalogError(composerExpertSquadCatalog())}
          onReferenceCatalogRetry={retryComposerReferenceCatalog}
          expertSquads={composerExpertSquadCatalog().squads}
          expertSquadSearch={composerExpertSquadCatalog().search}
          referenceCatalogKey={composerReferenceCatalogRequestKey(composerIntent().productPillar)}
          referenceCatalogScopeKey={composerReferenceCatalogScopeKey(composerIntent().productPillar)}
          onExpertSquadQuery={searchComposerExpertSquads}
          onMarketExpertSquadQuery={searchComposerMarketExpertSquads}
          onInstallMarketExpertSquad={installComposerMarketExpertSquad}
          onInstallMoreExpertSquads={() =>
            void runUserNavigation("expert-squad.open-market", () => openExpertSquadMarketForProject())
          }
          activeExpertSquadPackage={composerExpertSquadCatalog().activePackage}
          conversationActive={Boolean(activeTaskID() || activeSessionID())}
          launchContext={composerLaunchContext()}
          conversationExperience={conversationSourceExperience()}
          composerIntent={composerIntent()}
          activeComposerContext={activeComposerContext()}
          sessionInbox={(() => {
            const sessionID = activeSessionID()
            const source = boardStore.selectedSource
            if (
              !sessionID ||
              source?.kind !== "session" ||
              source.id !== sessionID ||
              selectedArchived() ||
              selectionReadError()
            ) {
              return undefined
            }
            const directory = (optionalConversationSourceDirectory(source) ?? activeDirectory()).trim()
            return directory ? { sessionID, directory } : undefined
          })()}
          onComposerIntentChange={(intent) =>
            runUserNavigation("composer.mode-change", () => handleComposerIntentChange(intent))
          }
          resolveAttachmentDirectory={(selectionEpoch, authority) => {
            assertApiAuthorityCurrent(authority)
            const intent = { ...composerIntent() }
            const needsProject = !activeDirectory().trim()
            const sourceDraftKey = panelComposerDraftKey()
            const operation = resolveGlobalComposerProject({ kind: "attachment", selectionEpoch, authority })
            return {
              ...operation,
              promise: operation.promise.then((resolution) => {
                assertApiAuthorityCurrent(authority)
                assertUserNavigationCurrent(resolution.selectionEpoch)
                const { directory } = resolution
                if (needsProject)
                  runMainAsync("composer.remember-attachment-project", () =>
                    rememberProjectComposerIntent(directory, intent),
                  )
                const targetDraftKey = panelComposerDraftKey()
                moveComposerDraft(sourceDraftKey, targetDraftKey)
                return resolution
              }),
            }
          }}
          onSubmit={async (text, attachments, webSearch, directives, submission, authority) => {
            assertApiAuthorityCurrent(authority)
            const sourceDraftKey = panelComposerDraftKey()
            submission.onScope(sourceDraftKey, boardStore.selectEpoch)
            const submittedIntent = { ...composerIntent() }
            const submittedWithoutProject = !activeDirectory().trim()
            const submitRoute = resolveComposerSubmitRoute(directives)
            const intentRoute = resolveComposerIntentRoute(composerIntent(), submitRoute.kind === "mission")
            const metadata = webSearch ? { web_search: true } : {}
            const slashCommand = directives.slashCommand
            const sendCommand = (command: NonNullable<typeof slashCommand>) => panelSlashCommand({
              command: command.name,
              arguments: command.arguments,
              quotationText: command.quotationText,
              foregroundBusy: composerStopAction()?.scope === "conversation",
              attachments,
              metadata,
              onDispatch: submission.onDispatch,
              authority,
              composerDraftKey: panelComposerDraftKey(),
              onAccepted: submission.onAccepted,
            })
            if (intentRoute.kind === "mission" && (submitRoute.kind === "mission" || missionSubmitActive())) {
              if (slashCommand) {
                throw new ComposerCommandError({
                  code: "unavailable",
                  command: slashCommand.name,
                  message: `Slash command /${slashCommand.name} is not available in Mission mode.`,
                })
              }
              setExpertSquadLauncherSubmitting(true)
              try {
                const admission = await requestWorkspaceSelection("project-launch")
                assertApiAuthorityCurrent(authority)
                if (admission.kind === "unchanged") throw new DOMException("Mission submission cancelled", "AbortError")
                const selectionEpoch = admission.epoch
                submission.onScope(sourceDraftKey, selectionEpoch)
                let context: Awaited<ReturnType<typeof resolveGlobalComposerSubmissionContext>>
                try {
                  context = await resolveGlobalComposerSubmissionContext(selectionEpoch, authority)
                } finally {
                  if (isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch)) {
                    moveComposerDraft(sourceDraftKey, panelComposerDraftKey())
                    submission.onScope(panelComposerDraftKey(), selectionEpoch)
                  }
                }
                const { directory, model, variant } = context
                if (!ownsWorkspaceSelection(selectionEpoch))
                  throw new DOMException("Mission submission superseded", "AbortError")
                resetCenterWorkbenchToPrimaryPanel("mission", admission.retainedProjectFiles)
                const result = await wakeMission({
                  authority,
                  directory,
                  text,
                  attachments,
                  model,
                  variant,
                  productPillar: intentRoute.productPillar,
                  expertSquadIDs: submitRoute.kind === "mission" ? submitRoute.expertSquadIDs : undefined,
                  composerDraftKey: panelComposerDraftKey(),
                  onDispatch: submission.onDispatch,
                  onAccepted: submission.onAccepted,
                })
                if (!isApiAuthorityCurrent(authority)) return result
                await openMissionSession(result, directory, selectionEpoch, authority)
                if (!isApiAuthorityCurrent(authority)) return result
                if (submittedWithoutProject)
                  runMainAsync("composer.remember-created-project", () =>
                    rememberProjectComposerIntent(directory, submittedIntent),
                  )
                refreshWorkLedgerViews()
                return result
              } finally {
                if (isApiAuthorityCurrent(authority)) setExpertSquadLauncherSubmitting(false)
              }
            }
            if (conversationSubmitActive()) {
              const model = appStore.composerModel || undefined
              const variant = currentOpenCorvusVariant()
              const admission = await requestWorkspaceSelection("project-launch")
              assertApiAuthorityCurrent(authority)
              if (admission.kind === "unchanged")
                throw new DOMException("Conversation submission cancelled", "AbortError")
              const selectionEpoch = admission.epoch
              submission.onScope(sourceDraftKey, selectionEpoch)
              resetCenterWorkbenchToPrimaryPanel("chat", admission.retainedProjectFiles)
              const directory = activeDirectory().trim()
              const experience = intentRoute.kind === "conversation" ? intentRoute.experience : undefined
              if (!experience) throw new Error("Conversation submit resolved without a conversation experience")
              if (slashCommand && directory) {
                const catalog = await loadServerSlashCommands(directory, authority)
                assertApiAuthorityCurrent(authority)
                requireServerSlashCommand(catalog, slashCommand.name)
              }
              if (directory) {
                await createConversationSession({
                  authority,
                  selectionEpoch,
                  directory,
                  experience,
                  model,
                  variant,
                  composerDraftKey: sourceDraftKey,
                  onSessionCreated: (id) => submission.onScope(workspaceComposerDraftKey("", id, ""), selectionEpoch),
                })
              } else
                await createGlobalConversationSession({
                  authority,
                  selectionEpoch,
                  experience,
                  model,
                  variant,
                  composerDraftKey: sourceDraftKey,
                  onSessionCreated: (id) => submission.onScope(workspaceComposerDraftKey("", id, ""), selectionEpoch),
                })
              assertApiAuthorityCurrent(authority)
              if (!ownsWorkspaceSelection(selectionEpoch))
                throw new DOMException("Conversation submission superseded", "AbortError")
              if (submittedWithoutProject) {
                const createdDirectory = activeDirectory().trim()
                runMainAsync("composer.remember-created-project", () =>
                  rememberProjectComposerIntent(createdDirectory, submittedIntent),
                )
              }
              const result = slashCommand
                ? await sendCommand(slashCommand)
                : await panelMessage(text, attachments, metadata, submission.onDispatch, {
                    authority,
                    composerDraftKey: panelComposerDraftKey(),
                    onAccepted: submission.onAccepted,
                  })
              if (!isApiAuthorityCurrent(authority)) return result
              const source = boardStore.selectedSource
              if (
                source?.kind === "session" &&
                boardStore.board?.kind === "session" &&
                boardStore.board.sessionID === source.id
              ) {
                setBoardStore("board", "composerReferences", visibleComposerReferences(text))
              }
              refreshWorkLedgerViews()
              return result
            }
            const refreshMissionLedger = isMissionSessionSource()
            const result = slashCommand
              ? await sendCommand(slashCommand)
              : await panelMessage(text, attachments, metadata, submission.onDispatch, {
                  authority,
                  composerDraftKey: panelComposerDraftKey(),
                  onAccepted: submission.onAccepted,
                  queueLane: directives.queueLane,
                })
            if (!isApiAuthorityCurrent(authority)) return result
            if (refreshMissionLedger) refreshWorkLedgerViews()
            return result
          }}
        />
      )}
      rightDock={<WorkspacePanels state={state} />}
      onOpenRightDockPanel={openRightDockPanel}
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
