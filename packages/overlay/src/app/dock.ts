import { type Quotation } from "../services/quotation"
import { type SideChatRequest } from "../components/SideChatPanel"
import {
  fileEditorReserved, cancelFileExplorerFolderReveal, selectFileTab, revealFileTab, openSourceFileEditor, openFileEditor,
} from "../services/file-workbench"
import {
  sideChatSource, setSideChatRequest, setBrowserPreviewTabUrls, setPrimaryWorkspaceSurface,
  setSelectedSubagentSessionID, primaryWorkspaceSurface, browserPreviewTabUrls, setBrowserPreviewTabModes,
} from "./composer-runtime"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { openTaskArtifactInRightDock, openInteractiveArtifactInRightDock } from "../services/right-dock-artifact"
import { activeDirectory, ownsWorkspaceSelection } from "../services/workspace"
import {
  setRightDockVisible, rightDockOpen, rightDockActiveTab, rightDockActiveTabID, rightDockSplitTabID,
  rightDockTabs, isRightDockTabVisible, toggleRightDockSplit, selectRightDockTab, openRightDockSplitTab,
  openRightDockTab, swapRightDockSplitPanes, setRightDockOverflowMenuOpen, setRightDockAddMenuOpen,
  popClosedRightDockTab, ownsClosedRightDockTab,
} from "../store/right-dock"
import { type RightDockPanel, type RightDockTab } from "../components/RightDock"
import { type FileEditorTextShortcuts } from "../components/FileEditorPane"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { boardStore } from "../store/board"
import { randomUUID } from "../utils/random-id"
import { batch, untrack } from "solid-js"
import { normalizeBrowserPreviewNativeUrl } from "../services/browser-preview-native"
import { requestBrowserTabReprobeIfFailed } from "../services/browser-preview"
import { runUserNavigation } from "./diagnostics"
import { type EditorLocation } from "../services/lsp"
import { ComposerCommandError } from "../services/composer-command"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { rememberRightDockCloseOpener, restoreRightDockFocus } from "../utils/right-dock-focus"
import { closeConfigDialog } from "../services/config-dialog-control"
import { dialogStore } from "../store/dialog"
import { closeRightDockTab } from "./dock-close"

