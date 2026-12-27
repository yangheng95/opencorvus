import { type Quotation } from "../services/quotation"
import { type SideChatRequest } from "../components/SideChatPanel"
import {
  fileEditorReserved,
  cancelFileExplorerFolderReveal,
  selectFileTab,
  fileTargetForTab,
  fileTabDisplayTitles,
  closeFileTab,
  closeFileTabs,
  openSourceFileEditor,
  openFileEditor,
} from "../services/file-workbench"
import {
  sideChatSource,
  setSideChatRequest,
  setBrowserPreviewPageTitles,
  setBrowserPreviewTabUrls,
  type PrimaryCenterPanel,
  setPrimaryWorkspaceSurface,
  setSelectedSubagentSessionID,
  setPrimaryCenterPanel,
  primaryWorkspaceSurface,
  browserPreviewTabUrls,
  browserPreviewPageTitles,
  setTerminalRenameRevisions,
} from "./composer-runtime"
import { t } from "../utils/i18n"
import { isImeKeyboardEvent } from "../utils/keyboard"
import {
  clearRightDockArtifacts,
  rightDockArtifactByTabID,
  removeRightDockArtifactTab,
  openTaskArtifactInRightDock,
  openInteractiveArtifactInRightDock,
} from "../services/right-dock-artifact"
import { activeDirectory, ownsWorkspaceSelection } from "../services/workspace"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  reconcileRightDockForContextChange,
  shouldCloseRemainingDockTabs,
  setRightDockVisible,
  rightDockOpen,
  rightDockActiveTab,
  rightDockActiveTabID,
  rightDockSplitTabID,
  closeRightDockSplit,
  rightDockTabs,
  toggleRightDockSplit,
  selectRightDockTab,
  openRightDockSplitTab,
  openRightDockTab,
  swapRightDockSplitPanes,
  setRightDockOverflowMenuOpen,
  setRightDockAddMenuOpen,
  recordClosedRightDockTab,
  closedTabScope,
  removeRightDockTabs,
  popClosedRightDockTab,
  ownsClosedRightDockTab,
} from "../store/right-dock"
import { type RightDockPanel, type RightDockTab } from "../components/RightDock"
import { type FileEditorTextShortcuts } from "../components/FileEditorPane"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { boardStore } from "../store/board"
import { randomUUID } from "../utils/random-id"
import { untrack } from "solid-js"
import { normalizeBrowserPreviewNativeUrl } from "../services/browser-preview-native"
import { clearBrowserTabReopenRequest, requestBrowserTabReprobeIfFailed } from "../services/browser-preview"
import { releaseDetectedPortPaneState } from "../services/detected-ports"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { AppLog } from "../utils/log"
import { showAppDialog } from "../services/app-dialog"
import {
  clearTerminalTabActiveCommands,
  removePtySession,
  shouldConfirmTerminalClose,
  terminalReceipt,
  terminalTabActiveCommands,
  terminalTabState,
} from "../services/pty"
import { runUserNavigation } from "./diagnostics"
import { type EditorLocation } from "../services/lsp"
import { ComposerCommandError } from "../services/composer-command"
import { createAnimationFrameScheduler } from "../utils/animation-frame"

export function requestSideChat(quotation?: Quotation, prompt?: string, sourceDraft?: SideChatRequest["sourceDraft"], targetSessionID?: string) {
  if (fileEditorReserved()) return
  const source = sideChatSource()
  if (!source) {
    throw new ComposerCommandError({
      code: "source_required",
      command: "side",
      message: "side_chat.source_required",
    })
  }
  setSideChatRequest({ source, targetSessionID, selectionEpoch: boardStore.selectEpoch, intent: quotation || prompt?.trim() ? "fork" : "open", quotation, prompt, sourceDraft })
  showRightDockForExplicitAction()
  openRightDockSingleton("side-chat")
}

type RightDockReveal = (view: HTMLElement) => void

let pendingRightDockReveal: { tabID: string; onReveal?: RightDockReveal } | undefined

function revealPendingRightDockPanel(): void {
  const reveal = pendingRightDockReveal
  pendingRightDockReveal = undefined
  if (!reveal) return
  const view = rightDockViewElement(reveal.tabID)
  if (!view) return
  view.scrollIntoView({ block: "nearest", inline: "nearest" })
  reveal.onReveal?.(view)
}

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

export function showRightDockForExplicitAction(): void {
  if (primaryWorkspaceSurface() !== "conversation") setPrimaryWorkspaceSurface("conversation")
  setRightDockVisible(true)
}

