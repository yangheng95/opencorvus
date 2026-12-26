import { createSignal } from "solid-js"
import { createClipboardCopy } from "../components/ui/clipboard-copy"
import type { createOverlayState } from "./overlay-state"
import { RightDock, type RightDockTabBadge } from "../components/RightDock"
import {
  rightDockAddMenuOpen,
  rightDockTabs,
  rightDockOpen,
  rightDockExpanded,
  rightDockActiveTabID,
  rightDockSplitTabID,
  rightDockSplitRatio,
  openRightDockSplitTab,
  closeRightDockSplit,
  setRightDockSplitRatio,
  rightDockOtherClosableTabIDs,
  rightDockRightClosableTabIDs,
  rightDockAllClosableTabIDs,
  toggleRightDockTabPinned,
  reorderRightDockTab,
  rightDockClosedHistory,
  toggleRightDockExpanded,
  setRightDockVisible,
  setRightDockAddMenuOpen,
  rightDockOverflowMenuOpen,
  setRightDockOverflowMenuOpen,
  isRightDockPanelOpen,
  isRightDockTabVisible,
  rightDockSplitRole,
  updateRightDockTab,
} from "../store/right-dock"
import {
  openRightDockPanelInSplit,
  handleToggleRightDockSplit,
  handleSwapRightDockSplit,
  activateRightDockTab,
  openRightDockPanel,
  openBlankBrowserTab,
  openNewTerminalTab,
  closeRightDockTab,
  closeRightDockTabBatch,
  reopenLastClosedRightDockTab,
  handleRightDockTextShortcut,
  openWorkspaceSearchPanel,
  openProblemLocation,
  openBrowserPreviewFromMessage,
} from "./dock"
import {
  dirtyFileTabCount,
  saveAllDirtyFileTabs,
  isFileTabDirty,
  fileTabDisplayTitles,
  fileTargetForTab,
  requestFileExplorerFolder,
} from "../services/file-workbench"
import {
  browserPreviewPageTitles,
  browserPreviewTabUrls,
  setTerminalRenameRevisions,
  terminalRenameRevisions,
  setBrowserPreviewPageTitles,
  setBrowserPreviewTabUrls,
  sideChatSource,
  sideChatRequest,
  setSideChatRequest,
  quoteInMain,
  selectedSubagentSessionID,
  setSelectedSubagentSessionID,
} from "./composer-runtime"
import { terminalTabState } from "../services/pty"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { rightDockArtifactByTabID } from "../services/right-dock-artifact"
import { activeDirectory } from "../services/workspace"
import { fileIconName } from "../utils/file-icon"
import { workspaceProblems } from "../services/lsp"
import { problemCountLabel } from "../utils/problem-label"
import { t } from "../utils/i18n"
import { currentConversationFileChangeSource, reduceToolFileChangeGroups } from "../utils/file-change-summary"
import { currentChangeGroups } from "../services/diff"
import { activeReviewTabBadge } from "../services/review-focus"
import { boardStore, activeSessionID, activeBrowserPreviewTaskID } from "../store/board"
import { currentConversationDeliveryCount, ProjectDeliveriesPanel } from "../components/ProjectDeliveries"
import { cardTreeStore } from "../store/card-tree"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { isSubagentActivityRecord } from "../utils/subagent-presentation"
import { isAgentActivityTerminalStatus } from "../utils/agent-activity"
import { projectFileLocation, isWindowsPath, parentProjectPath } from "../utils/server-path"
import { captureApiAuthority } from "../services/api"
import { formatFileContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { openQuickOpenDialog } from "../components/QuickOpenDialog"
import { TabPanel } from "../components/ui/Tabs"
import { FileExplorerPanel } from "../components/FileExplorerPanel"
import { requestWorkspaceSearch } from "../services/workspace-search"
import { ProblemsPanel } from "../components/ProblemsPanel"
import { WorkspaceSearchPanel } from "../components/WorkspaceSearchPanel"
import { For, untrack, Show } from "solid-js"
import { TerminalPanel } from "../components/TerminalPanel"
import { FileChangesPanel } from "../components/FileChangesPanel"
import { BrowserPreviewPanel } from "../components/BrowserPreviewPanel"
import { ScreenshotBrowserPanel } from "../components/ScreenshotBrowserPanel"
import { SideChatPanel } from "../components/SideChatPanel"
import { clearComposerDraftRevision, reportDraftFailure } from "../services/composer-draft"
import { SubagentConversationPanel } from "../components/SubagentConversationPanel"
import { RequirementsBoardPanel, GoalsBoardPanel } from "../components/Board"
import { FileEditorPane } from "../components/FileEditorPane"
import { InteractiveArtifactPart } from "../components/InteractiveArtifactPart"
import { ConversationArtifactInspector } from "../components/ConversationArtifactInspector"

export function WorkspacePanels(props: { state: ReturnType<typeof createOverlayState> }) {
  const [clipboardText, setClipboardText] = createSignal("")
  const clipboard = createClipboardCopy({
    text: clipboardText,
    label: () => t("common.copy"),
    diagnosticID: "dock-tab",
  })
  const copyTabValue = (value: string) => {
    setClipboardText(value)
    void clipboard.copy()
  }
  const { setFileTextShortcutsByTabID, activeFileTextShortcuts, taskBrowserPreview } = props.state
  return (
    <RightDock
      addMenuOpen={rightDockAddMenuOpen}
      tabs={rightDockTabs}
      open={rightDockOpen}
      expanded={rightDockExpanded}
      active={rightDockActiveTabID}
      splitTabID={rightDockSplitTabID}
      splitRatio={rightDockSplitRatio}
      onSplitTab={(tabID) => {
        openRightDockSplitTab(tabID)
      }}
      onOpenInSplit={openRightDockPanelInSplit}
      onToggleSplit={handleToggleRightDockSplit}
      onCloseSplit={closeRightDockSplit}
      onSwapSplit={handleSwapRightDockSplit}
      onSplitRatioChange={setRightDockSplitRatio}
      dirtyFileCount={dirtyFileTabCount}
      onSaveAllDirty={saveAllDirtyFileTabs}
      onSelect={activateRightDockTab}
      onOpen={openRightDockPanel}
      onNewBrowserTab={openBlankBrowserTab}
      onNewTerminalTab={(tabID) => openNewTerminalTab(tabID)}
      onClose={closeRightDockTab}
      onCloseOtherTabs={(tabID) => closeRightDockTabBatch(rightDockOtherClosableTabIDs(tabID))}
      onCloseTabsToRight={(tabID) => closeRightDockTabBatch(rightDockRightClosableTabIDs(tabID))}
      onCloseAllTabs={() => closeRightDockTabBatch(rightDockAllClosableTabIDs())}
      savedClosableCount={() =>
        rightDockTabs().filter((tab) => tab.panel === "file" && !tab.pinned && !isFileTabDirty(tab.id)).length
      }
      onCloseSavedTabs={() =>
        closeRightDockTabBatch(
          rightDockTabs()
            .filter((tab) => tab.panel === "file" && !tab.pinned && !isFileTabDirty(tab.id))
            .map((tab) => tab.id),
        )
      }
      onTogglePin={toggleRightDockTabPinned}
      onReorderTab={reorderRightDockTab}
      canReopenClosedTab={() => rightDockClosedHistory().length > 0}
      onReopenClosedTab={reopenLastClosedRightDockTab}
      onToggleExpanded={toggleRightDockExpanded}
      onCloseDock={() => setRightDockVisible(false)}
      canNavigateTextFile={() => !!activeFileTextShortcuts()}
      onKeyDown={(event) => handleRightDockTextShortcut(event, activeFileTextShortcuts())}
      onAddMenuOpenChange={setRightDockAddMenuOpen}
      overflowMenuOpen={rightDockOverflowMenuOpen}
      onOverflowMenuOpenChange={setRightDockOverflowMenuOpen}
      titleForTab={(tab) => {
        if (tab.panel === "browser") return browserPreviewPageTitles()[tab.id]
        if (tab.panel === "terminal") return terminalTabState(tab.id)?.title
        if (tab.panel === "file") {
          const disambiguated = fileTabDisplayTitles().get(tab.id)
          if (disambiguated) return disambiguated
          const target = fileTargetForTab(tab.id)
          if (!target) return undefined
          const name = target.displayName || target.attachment?.filename || target.path
          return filePathLabel(name)
        }
        if (tab.panel === "artifact") return rightDockArtifactByTabID(tab.id)?.title
        return undefined
      }}
      tooltipForTab={(tab) => {
        if (tab.panel === "file") {
          const target = fileTargetForTab(tab.id)
          if (!target) return undefined
          return filePathLabel(target.sourceAbsolutePath || target.path)
        }
        if (tab.panel === "browser") {
          const title = browserPreviewPageTitles()[tab.id]
          const url = browserPreviewTabUrls()[tab.id] ?? tab.initialUrl
          return [title, url].filter(Boolean).join("\n") || undefined
        }
        if (tab.panel === "terminal") {
          const state = terminalTabState(tab.id)
          return [state?.title, activeDirectory().trim()].filter(Boolean).join(" · ") || undefined
        }
        return undefined
      }}
      iconForTab={(tab) => {
        if (tab.panel === "file") {
          const target = fileTargetForTab(tab.id)
          if (!target) return undefined
          const name = target.displayName || target.attachment?.filename || target.path
          return fileIconName(name, target.attachment?.mime)
        }
        if (tab.panel === "terminal") return terminalTabState(tab.id)?.profileIcon
        if (tab.panel === "artifact") return rightDockArtifactByTabID(tab.id)?.iconName
        return undefined
      }}
      badgeForTab={(tab): RightDockTabBadge | undefined => {
        if (tab.panel === "problems") {
          const { totalErrors, totalWarnings } = workspaceProblems(activeDirectory().trim())
          if (totalErrors || totalWarnings)
            return {
              dot: totalErrors ? "bad" : "warn",
              title: problemCountLabel(totalErrors, totalWarnings),
            }
        }
        if (tab.panel === "file") {
          return isFileTabDirty(tab.id) ? { dot: "warn", title: t("file_editor.unsaved") } : undefined
        }
        if (tab.panel === "terminal") {
          const state = terminalTabState(tab.id)
          if (!state) return undefined
          if (state.status === "running") return { dot: "good", title: t("terminal.status.running") }
          if (state.status === "starting") return { dot: "accent", title: t("terminal.status.starting") }
          if (state.status === "disconnected") return { dot: "bad", title: t("terminal.status.disconnected") }
          if (state.status === "error") return { dot: "bad", title: t("terminal.status.error") }
          return { dot: "muted", title: t("terminal.status.exited") }
        }
        if (tab.panel === "diff") {
          const dir = activeDirectory().trim()
          const activeBadge = activeReviewTabBadge()
          if (
            activeBadge &&
            activeBadge.directory === dir &&
            activeBadge.authorityRevision === captureApiAuthority().revision &&
            activeBadge.selectEpoch === boardStore.selectEpoch
          ) {
            return activeBadge.count > 0 ? { text: String(activeBadge.count) } : undefined
          }
          const source = currentConversationFileChangeSource()
          const agentChanges = source ? reduceToolFileChangeGroups(source.inputs, source.facts, source.directory) : []
          const files = new Set(
            [...agentChanges, ...currentChangeGroups()].flatMap((group) => group.changes.map((c) => c.file)),
          )
          if (files.size > 0) return { text: String(files.size) }
          if (dir && boardStore.vcsDirectory === dir && boardStore.vcs?.initialized) {
            const vcs = boardStore.vcs
            const dirtyCount = (vcs.modified ?? 0) + (vcs.staged ?? 0) + (vcs.untracked ?? 0) + (vcs.conflicts ?? 0)
            if (dirtyCount > 0) return { text: String(dirtyCount) }
          }
          return undefined
        }
        if (tab.panel === "deliveries") {
          const count = currentConversationDeliveryCount()
          if (count === undefined) return { dot: "accent" }
          return count > 0 ? { text: String(count) } : undefined
        }
        if (tab.panel === "screenshots") {
          const count = cardTreeStore.screenshotItems.length
          return count > 0 ? { text: String(count) } : undefined
        }
        if (tab.panel === "subagent") {
          const working = conversationAgentRecordsForSource(boardStore.selectedSource)
            .filter(isSubagentActivityRecord)
            .filter((r) => r.status !== "unobserved" && !isAgentActivityTerminalStatus(r.status)).length
          return working > 0 ? { dot: "accent", text: String(working) } : undefined
        }
        if (tab.panel === "goals") {
          const goals = boardStore.board?.goals
          if (!Array.isArray(goals) || goals.length === 0) return undefined
          const passed = goals.filter((item) => item?.acceptance?.accepted === true).length
          return { text: `${passed}/${goals.length}` }
        }
        if (tab.panel === "requirements") {
          const reqs = boardStore.board?.requirements
          if (!Array.isArray(reqs) || reqs.length === 0) return undefined
          const passed = reqs.filter((item) => item?.acceptance?.accepted === true).length
          return { text: `${passed}/${reqs.length}` }
        }
        return undefined
      }}
      canCopyTabPath={(tab) => {
        if (tab.panel !== "file") return false
        const target = fileTargetForTab(tab.id)
        return Boolean(target && !target.attachment)
      }}
      onCopyTabPath={(tab) => {
        const target = fileTargetForTab(tab.id)
        if (!target || target.attachment) return
        const rawPath = target.sourceAbsolutePath || projectFileLocation(target)
        const nativePath = isWindowsPath(rawPath) ? rawPath.replaceAll("/", "\\") : rawPath
        copyTabValue(nativePath)
      }}
      canCopyRelativeTabPath={(tab) => {
        if (tab.panel !== "file") return false
        const target = fileTargetForTab(tab.id)
        return Boolean(target && !target.attachment && !target.sourceAbsolutePath && target.path)
      }}
      onCopyRelativeTabPath={(tab) => {
        const target = fileTargetForTab(tab.id)
        if (!target || target.attachment || target.sourceAbsolutePath) return
        copyTabValue(target.path)
      }}
      canRevealTabInExplorer={(tab) => {
        if (tab.panel !== "file") return false
        const target = fileTargetForTab(tab.id)
        return Boolean(
          target && !target.attachment && !target.sourceAbsolutePath && target.directory === activeDirectory().trim(),
        )
      }}
      onRevealTabInExplorer={(tab) => {
        const target = fileTargetForTab(tab.id)
        if (!target || target.attachment || target.sourceAbsolutePath) return
        const origin =
          (document.activeElement instanceof HTMLElement ? document.activeElement : null) ??
          document.getElementById("rightDock") ??
          document.body
        requestFileExplorerFolder({
          directory: target.directory,
          authority: captureApiAuthority(),
          selectionEpoch: boardStore.selectEpoch,
          path: parentProjectPath(target.path, target.directory),
          origin,
        })
        openRightDockPanel("explorer")
      }}
      canReferenceTabInChat={(tab) => {
        if (tab.panel !== "file") return false
        const target = fileTargetForTab(tab.id)
        return Boolean(target && !target.attachment && target.path)
      }}
      onReferenceTabInChat={(tab) => {
        const target = fileTargetForTab(tab.id)
        if (!target || target.attachment) return
        const formatted = formatFileContextForChat({ path: target.sourceAbsolutePath || target.path })
        if (formatted) sendContextToChat(formatted)
      }}
      canRenameTerminalTab={(tab) => tab.panel === "terminal"}
      onRenameTerminalTab={(tab) => {
        activateRightDockTab(tab.id)
        setTerminalRenameRevisions((current) => ({
          ...current,
          [tab.id]: (current[tab.id] ?? 0) + 1,
        }))
      }}
      canCopyBrowserUrl={(tab) => {
        if (tab.panel !== "browser") return false
        return Boolean(browserPreviewTabUrls()[tab.id] ?? tab.initialUrl)
      }}
      onCopyBrowserUrl={(tab) => {
        const url = browserPreviewTabUrls()[tab.id] ?? tab.initialUrl
        if (url) copyTabValue(url)
      }}
      onQuickOpenFile={activeDirectory().trim() ? openQuickOpenDialog : undefined}
    >
      <TabPanel
        value="explorer"
        forceMount={isRightDockPanelOpen("explorer")}
        class="center-workbench-view"
        id="centerWorkbenchExplorer"
        data-workbench-view="explorer"
        data-open={String(isRightDockPanelOpen("explorer"))}
        data-active={String(isRightDockTabVisible("explorer"))}
        data-split-role={rightDockSplitRole("explorer")}
      >
        <div id="solidFileExplorerMount" class="center-workbench-activity sidebar-explorer-panel">
          <FileExplorerPanel
            active={() => isRightDockPanelOpen("explorer")}
            folderRevealVisible={() => isRightDockTabVisible("explorer")}
            directory={activeDirectory}
            onOpenSearchInFolder={(folderPath) => {
              const dir = activeDirectory().trim()
              if (!dir) return
              const clean = folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
              requestWorkspaceSearch({
                directory: dir,
                folderPath: clean,
                includeGlob: "",
                excludeGlob: "",
                openEditorsOnly: false,
              })
              openWorkspaceSearchPanel()
            }}
            onOpenInTerminal={(relativeDirectory) => {
              if (!activeDirectory().trim()) return
              const clean = relativeDirectory.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
              openNewTerminalTab(undefined, undefined, {
                ...(clean ? { initialRelativeDirectory: clean } : {}),
              })
            }}
          />
        </div>
      </TabPanel>
      <TabPanel
        value="problems"
        forceMount={isRightDockPanelOpen("problems")}
        class="center-workbench-view"
        id="centerWorkbenchProblems"
        data-workbench-view="problems"
        data-open={String(isRightDockPanelOpen("problems"))}
        data-active={String(isRightDockTabVisible("problems"))}
        data-split-role={rightDockSplitRole("problems")}
      >
        <div class="center-workbench-activity">
          <ProblemsPanel
            active={() => isRightDockTabVisible("problems")}
            directory={activeDirectory}
            onNavigateToLocation={openProblemLocation}
          />
        </div>
      </TabPanel>
      <TabPanel
        value="search"
        forceMount={isRightDockPanelOpen("search")}
        class="center-workbench-view"
        id="centerWorkbenchSearch"
        data-workbench-view="search"
        data-open={String(isRightDockPanelOpen("search"))}
        data-active={String(isRightDockTabVisible("search"))}
        data-split-role={rightDockSplitRole("search")}
      >
        <div id="solidWorkspaceSearchMount" class="center-workbench-activity workspace-search-activity">
          <WorkspaceSearchPanel active={() => isRightDockTabVisible("search")} directory={activeDirectory} />
        </div>
      </TabPanel>
      <For
        each={rightDockTabs()
          .filter((tab) => tab.panel === "terminal")
          .map((tab) => tab.id)}
      >
        {(tabID) => {
          const initialTab = untrack(() => rightDockTabs().find((item) => item.id === tabID))
          return (
            <TabPanel
              value={tabID}
              forceMount
              class="center-workbench-view"
              id={`centerWorkbenchTerminal-${tabID}`}
              data-workbench-view="terminal"
              data-open="true"
              data-active={String(isRightDockTabVisible(tabID))}
              data-split-role={rightDockSplitRole(tabID)}
            >
              <div class="center-workbench-activity terminal-dock-activity">
                <TerminalPanel
                  tabID={tabID}
                  initialProfileID={initialTab?.profileID}
                  existingPtyID={initialTab?.ptyID}
                  initialTitle={initialTab?.title}
                  initialRelativeDirectory={initialTab?.initialRelativeDirectory}
                  renameRequestRevision={() => terminalRenameRevisions()[tabID] ?? 0}
                  active={() => isRightDockTabVisible(tabID)}
                  directory={activeDirectory}
                  onNewTerminal={() => openNewTerminalTab()}
                  onOpenUrl={openBrowserPreviewFromMessage}
                  onSessionBound={({ ptyID, title, profileID }) => {
                    updateRightDockTab(tabID, {
                      ptyID,
                      title,
                      ...(profileID ? { profileID } : {}),
                    })
                  }}
                />
              </div>
            </TabPanel>
          )
        }}
      </For>
      <TabPanel
        value="diff"
        forceMount={isRightDockPanelOpen("diff")}
        class="center-workbench-view"
        id="centerWorkbenchDiff"
        data-workbench-view="diff"
        data-open={String(isRightDockPanelOpen("diff"))}
        data-active={String(isRightDockTabVisible("diff"))}
        data-split-role={rightDockSplitRole("diff")}
      >
        <div id="solidFileChangesMount" class="center-workbench-activity sidebar-file-changes-panel">
          <FileChangesPanel visible={() => isRightDockTabVisible("diff")} />
        </div>
      </TabPanel>
      <TabPanel
        value="browser"
        forceMount={rightDockTabs().some((tab) => tab.id === "browser")}
        class="center-workbench-view"
        id="centerWorkbenchBrowser"
        data-workbench-view="browser"
        data-open={String(isRightDockPanelOpen("browser"))}
        data-active={String(isRightDockTabVisible("browser"))}
        data-split-role={rightDockSplitRole("browser")}
      >
        <div id="solidBrowserPreviewMount" class="center-workbench-activity chat-browser-preview-activity">
          <BrowserPreviewPanel
            sessionID={() => activeSessionID() || undefined}
            tabID="browser"
            active={() => !rightDockOverflowMenuOpen() && isRightDockTabVisible("browser")}
            directory={activeDirectory}
            scrollElement={() => document.querySelector<HTMLElement>(".right-dock-body")}
            taskID={() => activeBrowserPreviewTaskID() || undefined}
            targetRead={taskBrowserPreview}
            onPageTitleChange={(title) => setBrowserPreviewPageTitles((current) => ({ ...current, browser: title }))}
          />
        </div>
      </TabPanel>
      <For
        each={rightDockTabs()
          .filter((tab) => tab.panel === "browser" && !tab.taskPreview)
          .map((tab) => tab.id)}
      >
        {(tabID) => {
          const initialTab = untrack(() => rightDockTabs().find((item) => item.id === tabID))
          return (
            <TabPanel
              value={tabID}
              forceMount
              class="center-workbench-view"
              id={`centerWorkbenchBrowser-${tabID}`}
              data-workbench-view="browser"
              data-open="true"
              data-active={String(isRightDockTabVisible(tabID))}
              data-split-role={rightDockSplitRole(tabID)}
            >
              <div class="center-workbench-activity chat-browser-preview-activity">
                <BrowserPreviewPanel
                  sessionID={() => activeSessionID() || undefined}
                  tabID={tabID}
                  initialUrl={initialTab?.initialUrl}
                  active={() => !rightDockOverflowMenuOpen() && isRightDockTabVisible(tabID)}
                  directory={activeDirectory}
                  scrollElement={() => document.querySelector<HTMLElement>(".right-dock-body")}
                  taskID={() => undefined}
                  onPageTitleChange={(title) =>
                    setBrowserPreviewPageTitles((current) => ({ ...current, [tabID]: title }))
                  }
                  onCurrentUrlChange={(url) => setBrowserPreviewTabUrls((current) => ({ ...current, [tabID]: url }))}
                />
              </div>
            </TabPanel>
          )
        }}
      </For>
      <TabPanel
        value="screenshots"
        forceMount={isRightDockPanelOpen("screenshots")}
        class="center-workbench-view"
        id="centerWorkbenchScreenshots"
        data-workbench-view="screenshots"
        data-open={String(isRightDockPanelOpen("screenshots"))}
        data-active={String(isRightDockTabVisible("screenshots"))}
        data-split-role={rightDockSplitRole("screenshots")}
      >
        <div id="solidScreenshotBrowserMount" class="center-workbench-activity screenshot-browser-activity">
          <ScreenshotBrowserPanel active={() => isRightDockPanelOpen("screenshots")} />
        </div>
      </TabPanel>
      <TabPanel
        value="side-chat"
        forceMount={isRightDockPanelOpen("side-chat")}
        class="center-workbench-view"
        id="centerWorkbenchSideChat"
        data-workbench-view="side-chat"
        data-open={String(isRightDockPanelOpen("side-chat"))}
        data-active={String(isRightDockTabVisible("side-chat"))}
        data-split-role={rightDockSplitRole("side-chat")}
      >
        <SideChatPanel
          source={sideChatSource()}
          request={sideChatRequest()}
          consumeRequest={(request) => {
            if (request.sourceDraft) void clearComposerDraftRevision(request.sourceDraft).catch(reportDraftFailure)
            setSideChatRequest((current) => (current === request ? undefined : current))
          }}
          onQuoteInMain={quoteInMain}
        />
      </TabPanel>
      <TabPanel
        value="subagent"
        forceMount
        class="center-workbench-view"
        id="centerWorkbenchSubagent"
        data-workbench-view="subagent"
        data-open={String(isRightDockPanelOpen("subagent"))}
        data-active={String(isRightDockTabVisible("subagent"))}
        data-split-role={rightDockSplitRole("subagent")}
      >
        <div id="solidSubagentConversationMount" class="center-workbench-activity subagent-conversation-activity">
          <SubagentConversationPanel
            active={() => !rightDockAddMenuOpen() && !rightDockOverflowMenuOpen() && isRightDockTabVisible("subagent")}
            sessionID={selectedSubagentSessionID}
            onSessionSelect={setSelectedSubagentSessionID}
          />
        </div>
      </TabPanel>
      <TabPanel
        value="requirements"
        forceMount={isRightDockPanelOpen("requirements")}
        class="center-workbench-view"
        id="centerWorkbenchRequirements"
        data-workbench-view="requirements"
        data-open={String(isRightDockPanelOpen("requirements"))}
        data-active={String(isRightDockTabVisible("requirements"))}
        data-split-role={rightDockSplitRole("requirements")}
      >
        <div id="solidRequirementsPanelMount" class="center-workbench-activity task-scope-activity">
          <RequirementsBoardPanel />
        </div>
      </TabPanel>
      <TabPanel
        value="goals"
        forceMount={isRightDockPanelOpen("goals")}
        class="center-workbench-view"
        id="centerWorkbenchGoals"
        data-workbench-view="goals"
        data-open={String(isRightDockPanelOpen("goals"))}
        data-active={String(isRightDockTabVisible("goals"))}
        data-split-role={rightDockSplitRole("goals")}
      >
        <div id="solidGoalsPanelMount" class="center-workbench-activity task-scope-activity">
          <GoalsBoardPanel />
        </div>
      </TabPanel>
      <TabPanel
        value="deliveries"
        forceMount={isRightDockPanelOpen("deliveries")}
        class="center-workbench-view"
        id="centerWorkbenchDeliveries"
        data-workbench-view="deliveries"
        data-open={String(isRightDockPanelOpen("deliveries"))}
        data-active={String(isRightDockTabVisible("deliveries"))}
        data-split-role={rightDockSplitRole("deliveries")}
      >
        <div class="center-workbench-activity">
          <ProjectDeliveriesPanel />
        </div>
      </TabPanel>
      <For
        each={rightDockTabs()
          .filter((tab) => tab.panel === "file")
          .map((tab) => tab.id)}
      >
        {(tabID) => (
          <TabPanel
            value={tabID}
            forceMount
            class="center-workbench-view"
            id={`centerWorkbenchFile-${tabID}`}
            data-workbench-view="file"
            data-open="true"
            data-active={String(isRightDockTabVisible(tabID))}
            data-split-role={rightDockSplitRole(tabID)}
          >
            <div class="center-workbench-activity chat-file-editor-activity file-editor-mount">
              <FileEditorPane
                tabID={tabID}
                onNavigateToLocation={openProblemLocation}
                onOpenProblems={() => openRightDockPanel("problems")}
                active={() => isRightDockTabVisible(tabID)}
                onCloseTab={() => closeRightDockTab(tabID)}
                onTextShortcutsChange={(shortcuts) => {
                  setFileTextShortcutsByTabID((current) => {
                    if (shortcuts) {
                      if (current[tabID] === shortcuts) return current
                      return { ...current, [tabID]: shortcuts }
                    }
                    if (!Object.hasOwn(current, tabID)) return current
                    const next = { ...current }
                    delete next[tabID]
                    return next
                  })
                }}
              />
            </div>
          </TabPanel>
        )}
      </For>
      <For
        each={rightDockTabs()
          .filter((tab) => tab.panel === "artifact")
          .map((tab) => tab.id)}
      >
        {(tabID) => {
          const entry = () => rightDockArtifactByTabID(tabID)
          return (
            <TabPanel
              value={tabID}
              forceMount
              class="center-workbench-view"
              id={`centerWorkbenchArtifact-${tabID}`}
              data-workbench-view="artifact"
              data-open="true"
              data-active={String(isRightDockTabVisible(tabID))}
              data-split-role={rightDockSplitRole(tabID)}
            >
              <div class="center-workbench-activity right-dock-artifact-activity">
                <Show when={entry()}>
                  {(item) => {
                    const taskItem = () => {
                      const current = item()
                      return current.kind === "task-resource" ? current : undefined
                    }
                    const interactiveItem = () => {
                      const current = item()
                      return current.kind === "interactive" ? current : undefined
                    }
                    return (
                      <Show
                        when={taskItem()}
                        fallback={
                          <Show when={interactiveItem()}>
                            {(interactive) => (
                              <InteractiveArtifactPart
                                part={interactive().part}
                                directory={interactive().directory}
                                inRightDock
                              />
                            )}
                          </Show>
                        }
                      >
                        {(taskEntry) => (
                          <ConversationArtifactInspector
                            taskID={taskEntry().taskID}
                            title={taskEntry().title}
                            locator={taskEntry().locator}
                            scope={taskEntry().scope}
                          />
                        )}
                      </Show>
                    )
                  }}
                </Show>
              </div>
            </TabPanel>
          )
        }}
      </For>
    </RightDock>
  )
}
