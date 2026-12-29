import { For, untrack } from "solid-js"
import { isRightDockPanelOpen, isRightDockTabVisible, rightDockSplitRole, rightDockTabs, updateRightDockTab } from "../store/right-dock"
import { openBrowserPreviewFromMessage, openNewTerminalTab, openProblemLocation, openWorkspaceSearchPanel } from "./dock"
import { terminalRenameRevisions } from "./composer-runtime"
import { activeDirectory } from "../services/workspace"
import { TabPanel } from "../components/ui/Tabs"
import { FileExplorerPanel } from "../components/FileExplorerPanel"
import { requestWorkspaceSearch } from "../services/workspace-search"
import { ProblemsPanel } from "../components/ProblemsPanel"
import { WorkspaceSearchPanel } from "../components/WorkspaceSearchPanel"
import { TerminalPanel } from "../components/TerminalPanel"
import { FileChangesPanel } from "../components/FileChangesPanel"

export function WorkspaceFilePanels() {
  return (
    <>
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
            active={() => isRightDockTabVisible("explorer")}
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
    </>
  )
}
