import { fileTargetForTab, fileTabDisplayTitles, closeFileTab, closeFileTabs } from "../services/file-workbench"
import {
  setBrowserPreviewPageTitles, setBrowserPreviewTabUrls, browserPreviewTabUrls, browserPreviewPageTitles,
  browserPreviewTabModes, setBrowserPreviewTabModes,
  setTerminalRenameRevisions, type PrimaryCenterPanel, setPrimaryCenterPanel,
  setPrimaryWorkspaceSurface, setSelectedSubagentSessionID,
} from "./composer-runtime"
import { t } from "../utils/i18n"
import { projectDirectoryKey } from "../utils/project-directory"
import { clearRightDockArtifacts, rightDockArtifactByTabID, removeRightDockArtifactTab } from "../services/right-dock-artifact"
import { activeDirectory } from "../services/workspace"
import {
  reconcileRightDockForContextChange, shouldCloseRemainingDockTabs, rightDockTabs, recordClosedRightDockTab, closedTabScope, removeRightDockTabs,
  setRightDockExpanded,
} from "../store/right-dock"
import { type RightDockTab } from "../components/RightDock"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { batch, untrack } from "solid-js"
import { clearBrowserTabReopenRequest } from "../services/browser-preview"
import { releaseDetectedPortPaneState } from "../services/detected-ports"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { AppLog } from "../utils/log"
import { confirmRunningTerminalClose } from "../services/terminal-close-confirm"
import {
  clearTerminalTabActiveCommands, removePtySession, shouldConfirmTerminalClose, terminalReceipt,
  terminalCommandSnapshot, terminalTabState,
} from "../services/pty"
import { runUserNavigation } from "./diagnostics"

function cleanupBrowserTabMetadata(tabIDs: readonly string[]): void {
  if (tabIDs.length === 0) return
  const removeSet = new Set(tabIDs)
  setBrowserPreviewPageTitles((current) => {
    const next = { ...current }
    for (const id of removeSet) delete next[id]
    return next
  })
  setBrowserPreviewTabUrls((current) => {
    const next = { ...current }
    for (const id of removeSet) delete next[id]
    return next
  })
  setBrowserPreviewTabModes((current) => {
    const next = { ...current }
    for (const id of removeSet) delete next[id]
    return next
  })
}

export function resetCenterWorkbenchToPrimaryPanel(
  panel: PrimaryCenterPanel,
  retainProjectFiles = false,
  targetDirectory?: string,
): void {
  setPrimaryWorkspaceSurface("conversation")
  setSelectedSubagentSessionID("")
  setPrimaryCenterPanel(panel)
  clearRightDockArtifacts()
  const currentDir = activeDirectory().trim()
  const nextDir = targetDirectory !== undefined ? targetDirectory.trim() : currentDir
  const scope =
    !nextDir || (currentDir && projectDirectoryKey(nextDir) !== projectDirectoryKey(currentDir))
      ? "project-changed"
      : "same-project"
  if (scope === "same-project") setRightDockExpanded(false)
  const removed = reconcileRightDockForContextChange({
    scope,
    retainProjectFiles,
    fromDirectory: currentDir,
    toDirectory: nextDir,
  })
  cleanupBrowserTabMetadata(removed.filter((tab) => tab.panel === "browser").map((tab) => tab.id))
}

function captureTabReopenRecord(tab: RightDockTab): Parameters<typeof recordClosedRightDockTab>[0] | undefined {
  const scope = closedTabScope(activeDirectory())
  if (tab.panel === "file") {
    const target = fileTargetForTab(tab.id)
    if (!target || target.attachment) return undefined
    return {
      ...scope,
      id: tab.id,
      panel: "file",
      title: fileTabDisplayTitles().get(tab.id) || filePathLabel(target.displayName || target.path),
      payload: { kind: "file", target: { ...target } },
    }
  }
  if (tab.panel === "browser") {
    const url = untrack(browserPreviewTabUrls)[tab.id] ?? tab.initialUrl
    const mode = untrack(browserPreviewTabModes)[tab.id] ?? tab.initialBrowserMode
    return {
      ...scope,
      id: tab.id,
      panel: "browser",
      title: untrack(browserPreviewPageTitles)[tab.id] || url,
      payload: {
        kind: "browser",
        url,
        ...(mode ? { mode } : {}),
        ...(tab.taskPreview ? { taskPreview: true as const } : {}),
      },
    }
  }
  if (tab.panel === "terminal") {
    const runtime = terminalTabState(tab.id)
    const title = runtime?.title || tab.title
    return {
      ...scope,
      id: tab.id,
      panel: "terminal",
      title,
      payload: {
        kind: "terminal",
        profileID: runtime?.profileID ?? tab.profileID,
        ...(title ? { title } : {}),
      },
    }
  }
  if (tab.panel === "artifact") {
    const entry = rightDockArtifactByTabID(tab.id)
    if (!entry) return undefined
    return {
      ...scope,
      id: tab.id,
      panel: "artifact",
      title: entry.title,
      payload: { kind: "artifact", entry },
    }
  }
  return {
    ...scope,
    id: tab.id,
    panel: tab.panel,
    payload: { kind: "panel", panel: tab.panel },
  }
}