export function openRightDockPanel(panel: RightDockPanel, onReveal?: RightDockReveal): void {
  if (panel === "side-chat" && sideChatSource()) {
    requestSideChat()
    return
  }
  if (panel === "terminal") {
    openOrFocusTerminalTab()
    return
  }
  showRightDockForExplicitAction()
  openRightDockSingleton(panel, onReveal)
}

function focusExplorerSearchField(view: HTMLElement, selectQuery = false): boolean {
  const input = view.querySelector<HTMLInputElement>('[data-ui="file-explorer-search-input"]')
  if (!input?.isConnected || input.disabled || input.getClientRects().length === 0) return false
  input.focus({ preventScroll: true })
  if (input.ownerDocument.activeElement !== input) return false
  if (selectQuery) input.select()
  return true
}

function focusWorkspaceSearchField(view: HTMLElement, selectQuery = false): boolean {
  const input = view.querySelector<HTMLInputElement>('[data-ui="workspace-search-input"]')
  if (!input?.isConnected || input.disabled || input.getClientRects().length === 0) return false
  input.focus({ preventScroll: true })
  if (input.ownerDocument.activeElement !== input) return false
  if (selectQuery) input.select()
  return true
}

let terminalFocusGeneration = 0

function focusTerminalInput(view: HTMLElement): boolean {
  const focusedPane = view.querySelector<HTMLElement>('.terminal-panel__pane[data-focused="true"]') ?? view
  const input = focusedPane.querySelector<HTMLTextAreaElement>("textarea.xterm-helper-textarea")
  if (!input?.isConnected || input.disabled) return false
  input.focus({ preventScroll: true })
  return input.ownerDocument.activeElement === input
}

function scheduleTerminalFocus(tabID: string): void {
  const generation = ++terminalFocusGeneration
  const origin = document.activeElement
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const directory = activeDirectory()
  const canFocus = () =>
    generation === terminalFocusGeneration &&
    isApiAuthorityCurrent(authority) &&
    ownsWorkspaceSelection(epoch) &&
    activeDirectory() === directory &&
    rightDockOpen() &&
    (rightDockActiveTabID() === tabID || rightDockSplitTabID() === tabID) &&
    (document.activeElement === origin ||
      document.activeElement === document.body ||
      document.activeElement === null ||
      Boolean(rightDockViewElement(tabID)?.contains(document.activeElement)))

  const attempt = (remaining: number) => {
    if (!canFocus()) return
    const view = rightDockViewElement(tabID)
    if (view && focusTerminalInput(view)) return
    if (remaining <= 0) return
    requestAnimationFrame(() => attempt(remaining - 1))
  }

  scheduleRightDockReveal(tabID, () => attempt(20))
}

export function handleRightDockTextShortcut(
  event: KeyboardEvent & { currentTarget: HTMLDivElement },
  fileShortcuts: FileEditorTextShortcuts | undefined,
): void {
  if (
    event.defaultPrevented ||
    isImeKeyboardEvent(event) ||
    event.shiftKey ||
    !(event.ctrlKey || event.metaKey) ||
    !rightDockOpen()
  )
    return
  const target = event.target
  const activeTabObj = rightDockActiveTab()
  const activeTab = activeTabObj?.id
  if (!activeTab || !(target instanceof Element) || !event.currentTarget.contains(target)) return
  const fromTab = target.matches('[role="tab"][aria-selected="true"]') && target.getAttribute("data-tab") === activeTab
  const isFind = !event.altKey && event.key.toLowerCase() === "f"
  const isReplace = !event.altKey && event.key.toLowerCase() === "h"
  if (activeTabObj?.panel === "file" && fromTab && fileShortcuts) {
    if (isFind) fileShortcuts.find()
    else if (isReplace) fileShortcuts.replace()
    else if (!event.altKey || !fileShortcuts.goToLine(event)) return
  } else if (activeTab === "explorer" && isFind) {
    const view = rightDockViewElement("explorer")
    if (!view || (!fromTab && !view.contains(target)) || !focusExplorerSearchField(view, true)) return
    if (fromTab) cancelFileExplorerFolderReveal()
  } else if (activeTab === "search" && isFind) {
    const view = rightDockViewElement("search")
    if (!view || (!fromTab && !view.contains(target)) || !focusWorkspaceSearchField(view, true)) return
  } else return
  event.preventDefault()
  event.stopPropagation()
}

