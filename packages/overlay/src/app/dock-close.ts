import { fileTargetForTab, fileTabDisplayTitles, closeFileTab, closeFileTabs } from "../services/file-workbench"
import {
  setBrowserPreviewPageTitles, setBrowserPreviewTabUrls, browserPreviewTabUrls, browserPreviewPageTitles,
  setTerminalRenameRevisions, type PrimaryCenterPanel, setPrimaryCenterPanel,
  setPrimaryWorkspaceSurface, setSelectedSubagentSessionID,
} from "./composer-runtime"
import { t } from "../utils/i18n"
import { projectDirectoryKey } from "../utils/project-directory"
import { clearRightDockArtifacts, rightDockArtifactByTabID, removeRightDockArtifactTab } from "../services/right-dock-artifact"
import { activeDirectory } from "../services/workspace"
import {
  reconcileRightDockForContextChange, shouldCloseRemainingDockTabs, rightDockTabs, recordClosedRightDockTab, closedTabScope, removeRightDockTabs,
} from "../store/right-dock"
import { type RightDockTab } from "../components/RightDock"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { batch, untrack } from "solid-js"
import { clearBrowserTabReopenRequest } from "../services/browser-preview"
import { releaseDetectedPortPaneState } from "../services/detected-ports"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { AppLog } from "../utils/log"
import { showAppDialog } from "../services/app-dialog"
import {
  clearTerminalTabActiveCommands, removePtySession, shouldConfirmTerminalClose, terminalReceipt,
  terminalCommandSnapshot, ownsTerminalCommands, terminalTabState,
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
    return {
      ...scope,
      id: tab.id,
      panel: "browser",
      title: untrack(browserPreviewPageTitles)[tab.id] || url,
      payload: { kind: "browser", url, ...(tab.taskPreview ? { taskPreview: true as const } : {}) },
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
    const snapshots = tabs.filter(tab => tab.panel === "terminal").map(tab => ({
      tab, commands: terminalCommandSnapshot(tab.id), ptyID: terminalTabState(tab.id)?.ptyID,
    }))
    const messages = snapshots.flatMap(({ tab, commands }) => {
      if (!shouldConfirmTerminalClose(commands.map(item => item.command))) return []
      const title = terminalTabState(tab.id)?.title || tab.title || t("right_dock.tool.terminal")
      return commands.map(({ command }) => t("terminal.close_running_message", { title, command }))
    })
    if (messages.length) {
      const result = await showAppDialog({
        kind: "warning",
        title: t("terminal.close_running_title"),
        message: messages.join("\n\n"),
        cancel: true,
        okLabel: t("terminal.close_running_confirm"),
        okTone: "danger",
        openingGuard: ownsTabs,
      })
      if (!result.confirmed || !ownsTabs()) return false
      if (snapshots.some(({ tab, commands, ptyID }) =>
        terminalTabState(tab.id)?.ptyID !== ptyID || !ownsTerminalCommands(tab.id, commands))) continue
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