async function closeNonFileTabs(tabs: readonly RightDockTab[]): Promise<boolean> {
  const authority = captureApiAuthority()
  const ownsTabs = () => isApiAuthorityCurrent(authority) && tabs.every(tab => untrack(rightDockTabs).includes(tab))
  while (ownsTabs()) {
    const targets = tabs
      .filter(tab => tab.panel === "terminal")
      .map(tab => ({
        tabID: tab.id,
        title: terminalTabState(tab.id)?.title || tab.title || t("right_dock.tool.terminal"),
        ptyID: terminalTabState(tab.id)?.ptyID,
        commands: terminalCommandSnapshot(tab.id),
      }))
      .filter(target => shouldConfirmTerminalClose(target.commands.map(item => item.command)))
    if (targets.length) {
      const outcome = await confirmRunningTerminalClose({ targets, isCurrent: ownsTabs })
      if (outcome === "cancelled" || outcome === "settled") return false
      if (outcome === "stale") continue
    }
    // Keep validation and removal in one synchronous batch.
    batch(() => {
      for (const tab of tabs) closeNonFileTab(tab)
    })
    return true
  }
  return false
}

export async function closeRightDockTab(tabID: string, _options?: { skipTerminalConfirm?: boolean }): Promise<boolean> {
  const tab = untrack(rightDockTabs).find(item => item.id === tabID)
  if (!tab) return false
  if (tab.panel !== "file") return closeNonFileTabs([tab])
  const reopenRecord = captureTabReopenRecord(tab)
  let closed = false
  await runUserNavigation("workspace.close-file", async () => {
    closed = await closeFileTab(tabID)
  })
  if (closed && reopenRecord) recordClosedRightDockTab(reopenRecord, activeDirectory())
  return closed
}

function closeNonFileTab(tab: RightDockTab): void {
  const tabID = tab.id
  const reopenRecord = captureTabReopenRecord(tab)
  const termState = tab.panel === "terminal" ? terminalTabState(tabID) : undefined
  const terminalPtyToTerminate =
    tab.panel === "terminal" &&
    termState?.status !== "exited" &&
    (!termState?.authority || isApiAuthorityCurrent(termState.authority))
      ? {
          ptyID: termState ? termState.ptyID : tab.ptyID,
          directory: termState?.directory ?? activeDirectory().trim(),
          authority: termState?.authority ?? captureApiAuthority(),
        }
      : undefined
  removeRightDockTabs((item) => item.id === tabID)
  if (tab.panel === "artifact") {
    removeRightDockArtifactTab(tabID)
  }
  if (tab.panel === "browser") {
    cleanupBrowserTabMetadata([tabID])
    clearBrowserTabReopenRequest(tabID)
  }
  if (tab.panel === "terminal") {
    clearTerminalTabActiveCommands(tabID)
    releaseDetectedPortPaneState(tabID)
    setTerminalRenameRevisions((current) => {
      if (!Object.hasOwn(current, tabID)) return current
      const next = { ...current }
      delete next[tabID]
      return next
    })
    if (terminalPtyToTerminate?.ptyID && terminalPtyToTerminate.directory) {
      const { directory, ptyID } = terminalPtyToTerminate
      void terminalReceipt("terminate", () => removePtySession({
        directory, ptyID,
        authority: terminalPtyToTerminate.authority,
      })).then(receipt => {
        if (receipt.status === "failed" && isApiAuthorityCurrent(terminalPtyToTerminate.authority)) {
          AppLog.error("terminal", t("terminal.terminate_failed"), {
            diagnosticID: `terminal:terminate:${ptyID}`, diagnosticMessage: t("terminal.terminate_failed"),
            diagnosticDetails: String(receipt.error),
          })
        }
      })
    }
  }
  if (reopenRecord) recordClosedRightDockTab(reopenRecord, activeDirectory())
}

export async function closeRightDockTabBatch(tabIDs: readonly string[]): Promise<void> {
  const currentTabs = untrack(rightDockTabs)
  const tabs = [...new Set(tabIDs)]
    .map(id => currentTabs.find(tab => tab.id === id))
    .filter((tab): tab is RightDockTab => !!tab)
  const fileTabs = tabs.filter(tab => tab.panel === "file")
  const otherTabs = tabs.filter(tab => tab.panel !== "file")

  let fileTabsClosed = true
  if (fileTabs.length > 0) {
    const records = fileTabs
      .map((tab) => captureTabReopenRecord(tab))
      .filter((record): record is NonNullable<typeof record> => Boolean(record))
    fileTabsClosed = false
    await runUserNavigation("workspace.close-file", async () => {
      fileTabsClosed = await closeFileTabs(fileTabs.map((tab) => tab.id))
    })
    if (fileTabsClosed) {
      const directory = activeDirectory()
      for (const record of records) recordClosedRightDockTab(record, directory)
    }
  }

  if (!shouldCloseRemainingDockTabs({ fileTabCount: fileTabs.length, fileTabsClosed })) return
  await closeNonFileTabs(otherTabs)
}