export function openProjectFiles(): void {
  const origin = document.activeElement
  const authority = captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  const directory = activeDirectory()
  openRightDockPanel("explorer", (view) => {
    if (
      !isApiAuthorityCurrent(authority) ||
      !ownsWorkspaceSelection(selectionEpoch) ||
      activeDirectory() !== directory ||
      !rightDockOpen() ||
      rightDockActiveTabID() !== "explorer" ||
      (document.activeElement !== origin && document.activeElement !== document.body)
    )
      return
    focusExplorerSearchField(view)
  })
}

let searchFocusGeneration = 0
export function openWorkspaceSearchPanel(): void {
  const generation = ++searchFocusGeneration
  const origin = document.activeElement
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const directory = activeDirectory()
  openRightDockPanel("search", (view) => {
    if (generation !== searchFocusGeneration || !isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(epoch) ||
        activeDirectory() !== directory || !rightDockOpen() || rightDockActiveTabID() !== "search" ||
        (document.activeElement !== origin && document.activeElement !== document.body)) return
    focusWorkspaceSearchField(view, true)
  })
}

export function handleToggleRightDockSplit(): void {
  if (rightDockSplitTabID()) {
    closeRightDockSplit()
    return
  }
  if (rightDockTabs().length >= 2) {
    toggleRightDockSplit()
    return
  }
  const primaryID = rightDockActiveTabID()
  if (!primaryID) return
  const dir = activeDirectory().trim()
  if (dir && primaryID !== "terminal") {
    const termID = `terminal:${randomUUID()}`
    openNewTerminalTab(termID, undefined, { reveal: false })
    selectRightDockTab(primaryID)
    openRightDockSplitTab(termID)
    return
  }
  const fallbackPanel = primaryID === "diff" ? "explorer" : "diff"
  openRightDockTab({ id: fallbackPanel, panel: fallbackPanel }, { reveal: false })
  selectRightDockTab(primaryID)
  openRightDockSplitTab(fallbackPanel)
}

export function handleSwapRightDockSplit(): void {
  if (!swapRightDockSplitPanes()) return
  const nextActive = rightDockActiveTabID()
  if (nextActive?.startsWith("file:")) selectFileTab(nextActive)
}

export function openRightDockPanelInSplit(panel: RightDockPanel): void {
  const primaryID = rightDockActiveTabID()
  if (!primaryID) {
    openRightDockPanel(panel)
    return
  }
  if (panel === "terminal") {
    const termID = `terminal:${randomUUID()}`
    openNewTerminalTab(termID, undefined, { reveal: false })
    selectRightDockTab(primaryID)
    openRightDockSplitTab(termID)
    return
  }
  if (panel === "browser") {
    const browserID = `browser:${randomUUID()}`
    openRightDockTab({ id: browserID, panel: "browser" }, { reveal: false })
    selectRightDockTab(primaryID)
    openRightDockSplitTab(browserID)
    return
  }
  const existing = untrack(rightDockTabs).find((tab) => tab.panel === panel)
  if (existing) {
    if (existing.id === primaryID) return
    openRightDockSplitTab(existing.id)
    return
  }
  openRightDockTab({ id: panel, panel }, { reveal: false })
  selectRightDockTab(primaryID)
  openRightDockSplitTab(panel)
}

export function openNewTerminalTab(
  tabID = `terminal:${randomUUID()}`,
  profileID?: string,
  options?: { ptyID?: string; title?: string; initialRelativeDirectory?: string; reveal?: boolean; pinned?: boolean },
): void {
  if (options?.reveal !== false) showRightDockForExplicitAction()
  openRightDockTab(
    {
      id: tabID,
      panel: "terminal",
      ...(profileID ? { profileID } : {}),
      ...(options?.ptyID ? { ptyID: options.ptyID } : {}),
      ...(options?.title ? { title: options.title } : {}),
      ...(options?.initialRelativeDirectory ? { initialRelativeDirectory: options.initialRelativeDirectory } : {}),
      ...(options?.pinned ? { pinned: true } : {}),
    },
    { reveal: options?.reveal ?? true },
  )
  if (options?.reveal !== false) scheduleTerminalFocus(tabID)
}

export function openOrFocusTerminalTab(): void {
  const existing = untrack(rightDockTabs).find((tab) => tab.panel === "terminal")
  if (existing) {
    showRightDockForExplicitAction()
    selectRightDockTab(existing.id)
    scheduleTerminalFocus(existing.id)
    return
  }
  openNewTerminalTab()
}