export { resetCenterWorkbenchToPrimaryPanel, closeRightDockTab, closeRightDockTabBatch } from "./dock-close"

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
  const dock = typeof document !== "undefined" ? document.getElementById("rightDock") : null
  const active = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null
  const activeOutsideDock = active && (!dock || !dock.contains(active)) ? active : null
  if (quotation?.messageID) {
    const escapedID = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(quotation.messageID)
      : quotation.messageID.replace(/["\\]/g, "\\$&")
    rememberRightDockCloseOpener({
      selector: `[data-quotation-message="${escapedID}"]`,
      fallbackSelectors: ['[data-ui="open-side-chat"]', '[data-ui="chat-header-right-dock-toggle"]'],
    })
  } else if (activeOutsideDock && activeOutsideDock !== document.body && activeOutsideDock !== document.documentElement) {
    rememberRightDockCloseOpener({
      element: activeOutsideDock,
      selector: activeOutsideDock.matches('[data-ui="open-side-chat"]') ? '[data-ui="open-side-chat"]' : undefined,
      fallbackSelectors: ['[data-ui="open-side-chat"]', '[data-ui="chat-header-right-dock-toggle"]'],
    })
  } else if (!rightDockOpen()) {
    rememberRightDockCloseOpener({
      selector: '[data-ui="open-side-chat"]',
      fallbackSelectors: ['[data-ui="chat-header-right-dock-toggle"]'],
    })
  }
  setSideChatRequest({ source, targetSessionID, selectionEpoch: boardStore.selectEpoch, intent: quotation || prompt?.trim() ? "fork" : "open", quotation, prompt, sourceDraft })
  showRightDockForExplicitAction()
  openRightDockSingleton("side-chat")
}

export function closeSideChatSurface(): void {
  const tabs = rightDockTabs()
  const sideChatTab = tabs.find((tab) => tab.panel === "side-chat")
  if (!sideChatTab) {
    if (rightDockOpen()) setRightDockVisible(false)
    return
  }
  if (tabs.length <= 1) {
    setRightDockVisible(false)
    return
  }
  const dock = document.getElementById("rightDock")
  const origin = document.activeElement
  void closeRightDockTab(sideChatTab.id).then((closed) => {
    if (closed && rightDockOpen()) {
      restoreRightDockFocus(dock, origin)
    }
  })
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

let navigateToConversation: (() => void) | undefined

export function registerConversationSurfaceNavigator(navigate: () => void): () => void {
  navigateToConversation = navigate
  return () => {
    if (navigateToConversation === navigate) navigateToConversation = undefined
  }
}

function focusDefaultRightDockControl(view: HTMLElement): void {
  const active = document.activeElement
  if (active && active !== document.body && active !== document.documentElement && view.contains(active)) return
  const candidate = view.querySelector<HTMLElement>(
    'input:not(:disabled), textarea:not(:disabled), button:not(:disabled):not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])',
  )
  if (candidate?.isConnected && candidate.getClientRects().length > 0 && !candidate.closest('[hidden], [inert], [aria-hidden="true"]')) {
    candidate.focus({ preventScroll: true })
    return
  }
  const dock = document.getElementById("rightDock")
  if (dock) restoreRightDockFocus(dock, document.body)
}

export function showRightDockForExplicitAction(): void {
  if (untrack(() => dialogStore.config.open)) {
    void closeConfigDialog().catch(() => {})
  }
  // File-tab synchronization must not subscribe to subsequent history navigation.
  if (untrack(primaryWorkspaceSurface) !== "conversation") {
    if (navigateToConversation) untrack(navigateToConversation)
    else setPrimaryWorkspaceSurface("conversation")
  }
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
  openRightDockSingleton(panel, onReveal ?? focusDefaultRightDockControl)
}

function focusExplorerSearchField(view: HTMLElement, selectQuery = false): boolean {
  const input = view.querySelector<HTMLInputElement>('[data-ui="file-explorer-search-input"]')
  if (!input?.isConnected || input.disabled || input.getClientRects().length === 0) return false
  input.focus({ preventScroll: true })
  if (input.ownerDocument.activeElement !== input) return false
  if (selectQuery) input.select()
  return true
}

let browserFocusGeneration = 0

function focusBrowserAddressField(view: HTMLElement): boolean {
  const input = view.querySelector<HTMLInputElement>("input.browser-preview-address-input")
  if (!input?.isConnected || input.disabled || input.getClientRects().length === 0) return false
  input.focus({ preventScroll: true })
  return input.ownerDocument.activeElement === input
}

function scheduleBrowserAddressFocus(tabID: string): void {
  const generation = ++browserFocusGeneration
  const origin = document.activeElement
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const directory = activeDirectory()
  const canFocus = () => {
    const active = document.activeElement
    return (
      generation === browserFocusGeneration &&
      isApiAuthorityCurrent(authority) &&
      ownsWorkspaceSelection(epoch) &&
      activeDirectory() === directory &&
      rightDockOpen() &&
      (rightDockActiveTabID() === tabID || rightDockSplitTabID() === tabID) &&
      (active === origin ||
        active === document.body ||
        active === document.documentElement ||
        active === null ||
        Boolean(rightDockViewElement(tabID)?.contains(active)))
    )
  }

  const attempt = (remaining: number) => {
    if (!canFocus()) return
    const view = rightDockViewElement(tabID)
    if (view && focusBrowserAddressField(view)) return
    if (remaining <= 0) return
    window.requestAnimationFrame(() => attempt(remaining - 1))
  }

  scheduleRightDockReveal(tabID, () => attempt(20))
}

function focusWorkspaceSearchField(view: HTMLElement, selectQuery = false): boolean {
  const input = view.querySelector<HTMLInputElement>('[data-ui="workspace-search-input"]')
  if (!input?.isConnected || input.disabled || input.getClientRects().length === 0) return false
  input.focus({ preventScroll: true })
  if (input.ownerDocument.activeElement !== input) return false
  if (selectQuery) input.select()
  const panel = input.closest<HTMLElement>(".workspace-search-panel")
  const row = input.closest<HTMLElement>(".workspace-search-panel__query-row")
  if (panel && row && panel.scrollHeight > panel.clientHeight) {
    const top = panel.getBoundingClientRect().top + panel.clientTop
    const bottom = top + panel.clientHeight
    const bounds = row.getBoundingClientRect()
    // The query is the first row. Reveal its header padding and focus ring too.
    if (bounds.top < top) panel.scrollTop = 0
    else if (bounds.bottom > bottom) panel.scrollTop += Math.ceil(bounds.bottom - bottom)
  }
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
  } else if (activeTabObj?.panel === "artifact" && isFind) {
    const artifactRoot =
      target.closest<HTMLElement>(".msg-artifact") ??
      event.currentTarget.querySelector<HTMLElement>('.right-dock-panel[data-active="true"] .msg-artifact')
    const searchInput = artifactRoot?.querySelector<HTMLInputElement>('input[type="search"], [role="searchbox"]')
    if (searchInput && !searchInput.disabled && searchInput.getClientRects().length > 0) {
      searchInput.focus({ preventScroll: true })
      searchInput.select()
    }
  } else return
  event.preventDefault()
  event.stopPropagation()
}

let panelFieldFocusGeneration = 0

function canClaimPanelLaunchFocus(origin: Element | null, view: HTMLElement): boolean {
  const current = document.activeElement
  if (!current || current === document.body || current === document.documentElement || current === origin) return true
  if (view.contains(current)) return true
  if (
    origin instanceof Element &&
    !origin.isConnected &&
    Boolean(current.closest(".right-dock-add, .right-dock-tabs, .right-dock-tab"))
  ) {
    return true
  }
  return false
}

function scheduleDockPanelFieldFocus(
  tabID: "explorer" | "search",
  focusField: (view: HTMLElement) => boolean,
): void {
  const generation = ++panelFieldFocusGeneration
  const origin = document.activeElement
  const authority = captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  const directory = activeDirectory()
  const attempt = (remaining: number) => {
    if (
      generation !== panelFieldFocusGeneration ||
      !isApiAuthorityCurrent(authority) ||
      !ownsWorkspaceSelection(selectionEpoch) ||
      activeDirectory() !== directory ||
      !rightDockOpen() ||
      rightDockActiveTabID() !== tabID
    ) {
      return
    }
    const view = rightDockViewElement(tabID)
    if (!view || hasBlockingModalLayer(document)) {
      if (remaining > 0) requestAnimationFrame(() => attempt(remaining - 1))
      return
    }
    if (!canClaimPanelLaunchFocus(origin, view)) return
    if (focusField(view)) return
    if (remaining > 0) requestAnimationFrame(() => attempt(remaining - 1))
  }
  openRightDockPanel(tabID, () => attempt(24))
}

export function openProjectFiles(): void {
  scheduleDockPanelFieldFocus("explorer", (view) => focusExplorerSearchField(view))
}

export function openWorkspaceSearchPanel(): void {
  scheduleDockPanelFieldFocus("search", (view) => focusWorkspaceSearchField(view, true))
}

function splitCompanion(panel: RightDockPanel): RightDockPanel {
  if (!activeDirectory().trim()) return "browser"
  if (boardStore.selectedSource?.kind === "task") {
    if (panel === "requirements") return "goals"
    if (panel === "goals") return "requirements"
  }
  if (panel === "explorer") return boardStore.selectedSource ? "diff" : "search"
  return "explorer"
}

export function handleToggleRightDockSplit(): void {
  if (rightDockSplitTabID()) {
    toggleRightDockSplit()
    return
  }
  const tabs = rightDockTabs()
  const primary = rightDockActiveTab(tabs)
  if (!primary) return
  const companion = splitCompanion(primary.panel)
  const peers = tabs.filter((tab) => tab.id !== primary.id)
  const matching = peers.find((tab) => tab.panel === companion)
  if (matching) {
    openRightDockSplitTab(matching.id)
    return
  }
  const existing = peers.find((tab) => {
    if (tab.panel === "terminal") return false
    if (tab.panel === "file" || tab.panel === "artifact") return true
    if (companion === "browser") return false
    if (tab.panel === "requirements" || tab.panel === "goals") return boardStore.selectedSource?.kind === "task"
    return true
  })
  if (existing) openRightDockSplitTab(existing.id)
  else batch(() => openRightDockPanelInSplit(companion))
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
  const terminals = untrack(rightDockTabs).filter((tab) => tab.panel === "terminal")
  const visible = terminals.filter((tab) => isRightDockTabVisible(tab.id))
  const target = visible.find((tab) => rightDockViewElement(tab.id)?.contains(document.activeElement))
    ?? visible.find((tab) => tab.id === rightDockActiveTabID())
    ?? visible[0]
  const existing = target ?? terminals[0]
  if (existing) {
    showRightDockForExplicitAction()
    if (!target) selectRightDockTab(existing.id)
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
  scheduleBrowserAddressFocus(tabID)
}

const SELF_FOCUSING_REOPEN_PANELS = new Set<RightDockPanel>(["explorer", "search", "terminal", "browser", "file"])

function scheduleReopenedTabFocus(origin: Element | null, expectedTabID: string | null): void {
  if (!expectedTabID) return
  const focusOrigin = origin ?? document.body
  requestAnimationFrame(() => {
    if (!rightDockOpen() || rightDockActiveTabID() !== expectedTabID) return
    const dock = document.getElementById("rightDock")
    if (dock && focusOrigin) restoreRightDockFocus(dock, focusOrigin)
  })
}

export function reopenLastClosedRightDockTab(): void {
  const origin = document.activeElement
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
      const tabID = `browser:${randomUUID()}`
      showRightDockForExplicitAction()
      setBrowserPreviewTabUrls((current) => ({ ...current, [tabID]: payload.url! }))
      if (payload.mode) setBrowserPreviewTabModes((current) => ({ ...current, [tabID]: payload.mode! }))
      openRightDockTab({
        id: tabID,
        panel: "browser",
        initialUrl: payload.url,
        ...(payload.mode ? { initialBrowserMode: payload.mode } : {}),
      })
    } else {
      const tabID = `browser:${randomUUID()}`
      if (payload.mode) setBrowserPreviewTabModes((current) => ({ ...current, [tabID]: payload.mode! }))
      showRightDockForExplicitAction()
      openRightDockTab({
        id: tabID,
        panel: "browser",
        ...(payload.mode ? { initialBrowserMode: payload.mode } : {}),
      })
      scheduleBrowserAddressFocus(tabID)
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
    scheduleReopenedTabFocus(origin, rightDockActiveTabID())
    return
  }
  openRightDockPanel(payload.panel)
  if (!SELF_FOCUSING_REOPEN_PANELS.has(payload.panel)) {
    scheduleReopenedTabFocus(origin, rightDockActiveTabID())
  }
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
  if (tabID.startsWith("file:")) revealFileTab(tabID)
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