export function presentRightDockPanel(panel: RightDockPanel): void {
  if (primaryWorkspaceSurface() !== "conversation") return
  setRightDockVisible(true)
  openRightDockSingleton(panel)
}

export function openSubagentConversation(sessionID: string): void {
  const value = sessionID.trim()
  if (!value) throw new Error("Sub-agent conversation session ID is required")
  setSelectedSubagentSessionID(value)
  openRightDockPanel("subagent")
}

export function openRightDockAddMenu(): void {
  showRightDockForExplicitAction()
  setRightDockOverflowMenuOpen(false)
  setRightDockAddMenuOpen(true)
}

export function openBrowserPreviewFromMessage(url: string): void {
  const normalized = (() => {
    try {
      return normalizeBrowserPreviewNativeUrl(url)
    } catch {
      return url.trim()
    }
  })()
  if (!normalized) return
  const currentUrls = untrack(browserPreviewTabUrls)
  const existing = untrack(rightDockTabs).find(
    (tab) => tab.panel === "browser" && !tab.taskPreview && (currentUrls[tab.id] ?? tab.initialUrl) === normalized,
  )
  showRightDockForExplicitAction()
  if (existing) {
    selectRightDockTab(existing.id)
    requestBrowserTabReprobeIfFailed(existing.id)
    return
  }
  const tabID = `browser:${randomUUID()}`
  setBrowserPreviewTabUrls((current) => ({ ...current, [tabID]: normalized }))
  openRightDockTab({
    id: tabID,
    panel: "browser",
    initialUrl: normalized,
  })
}

function openRightDockSingleton(panel: RightDockPanel, onReveal?: RightDockReveal): void {
  const tab: RightDockTab = {
    id: panel,
    panel,
    ...(panel === "browser" ? { taskPreview: true as const } : {}),
  }
  openRightDockTab(tab)
  scheduleRightDockReveal(tab.id, onReveal)
}

export function openBlankBrowserTab(tabID = `browser:${randomUUID()}`): void {
  showRightDockForExplicitAction()
  openRightDockTab({
    id: tabID,
    panel: "browser",
  })
  scheduleRightDockReveal(tabID)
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

async function confirmCloseRunningTerminalTabs(tabs: readonly RightDockTab[]): Promise<boolean> {
  const busyTabs = tabs
    .filter((tab) => tab.panel === "terminal")
    .map((tab) => {
      const state = terminalTabState(tab.id)
      const activeCommands = terminalTabActiveCommands(tab.id)
      return { tab, state, activeCommands }
    })
    .filter(({ state, activeCommands }) =>
      shouldConfirmTerminalClose({ status: state?.status, activeCommands }),
    )
  if (busyTabs.length === 0) return true
  const first = busyTabs[0]!
  const title = first.state?.title || first.tab.title || t("right_dock.tool.terminal")
  const command = first.activeCommands[0]!
  const result = await showAppDialog({
    kind: "warning",
    title: t("terminal.close_running_title"),
    message: t("terminal.close_running_message", { title, command }),
    cancel: true,
    okLabel: t("terminal.close_running_confirm"),
    okTone: "danger",
  })
  return result.confirmed
}

export async function closeRightDockTab(tabID: string, options?: { skipTerminalConfirm?: boolean }): Promise<boolean> {
  let tab = untrack(rightDockTabs).find((item) => item.id === tabID)
  if (!tab) return false
  if (tab.panel === "terminal" && !options?.skipTerminalConfirm) {
    const confirmed = await confirmCloseRunningTerminalTabs([tab])
    if (!confirmed) return false
    tab = untrack(rightDockTabs).find((item) => item.id === tabID)
    if (!tab) return false
  }
  const reopenRecord = captureTabReopenRecord(tab)
  if (tab.panel === "file") {
    let closed = false
    await runUserNavigation("workspace.close-file", async () => {
      closed = await closeFileTab(tabID)
    })
    if (closed && reopenRecord) recordClosedRightDockTab(reopenRecord, activeDirectory())
    return closed
  }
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
  return true
}

export async function closeRightDockTabBatch(tabIDs: readonly string[]): Promise<void> {
  const currentTabs = untrack(rightDockTabs)
  const fileTabs = tabIDs
    .map((id) => currentTabs.find((item) => item.id === id))
    .filter((tab): tab is RightDockTab => Boolean(tab && tab.panel === "file"))
  const otherTabs = tabIDs
    .map((id) => currentTabs.find((item) => item.id === id))
    .filter((tab): tab is RightDockTab => Boolean(tab && tab.panel !== "file"))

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
  if (!(await confirmCloseRunningTerminalTabs(otherTabs))) return

  for (const tab of otherTabs) {
    await closeRightDockTab(tab.id, { skipTerminalConfirm: true })
  }
}

export function reopenLastClosedRightDockTab(): void {
  const record = popClosedRightDockTab(activeDirectory())
  if (!record) return
  const payload = record.payload
  if (payload.kind === "file") {
    const target = payload.target
    runUserNavigation("right-dock.reopen-file", async () => {
      if (!ownsClosedRightDockTab(record, activeDirectory())) return
      if (target.sourceAbsolutePath) {
        await openSourceFileEditor(
          target.sourceAbsolutePath,
          { directory: target.directory },
          target.range,
          target.displayName,
        )
      } else {
        await openFileEditor(target.path, { directory: target.directory }, target.range)
      }
    })
    return
  }
  if (payload.kind === "browser") {
    if (payload.taskPreview) {
      openRightDockPanel("browser")
    } else if (payload.url) {
      openBrowserPreviewFromMessage(payload.url)
    } else {
      openBlankBrowserTab()
    }
    return
  }
  if (payload.kind === "terminal") {
    openNewTerminalTab(`terminal:${randomUUID()}`, payload.profileID, {
      ...(payload.title ? { title: payload.title } : {}),
    })
    return
  }
  if (payload.kind === "artifact") {
    const entry = payload.entry
    if (entry.kind === "task-resource") {
      openTaskArtifactInRightDock({
        taskID: entry.taskID,
        locator: entry.locator,
        title: entry.title,
        directory: entry.scope.directory,
        authority: entry.scope.authority,
        iconName: entry.iconName,
      })
    } else {
      openInteractiveArtifactInRightDock({
        sessionID: entry.sessionID,
        artifactID: entry.artifactID,
        directory: entry.directory,
        title: entry.title,
        part: entry.part,
        authority: entry.authority,
        iconName: entry.iconName,
      })
    }
    return
  }
  openRightDockPanel(payload.panel)
}

export function openProblemLocation(location: EditorLocation) {
  const directory = activeDirectory().trim()
  if (directory)
    void openFileEditor(
      location.path,
      { directory },
      {
        startLine: location.line,
        endLine: location.line,
        startColumn: location.character,
      },
    )
}

function rightDockViewElement(tabID: string): HTMLElement | null {
  const fixed: Partial<Record<RightDockPanel, string>> = {
    requirements: "centerWorkbenchRequirements",
    goals: "centerWorkbenchGoals",
    deliveries: "centerWorkbenchDeliveries",
    explorer: "centerWorkbenchExplorer",
    search: "centerWorkbenchSearch",
    diff: "centerWorkbenchDiff",
    problems: "centerWorkbenchProblems",
    browser: "centerWorkbenchBrowser",
    screenshots: "centerWorkbenchScreenshots",
    subagent: "centerWorkbenchSubagent",
    "side-chat": "centerWorkbenchSideChat",
  }
  const fixedID = fixed[tabID as RightDockPanel]
  if (fixedID) return document.getElementById(fixedID)
  if (tabID.startsWith("browser:")) return document.getElementById(`centerWorkbenchBrowser-${tabID}`)
  if (tabID.startsWith("terminal:")) return document.getElementById(`centerWorkbenchTerminal-${tabID}`)
  if (tabID.startsWith("file:")) return document.getElementById(`centerWorkbenchFile-${tabID}`)
  if (tabID.startsWith("artifact:")) return document.getElementById(`centerWorkbenchArtifact-${tabID}`)
  return null
}

export function activateRightDockTab(tabID: string): void {
  if (!selectRightDockTab(tabID)) return
  if (tabID.startsWith("file:")) selectFileTab(tabID)
  scheduleRightDockReveal(tabID)
}

const revealPendingRightDockPanelOnFrame = createAnimationFrameScheduler(revealPendingRightDockPanel)

export function scheduleRightDockReveal(tabID: string, onReveal?: RightDockReveal): void {
  pendingRightDockReveal = { tabID, onReveal }
  revealPendingRightDockPanelOnFrame.schedule()
}

export function cancelPendingDockReveal() {
  revealPendingRightDockPanelOnFrame.cancel()
  pendingRightDockReveal = undefined
}
