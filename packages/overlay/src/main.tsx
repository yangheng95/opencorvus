// ── Entry Point ──
// Self-sufficient Solid.js entry point.
// Mounts all Solid components and initialises the application.
// Self-sufficient — no external script dependencies.

import "@fontsource-variable/geist/index.css"
import "@fontsource-variable/noto-sans-sc/index.css"
import "@fontsource-variable/jetbrains-mono/index.css"
import { insert } from "solid-js/web"
import {
  batch,
  createRoot,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Show,
  onCleanup,
  onMount,
  on,
  untrack,
} from "solid-js"
import { App } from "./components/App"
import { Icon, LUCIDE_ICON_NAMES, REGISTERED_ICONS, type IconName } from "./components/ui/Icon"
import { Conversation } from "./components/Conversation"
import { GoalsBoardPanel, RequirementsBoardPanel } from "./components/Board"
import { currentConversationDeliveryCount, ProjectDeliveriesPanel } from "./components/ProjectDeliveries"
import { ChatComposer, type ChatComposerProps, type ComposerStopAction } from "./components/ChatComposer"
import {
  conversationExperienceFromProductPillar,
  productPillarFromConversationExperience,
  resolveComposerIntentRoute,
  type ComposerIntent,
  type OverlaySettingsField,
} from "@opencorvus-ai/transport-protocol"
import { WorkLedger, type WorkLedgerRenamePresentation } from "./components/WorkLedger"
import type { ProjectActionPresentation } from "./components/ProjectLedgerGroup"
import { projectDirectoryKey } from "./utils/project-directory"
import { closeArtifactWorkspace } from "./utils/top-layer"
import { replaceWorkspaceLocation, type ClientWorkspaceLocation } from "./services/workspace-location"
import type { ApiAuthority } from "./services/api"
import { restoreArchivedWork } from "./services/restore-archived-work"
import { MissionBoard } from "./components/MissionBoard"
import type { MissionCreateRequest, MissionManualCreateRequest } from "./components/MissionCreateDialog"
import {
  setWorkLedgerItemPinned,
  readWorkLedgerSelection,
  type WorkLedgerChangeIdentity,
  type WorkLedgerItemRow,
  type WorkLedgerSelectionRead,
  workLedgerActiveItem,
  workLedgerProjectDirectories,
  workLedgerPresentationStatus,
  workLedgerRefreshScope,
  workLedgerSessionExecution,
} from "./services/work-ledger"
import { LogViewer } from "./components/LogViewer"
import { FileExplorerPanel } from "./components/FileExplorerPanel"
import { FileChangesPanel } from "./components/FileChangesPanel"
import { TerminalPanel } from "./components/TerminalPanel"
import { WorkspaceSearchPanel } from "./components/WorkspaceSearchPanel"
import { ProblemsPanel } from "./components/ProblemsPanel"
import { workspaceProblems, type EditorLocation } from "./services/lsp"
import { problemCountLabel } from "./utils/problem-label"
import { removePtySession, terminalTabState, terminalTabStates } from "./services/pty"
import { requestWorkspaceSearch } from "./services/workspace-search"
import { openQuickOpenDialog } from "./components/QuickOpenDialog"
import {
  appendToDraftText,
  formatFileContextForChat,
  registerRightDockChatComposerBridge,
  sendContextToChat,
} from "./services/right-dock-chat-bridge"
import {
  loadPersistedRightDockProjectState,
  rightDockPersistenceProjectKey,
  savePersistedRightDockProjectState,
  serializeRightDockSnapshot,
} from "./services/right-dock-persistence"
import { currentChangeGroups } from "./services/diff"
import { currentConversationFileChangeSource, reduceToolFileChangeGroups } from "./utils/file-change-summary"
import { conversationAgentRecordsForSource } from "./store/conversation-agents"
import { isSubagentActivityRecord } from "./utils/subagent-presentation"
import { isAgentActivityTerminalStatus } from "./utils/agent-activity"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { BrowserPreviewPanel, type BrowserPreviewPanelController } from "./components/BrowserPreviewPanel"
import {
  browserPreviewNativeSurfaceAvailable,
  browserPreviewNativeUrlNavigationAvailable,
  normalizeBrowserPreviewNativeUrl,
} from "./services/browser-preview-native"
import { ConversationArtifactInspector } from "./components/ConversationArtifactInspector"
import { InteractiveArtifactPart } from "./components/InteractiveArtifactPart"
import {
  clearRightDockArtifacts,
  openInteractiveArtifactInRightDock,
  openTaskArtifactInRightDock,
  registerRightDockArtifactPresenter,
  removeRightDockArtifactTab,
  rightDockArtifactByTabID,
} from "./services/right-dock-artifact"
import { fileIconName } from "./utils/file-icon"
import { randomUUID } from "./utils/random-id"
import { createTaskBrowserPreviewRead } from "./services/browser-preview-target-read"
import { ScreenshotBrowserPanel } from "./components/ScreenshotBrowserPanel"
import { SubagentConversationPanel } from "./components/SubagentConversationPanel"
import { SideChatPanel, type SideChatRequest } from "./components/SideChatPanel"
import { QuotationSelection } from "./components/QuotationSelection"
import {
  clearComposerDraftRevision,
  setComposerQuotation,
  startComposerDraftStorage,
  type ComposerDraftRevision,
} from "./services/composer-draft"
import {
  forkConversationSession,
  listenTurnFork,
  setTurnForkEnabled,
  type SessionForkIsolation,
} from "./services/session-fork"
import type { Quotation } from "./services/quotation"
import { RightDock, type RightDockPanel, type RightDockTab, type RightDockTabBadge } from "./components/RightDock"
import { FileEditorPane, type FileEditorTextShortcuts } from "./components/FileEditorPane"
import { MailboxPanel } from "./components/MailboxPanel"
import { Button } from "./components/ui/Button"
import { TabPanel } from "./components/ui/Tabs"
import { observeTooltipPointer } from "./components/ui/createTooltipInputPriority"
import {
  activeFileTabID,
  cancelFileExplorerFolderReveal,
  closeFileTab,
  fileTabDisplayTitles,
  fileTargetForTab,
  hasUnsavedFileChanges,
  isFileTabDirty,
  fileEditorRevealRevision,
  fileEditorSplitOpenRequest,
  fileEditorNavigationBlockedTabID,
  dirtyFileTabCount,
  fileExplorerFolderRequest,
  completeFileExplorerFolderRequest,
  fileEditorReserved,
  observeFileWorkbenchCheckout,
  openFileEditor,
  openFileReference,
  openFileTabs,
  openSourceFileEditor,
  requestFileExplorerFolder,
  requestOpenFileDiskCheck,
  saveAllDirtyFileTabs,
  selectFileTab,
  selectedFileTarget,
} from "./services/file-workbench"
import { initApp } from "./services/init"
import {
  boardStore,
  activeBrowserPreviewTaskID,
  activeTaskID,
  activeSessionID,
  clearBoard,
  rootTaskSessionID,
  selectedConversationDirectory,
  setBoardStore,
  setSelectedSource,
  type BoardSource,
} from "./store/board"
import { retireChatRequestProjection, messageStore, setChatAttachments } from "./store/messages"
import { loadConversationUiStateForSource } from "./store/conversation-ui"
import { appStore } from "./store/app"
import { clearComposerModelProjection, projectComposerModelFromSession } from "./services/composer-model"
import { projectComposerIntent, rememberProjectComposerIntent } from "./services/project-composer-preferences"
import {
  closeRightDockSplit,
  isRightDockPanelOpen,
  isRightDockTabVisible,
  openRightDockSplitTab,
  openRightDockTab,
  popClosedRightDockTab,
  reconcileRightDockForContextChange,
  recordClosedRightDockTab,
  removeRightDockTabs,
  reorderRightDockTab,
  rightDockActiveTab,
  rightDockActiveTabID,
  rightDockAddMenuOpen,
  rightDockAllClosableTabIDs,
  rightDockClosedHistory,
  rightDockExpanded,
  rightDockOpen,
  rightDockOtherClosableTabIDs,
  rightDockOverflowMenuOpen,
  rightDockRightClosableTabIDs,
  rightDockSplitRatio,
  rightDockSplitRole,
  rightDockSplitTabID,
  rightDockTabs,
  selectAdjacentRightDockTab,
  selectRightDockTab,
  selectRightDockTabByIndex,
  setRightDockAddMenuOpen,
  setRightDockExpanded,
  setRightDockOverflowMenuOpen,
  setRightDockSplitRatio,
  setRightDockVisible,
  swapRightDockSplitPanes,
  toggleRightDockExpanded,
  toggleRightDockSplit,
  toggleRightDockTabPinned,
  toggleRightDockVisible,
  updateRightDockTab,
} from "./store/right-dock"
import {
  clampRsiDockWidth,
  RSI_DOCK_DEFAULT_WIDTH,
  rsiDockExpanded,
  rsiDockOpen,
  rsiDockWidth,
  setRsiDockWidth,
} from "./store/rsi-dock"
import { toggleRsiDock, toggleRsiDockExpanded } from "./services/rsi-dock-control"
import { dialogStore } from "./store/dialog"
import { selectTask, cancelTask, setTaskArchived, renameTask, downloadTaskProjectArchive } from "./services/task"
import { canComposeChat, stopChatRequest } from "./services/chat"
import { isTaskInterruptable } from "./store/board"
import { loadAllLocales, localeTag, setLocale } from "./utils/i18n"
import {
  apiJson,
  configure as configureApi,
  captureApiAuthority,
  assertApiAuthorityCurrent,
  isApiAuthorityCurrent,
  ApiAuthorityChangedError,
} from "./services/api"
import type { AutomationRunSession } from "./services/automations"
import { openAttachmentPreview } from "./services/attachment-preview"
import { citedProjectPaths } from "./utils/conversation-source"
import { t } from "./utils/i18n"
import {
  captureFileDocumentPosition,
  elementFileReference,
  fileReferenceReveal,
  FILE_REFERENCE_PATH_ATTRIBUTE,
  PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE,
} from "./utils/file-reference"
import { isWindowsPath, parentProjectPath, projectFileLocation, resolveDocumentFilePath } from "./utils/server-path"
import { applyTheme, applyZoom, handleZoomHotkey, installSystemThemeListener, toggleDevtools } from "./services/theme"
import { bumpWorkspaceEpoch, loadSettings, settingsStore, setSettingsStore, saveSettings } from "./store/settings"
import type { StartupLifecycle } from "./services/startup-copy"
import {
  initPaneResizers,
  bindPaneResize,
  renderPaneLayout,
  PANEL_PANE_CONFIG,
  type PaneConfig,
  type PaneState,
} from "./services/pane"
import { panelMessage } from "./services/chat"
import { loadConversationCapability } from "./services/conversation-capability"
import {
  expertSquadPublicMarketURL,
  inspectExpertSquad,
  installExpertSquadMarketPackage,
  loadExpertSquadCatalog,
  loadExpertSquadMarket,
  searchExpertSquads,
  type ExpertSquadCatalogScope,
  type ExpertSquadMarketIndexItem,
  type ExpertSquadOption,
} from "./services/expert-squad"
import { loadMissionSkillCatalog } from "./services/mission-skill"
import { loadGlobalComposerReferences, searchGlobalComposerExpertSquads } from "./services/global-composer-references"
import { resolveComposerSubmitRoute } from "./services/composer-submit-route"
import {
  VisibleComposerReferences as VisibleComposerReferencesSchema,
  visibleComposerReferences,
  type ProductPillar,
} from "@opencorvus-ai/transport-protocol"
import { waitForLogDrain, AppLog } from "./utils/log"
import { teardownApp } from "./services/init"
import { nativeOpen } from "./utils/native"
import { getHostTransport } from "./services/host-transport-runtime"
import { startDesktopUpdateMonitor, stopDesktopUpdateMonitor } from "./services/desktop-update"
import { installNativeWindowCloseLifecycle } from "./services/native-window-lifecycle"
import { showOverlayWindow } from "./services/window"
import { installExpertSquadInstallHandoffBridge } from "./services/expert-squad-install-handoff"
import { hydrateIconPlaceholders, installIconHtmlRenderer } from "./utils/icon-html"
import { installNativeContextMenuSuppression } from "./utils/context-menu"
import {
  reportError,
  reportSuccess,
  reportWarning,
  formatErrorDetails,
  runPostCommitUiEffect,
} from "./services/diagnostics"
import { formatErrorSummary } from "./utils/error-details"
import { showAppDialog } from "./services/app-dialog"
import { openHistoryCitation } from "./components/HistoryCitation"
import {
  applyDirectory,
  activeDirectory,
  beginWorkspaceSelection,
  requestWorkspaceSelection,
  browseDirectory,
  resolveGlobalComposerProject,
  resolveGlobalComposerSubmissionContext,
  supersedePendingWorkspaceSelection,
  deleteProjectState,
  leaveUnavailableProject,
  openGlobalChatLauncher,
  openDirectory,
  openPathInSelectedEditor,
  openProjectFile,
  ownsWorkspaceSelection,
  chooseWorkspaceDirectory,
  promoteAnonymousProject,
  renameProjectRecord,
} from "./services/workspace"
import { openGoalDialog } from "./services/dialog"
import { closeConfigDialog, openConfigDialog } from "./services/config-dialog-control"
import { installClipboardApiKeyPrompt } from "./services/clipboard-api-key-prompt"
import { scanLocalProviders } from "./services/provider-discovery"
import { scanExternalMcp } from "./services/external-mcp-discovery"
import { cardTreeStore } from "./store/card-tree"
import {
  workspaceComposerDraftKey,
  composerDraftText,
  setComposerDraft,
  moveComposerDraft,
} from "./services/composer-draft"
import { normalizeDebugDirectory } from "./utils/debug-text"
import {
  cancelConversationReplay,
  loadConversation,
  optionalConversationSourceDirectory,
  resetConversationProjection,
} from "./services/conversation"
import {
  conversationSourceExperience,
  createConversationSession,
  createGlobalConversationSession,
  activeConversationHandoff,
  isConversationSource,
  renameConversationSession,
  selectConversationSession,
  setConversationSessionArchived,
  stopConversationSession,
} from "./services/conversation-session"
import {
  abortMission,
  activeMissionHandoff,
  createMissionDraft,
  deleteMission,
  dispatchMission,
  editMissionDraft,
  downloadMissionProjectArchive,
  loadMissionStatus,
  renameMission,
  setMissionArchived,
  wakeMission,
  type MissionRecord,
  type MissionWakeResult,
} from "./services/mission"
import type { WorkLedgerChatRow, WorkLedgerMissionRow, WorkLedgerTaskRow } from "./services/work-ledger"
import { archiveRowKey } from "./services/archive-row-key"
import { subscribeWorkLedgerChanges, startSSE, stopSSE, type WorkLedgerStreamEvent } from "./services/sse"
import { loadConfigInfo } from "./services/config-load"
import { refreshActiveProjectMetadata } from "./services/meta"
import { refreshProjectMemory } from "./services/project-memory"
import { openImagePreview } from "./services/image-preview"
import {
  buildChatDebugBlob,
  buildTaskDebugBlob,
  buildTaskSelectionErrorDebugBlob,
  requireDebugProjectDirectory,
  writeDebugClipboard,
} from "./utils/debug-info"
import { taskOwningDirectory } from "./services/task-directory"
import { directoryScopedPath, taskScopedPath } from "./services/task-path"
import { loadPersistedChatDebugProjection } from "./services/session-debug"
import { registerReviewPanelPresenter } from "./services/review-focus"
import { createAnimationFrameScheduler } from "./utils/animation-frame"
import { captureTranscriptActionFollow } from "./utils/dom-utils"
import {
  composerReferenceCatalogRequestKey,
  composerReferenceCatalogScopeKey,
  composerReferenceCatalogScope,
  type ComposerReferenceCatalogScopeState,
} from "./services/expert-squad-scope"
import {
  composerExpertSquadCatalogForRequest,
  beginComposerExpertSquadSearch,
  mergeComposerExpertSquadOptions,
  type ComposerExpertSquadCatalogSnapshot,
  composerReferenceCatalogError,
  createGlobalComposerReferenceCatalogSnapshot,
  createComposerReferenceCatalogSnapshotFromSettled,
  emptyComposerExpertSquadCatalog,
  failedComposerReferenceCatalogSnapshot,
  updateComposerExpertSquadSearch,
} from "./services/composer-expert-squad-catalog"
import { createLayoutTokenResolver, currentUIScale, layoutTokenPx } from "./utils/layout-tokens"
import { copyText } from "./services/clipboard"

// ── Module teardown ──
// Centralised cleanup for top-level document/window listeners and the Solid root.
// Triggered on final pagehide and on Vite HMR dispose so subsequent module
// re-executions don't stack duplicate handlers and effects.
const moduleTeardown = new AbortController()
const disposers: Array<() => void> = []
function runModuleTeardown() {
  if (moduleTeardown.signal.aborted) return
  moduleTeardown.abort()
  for (const dispose of disposers.splice(0)) dispose()
  teardownApp()
}
if ((import.meta as any).hot) {
  ;(import.meta as any).hot.dispose(runModuleTeardown)
}
const listenerOpts = { signal: moduleTeardown.signal } as const
const REGISTERED_ICON_NAMES = new Set<string>(REGISTERED_ICONS)
const LUCIDE_ICON_NAME_SET = new Set<string>(LUCIDE_ICON_NAMES)

let pendingPaneLayoutState: PaneState | null = null
const [panelInlineSize, setPanelInlineSize] = createSignal(0, { equals: false })

const workspacePaneConfig: PaneConfig = {
  ...PANEL_PANE_CONFIG,
  remainingMinWidth: (tokens = createLayoutTokenResolver()) =>
    tokens.tokenPx("--ui-chat-min-width") +
    (rightDockOpen() ? tokens.tokenPx("--ui-workbench-panel-min-width") + tokens.tokenPx("--oc-border-width") : 0),
}

function measurePanelInlineSize(): void {
  const width = document.getElementById("panelBody")?.clientWidth
  if (width && width > 0) setPanelInlineSize(width)
}

function sidebarNeedsReadingSpace(): boolean {
  const width = panelInlineSize()
  if (!rightDockOpen() || width <= 0) return false
  const tokens = createLayoutTokenResolver()
  return (
    width <
    tokens.tokenPx("--ui-navigation-width") +
      tokens.tokenPx("--ui-rail-min-width") +
      tokens.tokenPx("--ui-resizer-width") +
      workspacePaneConfig.remainingMinWidth(tokens)
  )
}

function sidebarCollapsedForLayout(): boolean {
  return settingsStore.sidebarCollapsed || sidebarNeedsReadingSpace()
}

function flushPaneLayout(): void {
  const state = pendingPaneLayoutState
  pendingPaneLayoutState = null
  if (!state) return
  renderPaneLayout(state, workspacePaneConfig)
}

const renderPaneLayoutOnFrame = createAnimationFrameScheduler(flushPaneLayout)
disposers.push(() => renderPaneLayoutOnFrame.cancel())

function schedulePaneLayout(state: PaneState): void {
  pendingPaneLayoutState = { ...state }
  renderPaneLayoutOnFrame.schedule()
}

function iconHtmlName(name: string): IconName {
  if (!REGISTERED_ICON_NAMES.has(name)) throw new Error(`Unknown icon "${name}"`)
  return name as IconName
}

function iconHtmlClassName(name: string, className?: string): string {
  if (LUCIDE_ICON_NAME_SET.has(name)) return className ?? ""
  return ["lucide", `lucide-${name}`, className].filter(Boolean).join(" ")
}

function measureScrollbarGutter(elementIdentifier: string): number {
  const scroll = document.getElementById(elementIdentifier)
  if (!scroll) throw new Error(`Scrollbar gutter measurement requires #${elementIdentifier}.`)
  const gutter = scroll.offsetWidth - scroll.clientWidth
  if (!Number.isFinite(gutter) || gutter < 0) {
    throw new Error(`Scrollbar gutter for #${elementIdentifier} resolved to invalid width: ${gutter}`)
  }
  return gutter
}

function syncScrollbarGutters(): void {
  const rootStyle = document.documentElement.style
  rootStyle.setProperty("--ui-chat-scrollbar-gutter-x", `${measureScrollbarGutter("chatScroll")}px`)
  rootStyle.setProperty("--ui-left-rail-scrollbar-gutter-x", `${measureScrollbarGutter("workLedgerProjectsScroll")}px`)
}

const syncScrollbarGuttersOnFrame = createAnimationFrameScheduler(syncScrollbarGutters)
disposers.push(() => syncScrollbarGuttersOnFrame.cancel())

disposers.push(
  installIconHtmlRenderer(({ name, size, className }) => {
    const resolvedName = iconHtmlName(name)
    const host = document.createElement("span")
    insert(host, Icon({ name: resolvedName, size, class: iconHtmlClassName(resolvedName, className) }))
    return host.innerHTML
  }),
)
installNativeContextMenuSuppression(document, moduleTeardown.signal)
hydrateIconPlaceholders(document)

const BROWSER_RESIZE_OBSERVER_DELIVERY_MESSAGES = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
])

function runtimeErrorMessage(error: unknown): string {
  return formatErrorSummary(error)
}

function isBrowserResizeObserverDeliveryError(error: unknown): boolean {
  return BROWSER_RESIZE_OBSERVER_DELIVERY_MESSAGES.has(runtimeErrorMessage(error))
}

function reportOverlayRuntimeError(scope: string, error: unknown): void {
  if (!appStore.i18nReady) {
    console.error(`[${scope}]`, error)
    return
  }
  const details = formatErrorDetails(error)
  const message = runtimeErrorMessage(error)
  const diagnosticDetails = details ? `source: ${scope}\n\n${details}` : `source: ${scope}`
  if (isBrowserResizeObserverDeliveryError(error)) {
    AppLog.debug("runtime", scope, {
      message,
      details,
    })
    return
  }
  AppLog.error("runtime", scope, {
    message,
    details,
    diagnosticID: `runtime:${scope}`,
    title: t("common.error"),
    diagnosticMessage: message,
    diagnosticDetails,
  })
}

function runMainAsync(scope: string, action: () => void | Promise<void>): Promise<void> {
  const report = (error: unknown) => {
    if (error instanceof ApiAuthorityChangedError) {
      AppLog.warn(scope, "Operation belongs to a previous connection", {
        phase: error.phase,
        expectedRevision: error.expectedRevision,
        currentRevision: error.currentRevision,
      })
      return
    }
    reportOverlayRuntimeError(scope, error)
  }
  try {
    return Promise.resolve(action()).catch((error) => {
      report(error)
    })
  } catch (error) {
    report(error)
    return Promise.resolve()
  }
}

function runUserNavigation(scope: string, action: () => void | Promise<void>): Promise<void> {
  return runMainAsync(scope, async () => {
    try {
      await action()
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return
      throw error
    }
  })
}

document.documentElement.dataset.platform = __OPENCORVUS_BUILD_PLATFORM__

if (__OPENCORVUS_BUILD_PLATFORM__ === "darwin" && getHostTransport().kind === "tauri") {
  document.documentElement.dataset.nativeTitlebar = "macos"
}

runMainAsync("native-window.close-lifecycle", async () => {
  const dispose = await installNativeWindowCloseLifecycle()
  if (!dispose) return
  if (moduleTeardown.signal.aborted) {
    dispose()
    return
  }
  disposers.push(dispose)
})

function persistMainSettings(scope: string, field: OverlaySettingsField): void {
  runMainAsync(scope, () => saveSettings({ fields: [field] }))
}

window.addEventListener(
  "error",
  (event) => {
    reportOverlayRuntimeError("window.error", event.error ?? event.message)
  },
  listenerOpts,
)

window.addEventListener(
  "unhandledrejection",
  (event) => {
    reportOverlayRuntimeError("window.unhandledrejection", event.reason)
  },
  listenerOpts,
)

// ── Application-level signals (shared across mount points) ──

const [logOpen, setLogOpen] = createSignal(false)

window.addEventListener("oc:open-logs", () => setLogOpen(true), listenerOpts)

type PrimaryCenterPanel = "task" | "mission" | "chat"
type PrimaryWorkspaceSurface = "conversation" | "mission-board"

const [browserPreviewPageTitles, setBrowserPreviewPageTitles] = createSignal<Record<string, string>>({})
const [browserPreviewTabUrls, setBrowserPreviewTabUrls] = createSignal<Record<string, string>>({})
const [terminalRenameRevisions, setTerminalRenameRevisions] = createSignal<Record<string, number>>({})
let primaryBrowserPreviewController: BrowserPreviewPanelController | undefined
let pendingPrimaryBrowserPreviewNavigation: { url: string } | undefined
const [selectedSubagentSessionID, setSelectedSubagentSessionID] = createSignal("")
const [sideChatRequest, setSideChatRequest] = createSignal<SideChatRequest>()

function sideChatSource() {
  const source = boardStore.selectedSource
  const sessionID = source?.kind === "session" ? source.id : rootTaskSessionID()
  const directory = (selectedConversationDirectory() || activeDirectory()).trim()
  return sessionID && directory ? { sessionID, directory, authority: captureApiAuthority() } : undefined
}

function quoteInMain(quotation: Quotation) {
  if (fileEditorReserved()) return
  setComposerQuotation(panelComposerDraftKey(), quotation)
  queueMicrotask(() => document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")?.focus())
}

function requestSideChat(quotation?: Quotation, prompt?: string, sourceDraft?: SideChatRequest["sourceDraft"]) {
  if (fileEditorReserved()) return
  const source = sideChatSource()
  if (!source) throw new Error(t("side_chat.source_required"))
  setSideChatRequest({ source, intent: quotation || prompt?.trim() ? "fork" : "open", quotation, prompt, sourceDraft })
  showRightDockForExplicitAction()
  openRightDockSingleton("side-chat")
}
const initialComposerIntent = projectComposerIntent(settingsStore.serverUrl, activeDirectory())
const [primaryCenterPanel, setPrimaryCenterPanel] = createSignal<PrimaryCenterPanel>(
  initialComposerIntent.conversationTarget === "mission" ? "mission" : "chat",
)
const [primaryWorkspaceSurface, setPrimaryWorkspaceSurface] = createSignal<PrimaryWorkspaceSurface>("conversation")
const [workLedgerListRefreshToken, setWorkLedgerListRefreshToken] = createSignal(0)
const [missionBoardRefreshToken, setMissionBoardRefreshToken] = createSignal(0)
const [workLedgerSelectionRefreshToken, setWorkLedgerSelectionRefreshToken] = createSignal(0)

function refreshWorkLedgerViews(change?: WorkLedgerChangeIdentity): void {
  const scope = workLedgerRefreshScope(change, boardStore.selectedSource)
  batch(() => {
    setWorkLedgerListRefreshToken((value) => value + 1)
    if (scope.missionBoard) setMissionBoardRefreshToken((value) => value + 1)
    if (scope.selection) setWorkLedgerSelectionRefreshToken((value) => value + 1)
  })
}
const [missionLauncherSubmitting, setMissionLauncherSubmitting] = createSignal(false)
const [expertSquadLauncherSubmitting, setExpertSquadLauncherSubmitting] = createSignal(false)
const [acceptedComposerSubmissionRevision, setAcceptedComposerSubmissionRevision] = createSignal(0)
disposers.push(subscribeWorkLedgerChanges(handleWorkLedgerStreamEvent))
const [composerIntent, setComposerIntent] = createSignal<ComposerIntent>(initialComposerIntent)

createEffect(() => {
  const directory = activeDirectory()
  const intent = projectComposerIntent(settingsStore.serverUrl, directory)
  if (!boardStore.selectedSource) {
    const current = untrack(composerIntent)
    if (
      current.productPillar !== intent.productPillar ||
      current.conversationTarget !== intent.conversationTarget
    ) {
      setComposerIntent(intent)
    }
    setPrimaryCenterPanel(intent.conversationTarget === "mission" ? "mission" : "chat")
  }
})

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

function resetCenterWorkbenchToPrimaryPanel(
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
  const removed = reconcileRightDockForContextChange({ scope, retainProjectFiles })
  cleanupBrowserTabMetadata(removed.filter((tab) => tab.panel === "browser").map((tab) => tab.id))
}

function assertUserNavigationCurrent(selectionEpoch: number): void {
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Workspace navigation superseded", "AbortError")
}

type WorkspaceSettingsDismissal = (selectionEpoch: number) => Promise<void>

async function revealCurrentConversationFromBoard(
  authority: ApiAuthority,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const selectionEpoch = boardStore.selectEpoch
  await dismissSettings(selectionEpoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(selectionEpoch)
  if (primaryWorkspaceSurface() === "mission-board") setPrimaryWorkspaceSurface("conversation")
}

async function selectTaskWithUILifecycle(
  taskID: string,
  directory: string,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection({ kind: "task", id: taskID, directory })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") {
    await revealCurrentConversationFromBoard(authority, dismissSettings)
    return
  }
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const row = workLedgerActiveItem({ taskID, sessionID: undefined })
  if (row?.kind === "task") {
    setComposerIntent({ productPillar: row.productPillar, conversationTarget: "mission" })
  }
  resetCenterWorkbenchToPrimaryPanel("task", false, directory)
  await selectTask(taskID, { directory, selectionEpoch: admission.epoch, authority })
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
}

async function selectConversationWithUILifecycle(
  sessionID: string,
  directory: string,
  experience: "chat" | "work",
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection({
    kind: "session",
    id: sessionID,
    directory,
    sessionKind: "conversation",
    experience,
  })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") {
    await revealCurrentConversationFromBoard(authority, dismissSettings)
    return
  }
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  setComposerIntent({ productPillar: productPillarFromConversationExperience(experience), conversationTarget: "chat" })
  bumpWorkspaceEpoch()
  resetCenterWorkbenchToPrimaryPanel("chat", false, directory)
  try {
    await selectConversationSession({ sessionID, directory, experience, selectionEpoch: admission.epoch, authority })
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(admission.epoch)) return
    throw error
  }
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
}

async function openAutomationSession(session: AutomationRunSession): Promise<void> {
  if (session.kind === "mission") {
    if (!session.productPillar) throw new Error("Mission automation session is missing its persisted product pillar")
    await openMissionWithUILifecycle({ sessionID: session.id, productPillar: session.productPillar }, session.directory)
    return
  }
  await selectConversationWithUILifecycle(session.id, session.directory, session.experience ?? "chat")
}

function showRightDockForExplicitAction(): void {
  if (primaryWorkspaceSurface() === "mission-board") setPrimaryWorkspaceSurface("conversation")
  setRightDockVisible(true)
}

function openRightDockPanel(panel: RightDockPanel, onReveal?: RightDockReveal): void {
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

function handleRightDockTextShortcut(
  event: KeyboardEvent & { currentTarget: HTMLDivElement },
  fileShortcuts: FileEditorTextShortcuts | undefined,
): void {
  if (
    event.defaultPrevented || event.isComposing || event.shiftKey ||
    !(event.ctrlKey || event.metaKey) || !rightDockOpen()
  ) return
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

function openProjectFiles(): void {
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
    ) return
    focusExplorerSearchField(view)
  })
}

function openWorkspaceSearchPanel(): void {
  openRightDockPanel("search", (view) => {
    if (!rightDockOpen() || rightDockActiveTabID() !== "search") return
    focusWorkspaceSearchField(view, true)
  })
}

function handleToggleRightDockSplit(): void {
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

function handleSwapRightDockSplit(): void {
  if (!swapRightDockSplitPanes()) return
  const nextActive = rightDockActiveTabID()
  if (nextActive?.startsWith("file:")) selectFileTab(nextActive)
}

function openRightDockPanelInSplit(panel: RightDockPanel): void {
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

function openNewTerminalTab(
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
  if (options?.reveal !== false) scheduleRightDockReveal(tabID)
}

function openOrFocusTerminalTab(): void {
  const existing = untrack(rightDockTabs).find((tab) => tab.panel === "terminal")
  if (existing) {
    showRightDockForExplicitAction()
    selectRightDockTab(existing.id)
    scheduleRightDockReveal(existing.id)
    return
  }
  openNewTerminalTab()
}

function presentRightDockPanel(panel: RightDockPanel): void {
  if (primaryWorkspaceSurface() !== "conversation") return
  setRightDockVisible(true)
  openRightDockSingleton(panel)
}

function openSubagentConversation(sessionID: string): void {
  const value = sessionID.trim()
  if (!value) throw new Error("Sub-agent conversation session ID is required")
  setSelectedSubagentSessionID(value)
  openRightDockPanel("subagent")
}

function openRightDockAddMenu(): void {
  showRightDockForExplicitAction()
  setRightDockOverflowMenuOpen(false)
  setRightDockAddMenuOpen(true)
}

function registerPrimaryBrowserPreviewController(controller: BrowserPreviewPanelController): () => void {
  primaryBrowserPreviewController = controller
  const pendingNavigation = pendingPrimaryBrowserPreviewNavigation
  if (pendingNavigation) {
    queueMicrotask(() => {
      if (
        primaryBrowserPreviewController !== controller ||
        pendingPrimaryBrowserPreviewNavigation !== pendingNavigation
      ) {
        return
      }
      pendingPrimaryBrowserPreviewNavigation = undefined
      controller.navigate(pendingNavigation.url)
    })
  }
  return () => {
    if (primaryBrowserPreviewController === controller) primaryBrowserPreviewController = undefined
  }
}

function openBrowserPreviewFromMessage(url: string): void {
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
    (tab) =>
      tab.panel === "browser" &&
      !tab.taskPreview &&
      (currentUrls[tab.id] === normalized || tab.initialUrl === normalized),
  )
  showRightDockForExplicitAction()
  if (existing) {
    selectRightDockTab(existing.id)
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

function isMissionSessionSource(): boolean {
  return boardStore.selectedSource?.kind === "session" && !isConversationSource()
}

function refreshWorkspaceConfiguration(directory: string): void {
  const authority = captureApiAuthority()
  void loadConfigInfo(undefined, { authority, directory }).catch((error) => {
    if (isApiAuthorityCurrent(authority) && activeDirectory() === directory) {
      AppLog.warn("config", "Workspace configuration refresh failed", { directory, error: String(error) })
    }
  })
}

function handleWorkLedgerStreamEvent(event: WorkLedgerStreamEvent): void {
  if (event.type === "work-ledger.side-chat-changed") return
  if (event.type === "work-ledger.file-changed") {
    requestOpenFileDiskCheck(event)
    return
  }
  if (event.type === "work-ledger.connected") {
    requestOpenFileDiskCheck()
    if (appStore.config !== null) refreshWorkspaceConfiguration(activeDirectory())
    if (boardStore.vcsDirectory) void refreshActiveProjectMetadata().catch(() => undefined)
  }
  if (event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated") {
    if (event.directory) {
      observeFileWorkbenchCheckout(event.directory)
      void refreshActiveProjectMetadata(event.directory).catch(() => undefined)
    }
    return
  }
  if (event.type === "work-ledger.changed" && event.sourceType === "project.config.changed") {
    const directory = activeDirectory()
    if (!directory || !event.directory || projectDirectoryKey(directory) !== projectDirectoryKey(event.directory)) return
    refreshWorkspaceConfiguration(directory)
    return
  }
  if (event.type === "work-ledger.changed" && event.sourceType === "global.disposed") {
    if (!activeDirectory()) refreshWorkspaceConfiguration("")
    return
  }
  if (event.type === "work-ledger.changed" && event.sourceType === "automation.execution.changed") return
  const authority = captureApiAuthority()
  const selectedSource = boardStore.selectedSource
  refreshWorkLedgerViews(event.type === "work-ledger.changed" ? event : undefined)
  if (event.type === "work-ledger.changed" && event.sourceType === "project.memory.notice.changed") {
    void refreshProjectMemory({ authority }).catch((error) => {
      if (isApiAuthorityCurrent(authority))
        AppLog.warn("project-memory", "Project MEMORY.MD notice refresh failed", { error: String(error) })
    })
  }
  const missionHandoff = activeMissionHandoff(event, selectedSource)
  if (missionHandoff) {
    runMainAsync("work-ledger.mission-handoff", async () => {
      try {
        const opened = await openMissionSession(
          missionHandoff,
          missionHandoff.directory,
          beginWorkspaceSelection(),
          authority,
        )
        if (!opened) return
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return
        throw error
      }
      await archiveConversationHandoffCaller(
        {
          sessionID: missionHandoff.callerSessionID,
          directory: missionHandoff.directory,
          experience: missionHandoff.callerExperience,
        },
        authority,
      )
    })
    return
  }
  const conversationHandoff = activeConversationHandoff(event, selectedSource)
  if (!conversationHandoff) return
  runMainAsync("work-ledger.conversation-handoff", async () => {
    const selectionEpoch = beginWorkspaceSelection()
    try {
      await selectConversationSession({
        authority,
        sessionID: conversationHandoff.sessionID,
        directory: conversationHandoff.directory,
        experience: conversationHandoff.experience,
        selectionEpoch,
      })
      if (!ownsWorkspaceSelection(selectionEpoch) || !isApiAuthorityCurrent(authority)) return
      setComposerIntent({
        productPillar: productPillarFromConversationExperience(conversationHandoff.experience),
        conversationTarget: "chat",
      })
      setPrimaryCenterPanel("chat")
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return
      throw error
    }
    await archiveConversationHandoffCaller(
      {
        sessionID: conversationHandoff.callerSessionID,
        directory: conversationHandoff.directory,
        experience: conversationHandoff.callerExperience,
      },
      authority,
    )
  })
}

async function archiveConversationHandoffCaller(
  target: {
    sessionID: string
    directory: string
    experience: "chat" | "work"
  },
  authority = captureApiAuthority(),
): Promise<void> {
  assertApiAuthorityCurrent(authority)
  await setConversationSessionArchived({ ...target, authority }, true)
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews({ sessionID: target.sessionID, conversationExperience: target.experience })
}

function focusComposerInput(origin: Element | null): void {
  const target = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
  queueMicrotask(() => {
    if (document.activeElement !== origin && document.activeElement !== document.body) return
    if (target?.isConnected && !target.disabled && target.getClientRects().length &&
      !target.closest('[inert], [hidden], [aria-hidden="true"]')) target.focus({ preventScroll: true })
  })
}

async function applyComposerIntent(
  intent: ComposerIntent,
  selectionEpoch: number,
  focusOrigin: Element | null,
  authority = captureApiAuthority(),
  retainProjectFiles = false,
): Promise<void> {
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(selectionEpoch)
  const currentDraftKey = panelComposerDraftKey()
  const launcherDraftKey = newRequestComposerDraftKey()
  const currentDraft = composerDraftText(currentDraftKey)
  if (currentDraftKey !== launcherDraftKey && currentDraft) setComposerDraft(launcherDraftKey, currentDraft)
  setComposerIntent(intent)
  runMainAsync("composer.remember-project-intent", () => rememberProjectComposerIntent(activeDirectory(), intent))
  resetCenterWorkbenchToPrimaryPanel(intent.conversationTarget === "mission" ? "mission" : "chat", retainProjectFiles)
  await selectTask("", { preserveComposerAttachments: true, selectionEpoch, authority })
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(selectionEpoch)
  focusComposerInput(focusOrigin)
}

async function handleComposerIntentChange(intent: ComposerIntent): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection("project-launch")
  if (admission.kind === "unchanged") return
  await closeConfigDialog()
  assertApiAuthorityCurrent(authority)
  await applyComposerIntent(intent, admission.epoch, focusOrigin, authority, admission.retainedProjectFiles)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  if (!activeDirectory()) replaceWorkspaceLocation({ kind: "launcher", ...intent })
}

async function selectWorkLedgerTask(row: WorkLedgerTaskRow, dismissSettings?: WorkspaceSettingsDismissal): Promise<void> {
  await selectTaskWithUILifecycle(row.id, row.directory, dismissSettings)
}

async function openWorkLedgerChat(row: WorkLedgerChatRow, dismissSettings?: WorkspaceSettingsDismissal): Promise<void> {
  await selectConversationWithUILifecycle(row.sessionID, row.directory, row.experience, dismissSettings)
}

async function openGlobalComposer(intent: ComposerIntent): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  try {
    await closeConfigDialog()
    assertApiAuthorityCurrent(authority)
    await openGlobalChatLauncher(admission.epoch)
    assertApiAuthorityCurrent(authority)
    await applyComposerIntent(intent, admission.epoch, focusOrigin, authority)
    assertApiAuthorityCurrent(authority)
    assertUserNavigationCurrent(admission.epoch)
    replaceWorkspaceLocation({ kind: "launcher", ...intent })
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(admission.epoch)) return
    throw error
  }
}

async function startWorkLedgerMulticaImport(directory: string): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.new_chat_missing_directory"))
  const model = appStore.composerModel.trim()
  if (!model) {
    await showAppDialog({
      title: t("multica_import.model_required_title"),
      message: t("multica_import.model_required_message"),
      kind: "warning",
    })
    return
  }
  const confirmation = await showAppDialog({
    title: t("multica_import.confirm_title"),
    message: t("multica_import.confirm_message", { directory: projectDirectory }),
    cancel: true,
    okLabel: t("multica_import.confirm_action"),
  })
  if (!confirmation.confirmed) return
  assertApiAuthorityCurrent(authority)
  const admission = await requestWorkspaceSelection()
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  resetCenterWorkbenchToPrimaryPanel("mission", false, projectDirectory)
  setMissionLauncherSubmitting(true)
  try {
    const result = await wakeMission({
      authority,
      directory: projectDirectory,
      text: t("multica_import.mission_request"),
      model,
      productPillar: "code",
      expertSquadIDs: [],
    })
    if (!isApiAuthorityCurrent(authority)) return
    await openMissionSession(result, projectDirectory, selectionEpoch, authority)
    if (!isApiAuthorityCurrent(authority)) return
    refreshWorkLedgerViews()
  } finally {
    if (isApiAuthorityCurrent(authority)) setMissionLauncherSubmitting(false)
  }
}

async function selectWorkLedgerProject(directory: string): Promise<void> {
  const focusOrigin = document.activeElement
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.new_chat_missing_directory"))
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  await closeConfigDialog()
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const intent = projectComposerIntent(settingsStore.serverUrl, projectDirectory)
  setComposerIntent(intent)
  resetCenterWorkbenchToPrimaryPanel(intent.conversationTarget === "mission" ? "mission" : "chat", false, projectDirectory)
  await applyDirectory(projectDirectory, {
    save: true,
    restoreWorkspace: false,
    selectionEpoch: admission.epoch,
    authority,
  })
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
  bumpWorkspaceEpoch()
  focusComposerInput(focusOrigin)
}

async function deleteWorkLedgerProject(directory: string, presentation: ProjectActionPresentation): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.delete_missing_directory"))
  const dialog = await showAppDialog({
    ...presentation,
    title: t("project.delete_title"),
    message: t("project.delete_confirm", { directory: projectDirectory }),
    cancel: true,
    okLabel: t("common.delete"),
    okTone: "danger",
  })
  if (!dialog.confirmed) return
  assertApiAuthorityCurrent(authority)
  const outcome = await deleteProjectState(
    projectDirectory,
    {
      surface: "overlay.work_ledger",
      reason: "Operator deleted the project from Work Ledger",
    },
    authority,
  )
  if (!isApiAuthorityCurrent(authority)) return
  const diagnosticID =
    outcome.status === "deleted"
      ? `project:delete:${outcome.result.projectID}`
      : `project:delete:already-absent:${projectDirectory}`
  runPostCommitUiEffect({ id: `${diagnosticID}:close`, title: "Project deletion committed" }, () => {
    if (activeDirectory().trim() === projectDirectory) {
      void leaveUnavailableProject(projectDirectory).catch((error) => {
        reportError({
          id: `${diagnosticID}:directory-free-workspace`,
          title: "Project deletion committed but workspace transition failed",
          message: error instanceof Error ? error.message : String(error),
          details: formatErrorDetails(error),
        })
      })
    }
  })
  runPostCommitUiEffect({ id: `${diagnosticID}:refresh`, title: "Project deletion committed" }, () => {
    refreshWorkLedgerViews()
  })
  runPostCommitUiEffect({ id: `${diagnosticID}:notification`, title: "Project deletion committed" }, () => {
    const directory = outcome.status === "deleted" ? outcome.result.directory : outcome.directory
    if (outcome.status === "deleted" && outcome.result.status === "committed_with_residue") {
      reportWarning({
        id: diagnosticID,
        title: t("project.delete_cleanup_pending_title"),
        message: t("project.delete_cleanup_pending", {
          directory,
          reason: outcome.result.residue.map((item) => `${item.path}: ${item.message}`).join("; "),
        }),
      })
      return
    }
    reportSuccess({
      id: diagnosticID,
      title: t("project.delete_success_title"),
      message: t("project.delete_success", { directory }),
    })
  })
}

async function openWorkLedgerProjectDirectory(directory: string): Promise<void> {
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.open_missing_directory"))
  await openDirectory(projectDirectory)
}

async function renameWorkLedgerProject(directory: string, currentName: string, presentation: ProjectActionPresentation): Promise<void> {
  const authority = captureApiAuthority()
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error(t("project.rename_missing_directory"))
  await showAppDialog({
    ...presentation,
    title: t("project.rename_title"),
    message: t("project.rename_message", { directory: projectDirectory }),
    input: true,
    inputLabel: t("project.rename_input_label"),
    inputValue: currentName.trim(),
    inputPlaceholder: t("project.rename_input_placeholder"),
    inputRequired: true,
    inputRequiredMessage: t("project.rename_name_required"),
    cancel: true,
    okLabel: t("project.rename_menu_label"),
    onConfirm: async (value) => {
      const name = String(value || "").trim()
      if (name === currentName.trim()) return
      assertApiAuthorityCurrent(authority)
      await renameProjectRecord(projectDirectory, name, authority)
      if (!isApiAuthorityCurrent(authority)) return
      runPostCommitUiEffect({ id: `project:rename:${projectDirectory}`, title: t("project.rename_title") }, () =>
        refreshWorkLedgerViews(),
      )
    },
  })
}

async function promoteWorkLedgerAnonymousProject(directory: string, presentation: ProjectActionPresentation): Promise<void> {
  const authority = captureApiAuthority()
  const source = directory.trim()
  if (!source) throw new Error(t("project.promote_anonymous_missing_directory"))
  const nameDialog = await showAppDialog({
    ...presentation,
    title: t("project.promote_anonymous_title"),
    message: t("project.promote_anonymous_message"),
    input: true,
    inputLabel: t("project.rename_input_label"),
    inputPlaceholder: t("project.rename_input_placeholder"),
    inputRequired: true,
    inputRequiredMessage: t("project.rename_name_required"),
    cancel: true,
    okLabel: t("common.continue"),
  })
  if (!nameDialog.confirmed) return
  const name = String(nameDialog.value || "").trim()
  if (!name) throw new Error(t("project.rename_name_required"))
  const destinationParent = await chooseWorkspaceDirectory({
    title: t("project.promote_anonymous_parent_title"),
    message: t("project.promote_anonymous_parent_message", { name }),
    okLabel: t("common.continue"),
    presentation,
  })
  if (!destinationParent) return
  assertApiAuthorityCurrent(authority)
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  const owns = () => isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(admission.epoch)
  const selectedDirectory = boardStore.selectedSource?.directory || activeDirectory()
  const switching = projectDirectoryKey(selectedDirectory) === projectDirectoryKey(source)
  // Retire the selected reader before its directory can move. Failed promotion
  // restores the same view through the existing selection-loading lifetime.
  if (switching) setBoardStore("taskSwitching", true)
  try {
    const result = await promoteAnonymousProject(source, destinationParent, name, authority)
    if (!owns()) return
    const applied = await applyDirectory(result.directory, {
      save: true,
      restoreWorkspace: false,
      selectionEpoch: admission.epoch,
      authority,
    })
    if (!applied || !owns()) return
    refreshWorkLedgerViews()
    if (result.cleanupPending) {
      reportWarning({
        id: `project:promote:${result.project.id}:cleanup`,
        title: t("project.promote_anonymous_success_title"),
        message: t("project.promote_anonymous_cleanup_pending"),
      })
    } else {
      reportSuccess({
        id: `project:promote:${result.project.id}`,
        title: t("project.promote_anonymous_success_title"),
        message: t("project.promote_anonymous_success", { directory: result.directory }),
      })
    }
  } finally {
    if (switching && owns()) setBoardStore("taskSwitching", false)
  }
}

async function openWorkLedgerMission(row: WorkLedgerMissionRow, dismissSettings?: WorkspaceSettingsDismissal): Promise<void> {
  await openMissionWithUILifecycle(
    {
      missionID: row.missionID,
      sessionID: row.sessionID,
      created: false,
      productPillar: row.productPillar,
      title: row.title,
    },
    row.directory,
    dismissSettings,
  )
}

function openMissionBoard(): void {
  supersedePendingWorkspaceSelection()
  batch(() => {
    setRightDockVisible(false)
    setPrimaryWorkspaceSurface("mission-board")
  })
  queueMicrotask(() => document.getElementById("missionBoardTitle")?.focus())
}

function missionBoardProjectDirectories(): string[] {
  const currentDirectory = activeDirectory().trim()
  return [...new Set([...(currentDirectory ? [currentDirectory] : []), ...workLedgerProjectDirectories()])]
}

async function createMissionBoardDraft(input: MissionManualCreateRequest): Promise<MissionRecord> {
  const authority = captureApiAuthority()
  const created = await createMissionDraft({ ...input, authority })
  assertApiAuthorityCurrent(authority)
  refreshWorkLedgerViews({ sessionID: created.sessionID })
  return created
}

async function createMissionBoardWithAI(input: MissionCreateRequest): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection()
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  resetCenterWorkbenchToPrimaryPanel("mission", false, input.directory)
  const result = await wakeMission({
    authority,
    directory: input.directory,
    text: input.request,
    productPillar: input.productPillar,
    expertSquadIDs: input.expertSquadIDs,
    requestID: input.requestID,
  })
  refreshWorkLedgerViews()
  assertUserNavigationCurrent(selectionEpoch)
  if (!isApiAuthorityCurrent(authority)) return
  await openMissionSession(result, input.directory, selectionEpoch, authority)
  assertUserNavigationCurrent(selectionEpoch)
}

async function dispatchMissionBoardDraft(mission: MissionRecord): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection()
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") return
  const selectionEpoch = admission.epoch
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Mission action superseded", "AbortError")
  resetCenterWorkbenchToPrimaryPanel("mission", false, mission.directory)
  const result = await dispatchMission({ missionID: mission.missionID, directory: mission.directory, authority })
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
  assertUserNavigationCurrent(selectionEpoch)
  await openMissionSession(result, mission.directory, selectionEpoch, authority)
  assertUserNavigationCurrent(selectionEpoch)
}

async function confirmDeleteMissionBoardMission(
  mission: MissionRecord,
  opener: HTMLButtonElement | undefined,
): Promise<boolean> {
  const confirmation = await showAppDialog({
    title: t("mission_board.delete.title"),
    message: t("mission_board.delete.confirm", { title: mission.title || mission.missionID }),
    cancel: true,
    okLabel: t("common.delete"),
    okTone: "danger",
    returnFocusTarget: () => opener ?? null,
  })
  return confirmation.confirmed
}

async function deleteMissionBoardMission(mission: MissionRecord): Promise<boolean> {
  const authority = captureApiAuthority()
  const deleted = await deleteMission(
    { missionID: mission.missionID, directory: mission.directory, authority },
    {
      surface: "overlay.work_ledger",
      reason: "Operator permanently deleted the Mission from Mission Board",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return deleted
  if (!deleted) throw new Error(t("mission_board.delete.failed"))

  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === mission.sessionID) {
    runPostCommitUiEffect(
      { id: `mission:delete-selection:${mission.missionID}`, title: "Mission deletion committed" },
      () => {
        void selectTask("", { selectionEpoch: beginWorkspaceSelection() }).catch((error) =>
          reportOverlayRuntimeError("mission-board.delete-selection", error),
        )
      },
    )
  }
  refreshWorkLedgerViews()
  reportSuccess({
    id: `mission:delete:${mission.missionID}`,
    title: t("mission_board.delete.succeeded"),
    message: mission.title || mission.missionID,
  })
  return true
}

async function abortWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await abortMission(
    { missionID: row.missionID, directory: row.directory, authority },
    {
      surface: "overlay.work_ledger",
      reason: "Operator aborted the Mission from Work Ledger",
    },
  )
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("mission.error.action.abort"))
  refreshWorkLedgerViews()
}

async function downloadWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await downloadMissionProjectArchive({ missionID: row.missionID, directory: row.directory })
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("work_ledger.action.mission_download_failed"))
  reportSuccess({
    id: `mission:download-project:${row.missionID}`,
    title: t("work_ledger.action.mission_download_started"),
    message: row.title || row.missionID,
  })
}

async function renameWorkLedgerMission(row: WorkLedgerMissionRow, presentation?: WorkLedgerRenamePresentation): Promise<void> {
  const authority = captureApiAuthority()
  await showAppDialog({
    ...presentation,
    title: t("work_ledger.action.rename_mission"),
    input: true,
    inputLabel: t("work_ledger.action.rename_placeholder"),
    inputPlaceholder: t("work_ledger.action.rename_placeholder"),
    inputValue: row.title || row.missionID,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === (row.title || "").trim()) return
      assertApiAuthorityCurrent(authority)
      await renameMission({ missionID: row.missionID, directory: row.directory, authority }, title)
      if (!isApiAuthorityCurrent(authority)) return
      runPostCommitUiEffect({ id: `mission:rename:${row.missionID}`, title: t("work_ledger.action.rename_mission") }, () =>
        refreshWorkLedgerViews({ sessionID: row.sessionID }),
      )
    },
  })
}

async function archiveWorkLedgerMission(row: WorkLedgerMissionRow): Promise<void> {
  const authority = captureApiAuthority()
  await setMissionArchived({ missionID: row.missionID, sessionID: row.sessionID, directory: row.directory, authority }, true, {
    surface: "overlay.work_ledger",
    reason: "Operator archived the Mission from Work Ledger",
  })
  if (!isApiAuthorityCurrent(authority)) return
  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === row.sessionID) {
    void selectTask("", { selectionEpoch: beginWorkspaceSelection() }).catch((error) => {
      runPostCommitUiEffect(
        { id: `mission:archive-selection-cleanup:${row.missionID}`, title: "Mission archive committed" },
        () =>
          reportWarning({
            id: `mission:archive-selection-cleanup:${row.missionID}`,
            title: t("common.error"),
            message: error instanceof Error ? error.message : String(error),
            details: formatErrorDetails(error),
          }),
      )
    })
  }
  runPostCommitUiEffect({ id: `mission:archive-refresh:${row.missionID}`, title: "Mission archive committed" }, () =>
    refreshWorkLedgerViews(),
  )
}

async function cancelWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  await cancelTask({ taskID: row.id, directory: row.directory, authority }, {
    surface: "overlay.work_ledger",
    reason: "Operator cancelled the task from Work Ledger",
  })
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
}

async function downloadWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await downloadTaskProjectArchive({ taskID: row.id, directory: row.directory })
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error(t("task.download_project_failed", { error: row.id }))
  reportSuccess({
    id: `task:download-project:${row.id}`,
    title: t("task.download_project_started_title"),
    message: row.title || row.id,
  })
}

async function renameWorkLedgerTask(row: WorkLedgerTaskRow, presentation?: WorkLedgerRenamePresentation): Promise<void> {
  const authority = captureApiAuthority()
  await showAppDialog({
    ...presentation,
    title: t("task.rename_button_title"),
    input: true,
    inputLabel: t("task.rename_placeholder"),
    inputPlaceholder: t("task.rename_placeholder"),
    inputValue: row.title || row.id,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === (row.title || "").trim()) return
      assertApiAuthorityCurrent(authority)
      const ok = await renameTask({ taskID: row.id, directory: row.directory, authority }, title)
      if (!isApiAuthorityCurrent(authority)) return
      if (!ok) throw new Error(t("task.rename_placeholder"))
      runPostCommitUiEffect({ id: `task:rename:${row.id}`, title: t("task.rename_button_title") }, () =>
        refreshWorkLedgerViews(),
      )
    },
  })
}

async function archiveWorkLedgerTask(row: WorkLedgerTaskRow): Promise<void> {
  const authority = captureApiAuthority()
  await setTaskArchived({ taskID: row.id, directory: row.directory, authority }, true, {
    surface: "overlay.work_ledger",
    reason: "Operator archived the task from Work Ledger",
  })
  if (!isApiAuthorityCurrent(authority)) return
  runPostCommitUiEffect({ id: `task:archive-refresh:${row.id}`, title: "Task archive committed" }, () =>
    refreshWorkLedgerViews(),
  )
}

async function stopWorkLedgerChat(row: WorkLedgerChatRow): Promise<void> {
  const authority = captureApiAuthority()
  const ok = await stopConversationSession({
    authority,
    sessionID: row.sessionID,
    directory: row.directory,
    experience: row.experience,
  })
  if (!isApiAuthorityCurrent(authority)) return
  if (!ok) throw new Error("Coding assistant stop failed")
  refreshWorkLedgerViews({ sessionID: row.sessionID, conversationExperience: row.experience })
}

async function forkWorkLedgerChat(
  row: WorkLedgerChatRow,
  options: {
    isolation?: SessionForkIsolation
    messageID?: string
    throughMessageID?: string
    initialDraft?: string
    sourceDraft?: ComposerDraftRevision
  } = {},
): Promise<void> {
  const authority = captureApiAuthority()
  const focusOrigin = document.activeElement
  const hasExplicitBoundary = Boolean(options.messageID || options.throughMessageID)
  const forked = await forkConversationSession({
    sessionID: row.sessionID,
    directory: row.directory,
    authority,
    ...(options.messageID ? { messageID: options.messageID } : {}),
    ...(options.throughMessageID ? { throughMessageID: options.throughMessageID } : {}),
    ...(options.isolation ? { isolation: options.isolation } : {}),
    ...(!hasExplicitBoundary && row.status === "active" ? { settledOnly: true } : {}),
  })
  if (!isApiAuthorityCurrent(authority)) return
  if (options.sourceDraft) {
    void clearComposerDraftRevision(options.sourceDraft)
  }
  const initialDraft = options.initialDraft?.trim()
  if (initialDraft) {
    setComposerDraft(workspaceComposerDraftKey("", forked.id, forked.directory), initialDraft)
  }
  await selectConversationWithUILifecycle(forked.id, forked.directory, row.experience)
  if (!isApiAuthorityCurrent(authority)) return
  refreshWorkLedgerViews()
  if (initialDraft) {
    queueMicrotask(() => {
      if (document.querySelector(".dialog")) return
      const target = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
      if (
        target?.isConnected &&
        !target.disabled &&
        target.getClientRects().length &&
        !target.closest('[inert], [hidden], [aria-hidden="true"]')
      ) {
        target.focus({ preventScroll: true })
        try {
          const length = target.value.length
          target.setSelectionRange(length, length)
        } catch {
          /* detached native input */
        }
      }
    })
  } else {
    focusComposerInput(focusOrigin)
  }
}

async function renameWorkLedgerChat(row: WorkLedgerChatRow, presentation?: WorkLedgerRenamePresentation): Promise<void> {
  const authority = captureApiAuthority()
  await showAppDialog({
    ...presentation,
    title: t("work_ledger.action.rename_chat"),
    input: true,
    inputLabel: t("work_ledger.action.rename_placeholder"),
    inputPlaceholder: t("work_ledger.action.rename_placeholder"),
    inputValue: row.title || row.sessionID,
    inputMaxLength: 200,
    inputRequired: true,
    inputRequiredMessage: t("dialog.input_required"),
    cancel: true,
    okLabel: t("common.ok"),
    onConfirm: async (value) => {
      const title = String(value || "").trim()
      if (title === (row.title || "").trim()) return
      assertApiAuthorityCurrent(authority)
      await renameConversationSession(
        { sessionID: row.sessionID, directory: row.directory, experience: row.experience, authority },
        title,
      )
      if (!isApiAuthorityCurrent(authority)) return
      runPostCommitUiEffect({ id: `chat:rename:${row.sessionID}`, title: t("work_ledger.action.rename_chat") }, () =>
        refreshWorkLedgerViews({ sessionID: row.sessionID, conversationExperience: row.experience }),
      )
    },
  })
}

async function archiveWorkLedgerChat(row: WorkLedgerChatRow): Promise<void> {
  const authority = captureApiAuthority()
  await setConversationSessionArchived(
    { sessionID: row.sessionID, directory: row.directory, experience: row.experience, authority },
    true,
  )
  if (!isApiAuthorityCurrent(authority)) return
  if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === row.sessionID) {
    void selectTask("", { selectionEpoch: beginWorkspaceSelection() }).catch((error) => {
      runPostCommitUiEffect(
        { id: `chat:archive-selection-cleanup:${row.sessionID}`, title: "Chat archive committed" },
        () =>
          reportWarning({
            id: `chat:archive-selection-cleanup:${row.sessionID}`,
            title: t("common.error"),
            message: error instanceof Error ? error.message : String(error),
            details: formatErrorDetails(error),
          }),
      )
    })
  }
  runPostCommitUiEffect({ id: `chat:archive-refresh:${row.sessionID}`, title: "Chat archive committed" }, () =>
    refreshWorkLedgerViews({ sessionID: row.sessionID, conversationExperience: row.experience }),
  )
}

async function setActiveWorkLedgerItemPinned(
  row: WorkLedgerTaskRow | WorkLedgerMissionRow | WorkLedgerChatRow,
  pinned: boolean,
): Promise<void> {
  const authority = captureApiAuthority()
  await setWorkLedgerItemPinned({ row, pinned, authority })
  if (!isApiAuthorityCurrent(authority)) return
  if (row.kind === "task") refreshWorkLedgerViews({ taskID: row.id })
  else refreshWorkLedgerViews({
    sessionID: row.sessionID,
    conversationExperience: row.kind === "chat" ? row.experience : undefined,
  })
}

function assertDebugSelectionCurrent(source: BoardSource): void {
  const current = boardStore.selectedSource
  if (!current || current.kind !== source.kind || current.id !== source.id) {
    throw new Error(`Conversation selection changed while collecting debug information; retry the copy action`)
  }
  const expectedDirectory = normalizeDebugDirectory(source.directory)
  const currentDirectory = normalizeDebugDirectory(current.directory)
  if (expectedDirectory && currentDirectory && expectedDirectory !== currentDirectory) {
    throw new Error(`Conversation directory changed while collecting debug information; retry the copy action`)
  }
}

async function openExpertSquadMarketForProject(projectDirectory?: string): Promise<void> {
  const requestedDirectory = projectDirectory?.trim() ?? ""
  if (requestedDirectory && requestedDirectory !== activeDirectory().trim()) {
    const admission = await requestWorkspaceSelection()
    if (admission.kind === "unchanged") return
    const applied = await applyDirectory(requestedDirectory, {
      selectionEpoch: admission.epoch,
      save: false,
      persist: false,
      restoreWorkspace: false,
    })
    if (!applied) throw new DOMException("Project navigation superseded", "AbortError")
  } else if (!requestedDirectory && !activeDirectory().trim()) {
    const admission = await requestWorkspaceSelection()
    if (admission.kind === "unchanged") return
    await resolveGlobalComposerProject({ kind: "admitted", selectionEpoch: admission.epoch }).promise
  }
  await openConfigDialog("expert-squad-install")
}

async function searchProjectMarketExpertSquads(
  projectDirectory: string,
  query: string,
  productPillar: ProductPillar,
): Promise<readonly ExpertSquadMarketIndexItem[]> {
  const page = await loadExpertSquadMarket(projectDirectory, {
    query: query.trim().slice(0, 500),
    availability: "available",
    productPillar,
    limit: 3,
  })
  return page.entries
}

function installMissionMarketExpertSquad(projectDirectory: string, item: ExpertSquadMarketIndexItem) {
  return installExpertSquadMarketPackage(projectDirectory, item, "project")
}

async function openMissionMarketExpertSquad(item: ExpertSquadMarketIndexItem): Promise<void> {
  const opened = await nativeOpen(
    expertSquadPublicMarketURL({ namespace: item.namespace, id: item.id, locale: localeTag() }),
  )
  if (!opened) throw new Error(t("mission_board.create.market_open_unavailable"))
}
async function copyActiveConversationDebug(ownsAction: () => boolean): Promise<void> {
  if (!ownsAction()) return
  const initialSource = boardStore.selectedSource
  const selectedSource = initialSource ? ({ ...initialSource } as BoardSource) : null
  const taskSelectionError = boardStore.taskSelectionError
  const selectedTaskFailure =
    selectedSource?.kind === "task" && taskSelectionError?.taskID === selectedSource.id ? taskSelectionError : null
  if (!selectedSource) throw new Error("No active Task or Chat")
  selectedSource.directory = requireDebugProjectDirectory(
    String(selectedSource.directory ?? "").trim() ||
      (selectedSource.kind === "session" ? (optionalConversationSourceDirectory(selectedSource) ?? "") : ""),
    t("chat.debug_copy_project_directory_unavailable"),
  )
  assertDebugSelectionCurrent(selectedSource)
  const persistedChat =
    selectedSource.kind === "session"
      ? await loadPersistedChatDebugProjection({
          sessionID: selectedSource.id,
          directory: String(selectedSource.directory),
        })
      : undefined
  if (!ownsAction()) return
  assertDebugSelectionCurrent(selectedSource)
  const taskRootIngressDebug =
    selectedSource.kind === "task"
      ? await apiJson<{ status: "available"; entries: any[] } | { status: "unavailable"; error: string }>(
          taskScopedPath(selectedSource.id, String(selectedSource.directory), "/debug/task-root-ingresses"),
        )
      : undefined
  if (!ownsAction()) return
  assertDebugSelectionCurrent(selectedSource)
  const debugBoard =
    selectedSource.kind === "session"
      ? { ...boardStore.board }
      : {
          ...boardStore.board,
          ...(taskRootIngressDebug?.status === "available" ? { taskRootIngresses: taskRootIngressDebug.entries } : {}),
          ...(taskRootIngressDebug?.status === "unavailable"
            ? { taskRootIngressDebugError: taskRootIngressDebug.error }
            : {}),
        }
  const debugCardTree =
    selectedSource.kind === "session"
      ? ({ cards: { ...cardTreeStore.cards }, order: [...cardTreeStore.order] } as typeof cardTreeStore)
      : cardTreeStore
  const blob =
    selectedSource.kind === "session"
      ? buildChatDebugBlob(debugBoard, selectedSource, debugCardTree, persistedChat!)
      : selectedTaskFailure
        ? buildTaskSelectionErrorDebugBlob(selectedTaskFailure, appStore.enginePaths)
        : buildTaskDebugBlob(debugBoard, selectedSource, appStore.enginePaths)
  if (!blob) {
    throw new Error(selectedSource.kind === "session" ? "No active chat session" : "No active task")
  }
  if (ownsAction()) await writeDebugClipboard(blob)
}

async function renameActiveWorkLedgerItem(
  row: WorkLedgerTaskRow | WorkLedgerMissionRow | WorkLedgerChatRow,
): Promise<void> {
  if (row.kind === "mission") return renameWorkLedgerMission(row)
  if (row.kind === "chat") return renameWorkLedgerChat(row)
  return renameWorkLedgerTask(row)
}

async function archiveActiveWorkLedgerItem(
  row: WorkLedgerTaskRow | WorkLedgerMissionRow | WorkLedgerChatRow,
): Promise<void> {
  if (row.kind === "mission") return archiveWorkLedgerMission(row)
  if (row.kind === "chat") return archiveWorkLedgerChat(row)
  return archiveWorkLedgerTask(row)
}

async function openMissionWithUILifecycle(
  result: Parameters<typeof openMissionSession>[0],
  directory: string,
  dismissSettings: WorkspaceSettingsDismissal = closeConfigDialog,
): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await requestWorkspaceSelection({
    kind: "session",
    id: result.sessionID,
    directory,
    sessionKind: "mission",
  })
  assertApiAuthorityCurrent(authority)
  if (admission.kind === "unchanged") {
    await revealCurrentConversationFromBoard(authority, dismissSettings)
    return
  }
  await dismissSettings(admission.epoch)
  assertApiAuthorityCurrent(authority)
  assertUserNavigationCurrent(admission.epoch)
  resetCenterWorkbenchToPrimaryPanel("mission", false, directory)
  await openMissionSession(result, directory, admission.epoch, authority)
  if (!isApiAuthorityCurrent(authority)) return
  assertUserNavigationCurrent(admission.epoch)
}

async function openMissionSession(
  result: {
    sessionID: string
    missionID?: string
    created?: boolean
    productPillar: "code" | "work"
    title?: string
  },
  directory: string,
  selectionEpoch: number,
  authority = captureApiAuthority(),
): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  const owns = () => ownsWorkspaceSelection(selectionEpoch) && isApiAuthorityCurrent(authority)
  const missionDirectory = directory.trim()
  if (!missionDirectory) throw new Error("openMissionSession: directory is required")
  if (!owns()) {
    return false
  }
  const source = {
    kind: "session" as const,
    id: result.sessionID,
    directory: missionDirectory,
    sessionKind: "mission" as const,
  }
  stopSSE()
  retireChatRequestProjection()
  clearComposerModelProjection()
  cancelConversationReplay()
  setChatAttachments([])
  batch(() => {
    loadConversationUiStateForSource(source, authority)
    resetConversationProjection({ scrollIntent: "bottom", cause: "mission-session-switch" })
    setSelectedSource(source)
    clearBoard()
    setBoardStore("taskSwitching", true)
  })
  try {
    const applied = await applyDirectory(missionDirectory, {
      save: true,
      restoreWorkspace: false,
      preserveSelection: true,
      selectionEpoch,
      authority,
    })
    if (!applied || !owns()) {
      return false
    }
    setComposerIntent({ productPillar: result.productPillar, conversationTarget: "mission" })
    await loadConversation(source, {
      scrollIntent: "bottom",
      resetCause: "mission-session-hydrate",
      directory: missionDirectory,
      authority,
    })
    if (!owns()) return false
    startSSE(source, 0, { directory: missionDirectory, authority })
    void projectComposerModelFromSession(
      { sessionID: result.sessionID, directory: missionDirectory, authority },
      () =>
        owns() && boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === result.sessionID,
    )
    setPrimaryCenterPanel("mission")
    replaceWorkspaceLocation({ kind: "mission", sessionID: result.sessionID, directory: missionDirectory })
    return true
  } catch (error) {
    if (!owns()) return false
    if (boardStore.selectedSource?.kind === "session" && boardStore.selectedSource.id === result.sessionID) {
      batch(() => {
        resetConversationProjection({ scrollIntent: "bottom", cause: "mission-session-switch-failed" })
        clearBoard()
        setPrimaryCenterPanel("mission")
      })
    }
    throw error
  } finally {
    if (owns()) setBoardStore("taskSwitching", false)
  }
}

function focusInitialRestoredTaskWorkspace(): void {
  if (!activeTaskID() || boardStore.selectedSource?.kind !== "task") return
  setPrimaryCenterPanel("task")
}

async function restoreClientLocation(location: ClientWorkspaceLocation, authority: ApiAuthority): Promise<void> {
  assertApiAuthorityCurrent(authority)
  if (location.kind === "launcher") {
    await openGlobalComposer({ productPillar: location.productPillar, conversationTarget: location.conversationTarget })
    return
  }
  if (location.kind === "conversation") {
    await selectConversationWithUILifecycle(location.sessionID, location.directory, location.experience)
    return
  }
  const selectionEpoch = boardStore.selectEpoch
  const workspaceEpoch = settingsStore.workspaceEpoch
  const owns = () =>
    isApiAuthorityCurrent(authority) &&
    boardStore.selectEpoch === selectionEpoch &&
    settingsStore.workspaceEpoch === workspaceEpoch
  let mission: Awaited<ReturnType<typeof loadMissionStatus>>
  try {
    const session = await apiJson<{ kind: string; metadata?: { mission?: { id?: string } } }>(
      directoryScopedPath(`session/${encodeURIComponent(location.sessionID)}`, location.directory),
      { authority },
    )
    if (!owns()) return
    const missionID = session.metadata?.mission?.id
    if (session.kind !== "mission" || !missionID)
      throw new Error("Mission workspace location requires a persisted Mission session")
    mission = await loadMissionStatus({ missionID, directory: location.directory, authority })
    if (!owns()) return
    if (mission.sessionID !== location.sessionID)
      throw new Error("Mission workspace location differs from its persisted Mission")
  } catch (error) {
    if (!owns()) return
    throw error
  }
  await openMissionWithUILifecycle(mission, mission.directory)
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

disposers.push(
  registerReviewPanelPresenter(() => {
    presentRightDockPanel("diff")
  }),
  registerRightDockArtifactPresenter({
    openTab: (tabID) => {
      showRightDockForExplicitAction()
      openRightDockTab({ id: tabID, panel: "artifact" })
      scheduleRightDockReveal(tabID)
    },
    closeTab: (tabID) => {
      void closeRightDockTab(tabID)
    },
  }),
)

function openBlankBrowserTab(tabID = `browser:${randomUUID()}`): void {
  showRightDockForExplicitAction()
  openRightDockTab({
    id: tabID,
    panel: "browser",
  })
  scheduleRightDockReveal(tabID)
}

function captureTabReopenRecord(tab: RightDockTab): Parameters<typeof recordClosedRightDockTab>[0] | undefined {
  if (tab.panel === "file") {
    const target = fileTargetForTab(tab.id)
    if (!target || target.attachment) return undefined
    return {
      id: tab.id,
      panel: "file",
      title: fileTabDisplayTitles().get(tab.id) || filePathLabel(target.displayName || target.path),
      payload: { kind: "file", target: { ...target } },
    }
  }
  if (tab.panel === "browser") {
    const url = untrack(browserPreviewTabUrls)[tab.id] || tab.initialUrl
    return {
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
      id: tab.id,
      panel: "artifact",
      title: entry.title,
      payload: { kind: "artifact", entry },
    }
  }
  return {
    id: tab.id,
    panel: tab.panel,
    payload: { kind: "panel", panel: tab.panel },
  }
}

async function closeRightDockTab(tabID: string): Promise<boolean> {
  const tab = untrack(rightDockTabs).find((item) => item.id === tabID)
  if (!tab) return false
  const reopenRecord = captureTabReopenRecord(tab)
  if (tab.panel === "file") {
    let closed = false
    await runUserNavigation("workspace.close-file", async () => {
      closed = await closeFileTab(tabID)
    })
    if (closed && reopenRecord) recordClosedRightDockTab(reopenRecord)
    return closed
  }
  const termState = tab.panel === "terminal" ? terminalTabState(tabID) : undefined
  const terminalPtyToTerminate =
    tab.panel === "terminal" && termState?.status !== "exited"
      ? { ptyID: termState?.ptyID || tab.ptyID, directory: activeDirectory().trim() }
      : undefined
  removeRightDockTabs((item) => item.id === tabID)
  if (tab.panel === "artifact") {
    removeRightDockArtifactTab(tabID)
  }
  if (tab.panel === "browser") {
    cleanupBrowserTabMetadata([tabID])
  }
  if (tab.panel === "terminal") {
    setTerminalRenameRevisions((current) => {
      if (!Object.hasOwn(current, tabID)) return current
      const next = { ...current }
      delete next[tabID]
      return next
    })
    if (terminalPtyToTerminate?.ptyID && terminalPtyToTerminate.directory) {
      void removePtySession({
        directory: terminalPtyToTerminate.directory,
        ptyID: terminalPtyToTerminate.ptyID,
      }).catch(() => undefined)
    }
  }
  if (reopenRecord) recordClosedRightDockTab(reopenRecord)
  return true
}

async function closeRightDockTabBatch(tabIDs: readonly string[]): Promise<void> {
  for (const id of tabIDs) {
    await closeRightDockTab(id)
  }
}

function reopenLastClosedRightDockTab(): void {
  const record = popClosedRightDockTab()
  if (!record) return
  const payload = record.payload
  if (payload.kind === "file") {
    const target = payload.target
    runUserNavigation("right-dock.reopen-file", async () => {
      if (target.sourceAbsolutePath) {
        await openSourceFileEditor(target.sourceAbsolutePath, { directory: target.directory }, target.range, target.displayName)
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

function openProblemLocation(location: EditorLocation) {
  const directory = activeDirectory().trim()
  if (directory) void openFileEditor(location.path, { directory }, {
    startLine: location.line, endLine: location.line, startColumn: location.character,
  })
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

function activateRightDockTab(tabID: string): void {
  if (!selectRightDockTab(tabID)) return
  if (tabID.startsWith("file:")) selectFileTab(tabID)
  scheduleRightDockReveal(tabID)
}

function renderRsiDockWidth(): void {
  const dock = document.getElementById("rsiDock")
  if (!dock) return
  const scale = currentUIScale()
  const raw = rsiDockWidth()
  const clamped = Number.isFinite(raw) && raw > 0 ? clampRsiDockWidth(raw, scale) : clampRsiDockWidth(RSI_DOCK_DEFAULT_WIDTH, scale)
  if (Number.isFinite(raw) && raw > 0) {
    dock.style.setProperty("--rsi-dock-width", `${clamped}px`)
  } else {
    dock.style.removeProperty("--rsi-dock-width")
  }
  const offset = rsiDockOpen() && !rsiDockExpanded() ? Math.round(clamped + 16 * scale) : 0
  document.documentElement.style.setProperty("--rsi-dock-active-offset", `${offset}px`)
  renderRsiDockHandleSemanticsOnFrame.schedule()
}

function renderRsiDockHandleSemantics(): void {
  const dock = document.getElementById("rsiDock")
  const handle = document.getElementById("rsiDockResizer")
  if (!dock || !handle) return
  if (dock.dataset.open !== "true") {
    handle.removeAttribute("aria-valuemin")
    handle.removeAttribute("aria-valuemax")
    handle.removeAttribute("aria-valuenow")
    return
  }
  const scale = currentUIScale()
  const bounds = rightDockResizeBounds()
  const min = Math.max(bounds.min, clampRsiDockWidth(0, scale) > 0 ? Math.round(380 * scale) : bounds.min)
  handle.setAttribute("aria-valuemin", String(Math.round(min)))
  handle.setAttribute("aria-valuemax", String(Math.round(bounds.max)))
  handle.setAttribute("aria-valuenow", String(Math.round(clampRsiDockWidth(dock.getBoundingClientRect().width, scale))))
}

const renderRsiDockHandleSemanticsOnFrame = createAnimationFrameScheduler(renderRsiDockHandleSemantics)
disposers.push(() => renderRsiDockHandleSemanticsOnFrame.cancel())

function renderRightDockWidth(): void {
  const dock = document.getElementById("rightDock")
  if (!dock) return
  const raw = Number(settingsStore.rightDockWidth)
  if (Number.isFinite(raw) && raw > 0) dock.style.setProperty("--right-dock-width", `${clampRightDockWidth(raw)}px`)
  else dock.style.removeProperty("--right-dock-width")
  renderRightDockHandleSemanticsOnFrame.schedule()
}

function renderRightDockHandleSemantics(): void {
  const dock = document.getElementById("rightDock")
  const handle = document.getElementById("rightDockResizer")
  if (!dock || !handle) return
  if (dock.dataset.open !== "true") {
    handle.removeAttribute("aria-valuemin")
    handle.removeAttribute("aria-valuemax")
    handle.removeAttribute("aria-valuenow")
    return
  }
  const bounds = rightDockResizeBounds()
  handle.setAttribute("aria-valuemin", String(Math.round(bounds.min)))
  handle.setAttribute("aria-valuemax", String(Math.round(bounds.max)))
  handle.setAttribute("aria-valuenow", String(Math.round(clampRightDockWidth(dock.getBoundingClientRect().width))))
}

const renderRightDockHandleSemanticsOnFrame = createAnimationFrameScheduler(renderRightDockHandleSemantics)
disposers.push(() => renderRightDockHandleSemanticsOnFrame.cancel())

const revealPendingRightDockPanelOnFrame = createAnimationFrameScheduler(revealPendingRightDockPanel)
disposers.push(() => {
  revealPendingRightDockPanelOnFrame.cancel()
  pendingRightDockReveal = undefined
})

function scheduleRightDockReveal(tabID: string, onReveal?: RightDockReveal): void {
  pendingRightDockReveal = { tabID, onReveal }
  revealPendingRightDockPanelOnFrame.schedule()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

async function openRenderedLink(element: HTMLElement, open: (source?: string) => void | Promise<void>, paths?: string[]): Promise<void> {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const reveal = fileEditorRevealRevision()
  // Return to the conversation before opening its file workbench or draft dialog.
  const workspace = element.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
  if (workspace) closeArtifactWorkspace(workspace)
  if (document.fullscreenElement?.contains(element)) await document.exitFullscreen()
  assertApiAuthorityCurrent(authority)
  if (!ownsWorkspaceSelection(epoch) || fileEditorRevealRevision() !== reveal) return
  if (paths && paths.length > 1) {
    const choice = await showAppDialog({
      title: t("file_editor.choose_source"),
      select: true,
      selectLabel: t("file_editor.source_path"),
      selectOptions: paths.map(value => ({ value, label: value })),
      selectValue: paths[0],
      cancel: true,
      okLabel: t("common.open"),
      returnFocusTarget: () => element.isConnected ? element : null,
    })
    if (!choice.confirmed || !choice.value || !paths.includes(choice.value)) return
    assertApiAuthorityCurrent(authority)
    if (!ownsWorkspaceSelection(epoch) || fileEditorRevealRevision() !== reveal) return
    await open(choice.value)
    return
  }
  await open(paths?.[0])
}

// Delegate clicks on rendered-markdown file links (see utils/markdown.ts —
// codespans that look like file paths are emitted with data-file-path).
// A single document-level listener keeps this decoupled from the message
// rendering path, which re-runs on every stream tick.
document.addEventListener(
  "click",
  (ev) => {
    if (ev.defaultPrevented) return
    const target = ev.target as HTMLElement | null
    if (!target) return
    const imageTrigger = target.closest<HTMLElement>("[data-image-preview-trigger]")
    if (imageTrigger) {
      const src =
        imageTrigger.getAttribute("data-image-preview-src") ||
        imageTrigger.querySelector("img")?.getAttribute("src") ||
        ""
      const alt =
        imageTrigger.getAttribute("data-image-preview-alt") ||
        imageTrigger.querySelector("img")?.getAttribute("alt") ||
        ""
      ev.preventDefault()
      openImagePreview({ src, alt, filename: imageTrigger.getAttribute("data-image-preview-filename") ?? undefined })
      return
    }
    const citation = target.closest<HTMLButtonElement>("button[data-history-citation]")
    if (citation) {
      ev.preventDefault()
      runMainAsync("conversation.history-citation", () => openRenderedLink(citation, () => openHistoryCitation(citation)))
      return
    }
    const link = target.closest<HTMLElement>(`[${FILE_REFERENCE_PATH_ATTRIBUTE}], [${PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE}]`)
    if (!link) return
    const codeReference = link.hasAttribute(FILE_REFERENCE_PATH_ATTRIBUTE)
    const reference = elementFileReference(link, codeReference ? FILE_REFERENCE_PATH_ATTRIBUTE : PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE)
    if (!reference) return
    ev.preventDefault()
    const preview = link.closest<HTMLElement>(".file-editor-markdown-preview")
    const documentTarget = preview ? selectedFileTarget() : null
    const documentOrigin = preview && documentTarget
      ? { target: documentTarget, position: captureFileDocumentPosition(preview, link, reference.path) }
      : undefined
    const owner = codeReference && !preview && reference.line
      ? link.closest<HTMLElement>("[data-quotation-message][data-quotation-session]") : null
    const bubble = owner?.closest<HTMLElement>("[data-card-id]")
    const card = bubble?.dataset.cardId && bubble.dataset.role !== "user" ? cardTreeStore.cards[bubble.dataset.cardId] : undefined
    const paths = card && owner?.dataset.quotationSession && owner.dataset.quotationMessage
      ? citedProjectPaths(reference, activeDirectory().trim(), card.parts, owner.dataset.quotationSession, owner.dataset.quotationMessage)
      : undefined
    runMainAsync(codeReference ? "workspace.open-file-link" : "workspace.open-project-file", () =>
      openRenderedLink(link, async (source) => {
        if (codeReference) {
          await openPathInSelectedEditor(source ?? reference.path, reference, documentOrigin)
          return
        }
        if (documentOrigin) {
          const path = resolveDocumentFilePath(reference.path, documentOrigin.target)
          await openFileReference(path, { directory: documentOrigin.target.directory }, fileReferenceReveal(reference), documentOrigin)
        } else {
          await openProjectFile(reference.path, reference)
        }
      }, paths),
    )
  },
  listenerOpts,
)

document.addEventListener(
  "click",
  (ev) => {
    const target = ev.target as HTMLElement | null
    if (!target) return
    const anchor = target.closest<HTMLAnchorElement>("a[href]")
    if (!anchor || anchor.hasAttribute(FILE_REFERENCE_PATH_ATTRIBUTE)) return
    const resourceUrl = anchor.getAttribute("data-api-resource-url")
    if (resourceUrl) {
      ev.preventDefault()
      runMainAsync("attachment.open-source", () => openRenderedLink(anchor, async () => {
        openAttachmentPreview({
          url: resourceUrl,
          downloadFilename: anchor.dataset.apiResourceFilename,
          label: anchor.textContent ?? resourceUrl,
          trigger: anchor,
        })
      }))
      return
    }
    const previewUrl = anchor.getAttribute("data-browser-preview-url") || ""
    const href = previewUrl || anchor.getAttribute("href") || ""
    if (!/^https?:\/\//i.test(href)) return
    const modifiedClick = ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0
    const inConversationSurface =
      Boolean(previewUrl) ||
      Boolean(anchor.closest(".msg-text, .md-content, .msg-sources, .side-chat-panel, .subagent-conversation-activity"))
    const canOpenExternalUrl = getHostTransport().capabilities.nativeCommands["open-url"]
    const canOpenNativeBrowserPreview =
      Boolean(previewUrl) && browserPreviewNativeSurfaceAvailable() && browserPreviewNativeUrlNavigationAvailable()
    const shouldOpenInRightDock = !modifiedClick && (canOpenNativeBrowserPreview || inConversationSurface)
    if (!shouldOpenInRightDock && !canOpenExternalUrl) return
    ev.preventDefault()
    runMainAsync("browser-preview.open-url", async () => {
      try {
        if (shouldOpenInRightDock) {
          openBrowserPreviewFromMessage(href)
          return
        }
        if (!canOpenExternalUrl) return
        await nativeOpen(href)
      } catch (error) {
        console.error("[ui] Failed to open external link", error)
        reportError({
          id: "browser-preview:open-url",
          title: t("browser_preview.title"),
          message: error instanceof Error ? error.message : String(error),
          details: formatErrorDetails(error),
        })
      }
    })
  },
  listenerOpts,
)

// Code-block copy buttons rendered by utils/markdown.ts wrapCodeBlock.
// markdown HTML lives inside innerHTML on streamed text — wiring per-button
// click handlers in Solid would require re-binding on every stream tick,
// so a single document-level listener keeps the renderer pure.
document.addEventListener(
  "click",
  (ev) => {
    const target = ev.target as HTMLElement | null
    if (!target) return
    const btn = target.closest<HTMLButtonElement>("button[data-md-copy]")
    if (!btn) return
    ev.preventDefault()
    ev.stopPropagation()
    const source = btn.getAttribute("data-md-copy") || ""
    if (!source) return
    const flash = (text: string) => {
      btn.dataset.copied = "true"
      const prev = btn.getAttribute("aria-label") || ""
      btn.setAttribute("aria-label", text)
      setTimeout(() => {
        delete btn.dataset.copied
        btn.setAttribute("aria-label", prev || t("markdown.copy_code"))
      }, 1400)
    }
    // The HTML parser has already restored the raw attribute value.
    // Literal entity spellings belong to the authored code.
    runMainAsync("markdown.copy-code", async () => {
      try {
        await copyText(source)
        flash(t("markdown.copied"))
      } catch (err) {
        console.error("[md-copy] clipboard write failed", err)
        flash(t("markdown.copy_failed"))
      }
    })
  },
  listenerOpts,
)

const startup = (window as Window & { __opencorvusStartup?: StartupLifecycle }).__opencorvusStartup
if (!startup) throw new Error("Overlay startup lifecycle contract is missing from index.html")
startup.localize(settingsStore.locale)
await loadSettings()
startup.localize(settingsStore.locale)
// Prepare the saved presentation before constructing any Solid surface.
await loadAllLocales()
await setLocale(settingsStore.locale)
applyTheme(settingsStore.theme)
applyZoom(settingsStore.zoom)

// ── Mount: Conversation ──

// ── Mount: WorkLedger ──

// ── Mount: ChatComposer ──

const [composerStopping, setComposerStopping] = createSignal(false)
const [composerExpertSquadCatalogSnapshot, setComposerExpertSquadCatalogSnapshot] = createSignal(
  emptyComposerExpertSquadCatalog(),
)
let expertSquadLoadSequence = 0
let expertSquadInFlight: { requestKey: string; promise: Promise<void> } | null = null
let expertSquadLoadedRequestKey = ""
let expertSquadSearchSequence = 0
async function refreshExpertSquads(
  scope: ExpertSquadCatalogScope | Extract<ComposerReferenceCatalogScopeState, { kind: "global" }>,
  requestKey: string,
  selectedExpertSquadIDs: readonly string[] = [],
): Promise<void> {
  const authority = captureApiAuthority()
  const owns = () => isApiAuthorityCurrent(authority) &&
    requestKey === composerReferenceCatalogRequestKey(composerIntent().productPillar)
  if (requestKey === expertSquadLoadedRequestKey) return
  if (expertSquadInFlight?.requestKey === requestKey) return await expertSquadInFlight.promise
  const publish = (next: ComposerExpertSquadCatalogSnapshot) =>
    setComposerExpertSquadCatalogSnapshot((current) => ({
      ...next,
      squads: mergeComposerExpertSquadOptions(
        next.squads, current.requestKey === requestKey ? current.squads : [], selectedExpertSquadIDs,
      ),
    }))
  const sequence = ++expertSquadLoadSequence
  const promise = (async () => {
    try {
      if (scope.kind === "global") {
        const catalog = await loadGlobalComposerReferences(authority)
        if (sequence !== expertSquadLoadSequence || !owns()) return
        publish(createGlobalComposerReferenceCatalogSnapshot(requestKey, catalog))
        expertSquadLoadedRequestKey = requestKey
        return
      }
      const catalogPromise = loadExpertSquadCatalog({ ...scope, authority })
      const activeInspectionPromise = catalogPromise.then((catalog) =>
        inspectExpertSquad({ directory: scope.directory, id: catalog.active.effective, authority }),
      )
      const [catalog, squads, missionSkillCatalog, chatCapability, activeInspection] = await Promise.allSettled([
        catalogPromise,
        searchExpertSquads({ directory: scope.directory, productPillar: composerIntent().productPillar, authority }),
        loadMissionSkillCatalog({ ...scope, authority }),
        loadConversationCapability(scope.directory, "chat", authority),
        activeInspectionPromise,
      ])
      if (sequence !== expertSquadLoadSequence || !owns()) return
      publish(
        createComposerReferenceCatalogSnapshotFromSettled(requestKey, composerExpertSquadCatalogSnapshot(), {
          catalog,
          squads,
          missionSkills: missionSkillCatalog,
          chatCapability,
          activeInspection,
        }),
      )
      expertSquadLoadedRequestKey = requestKey
      const snapshot = composerExpertSquadCatalogSnapshot()
      const error = composerReferenceCatalogError(snapshot)
      if (!error) return
      AppLog.warn("composer-reference", "Reference catalog unavailable for composer", {
        error,
        requestKey,
      })
    } catch (error) {
      if (sequence !== expertSquadLoadSequence || !owns()) return
      expertSquadLoadedRequestKey = ""
      setComposerExpertSquadCatalogSnapshot(
        failedComposerReferenceCatalogSnapshot(requestKey, runtimeErrorMessage(error)),
      )
      AppLog.warn("composer-reference", "Reference catalog reconciliation failed", {
        error: runtimeErrorMessage(error),
        requestKey,
      })
    } finally {
      if (expertSquadInFlight?.promise === promise) expertSquadInFlight = null
    }
  })()
  expertSquadInFlight = { requestKey, promise }
  await promise
}

function retryComposerReferenceCatalog(query: string, selectedExpertSquadIDs: readonly string[]): void {
  expertSquadLoadedRequestKey = ""
  void searchComposerExpertSquads(query, selectedExpertSquadIDs)
}

/**
 * The Squad Market, reachable from the box the operator is already typing in.
 *
 * Installing writes into the current Project, which is the only scope this
 * composer can speak for: a global reference catalog has no directory to
 * install into, so the market simply is not offered there rather than
 * installing somewhere the operator did not choose.
 */
async function searchComposerMarketExpertSquads(query: string): Promise<readonly ExpertSquadMarketIndexItem[]> {
  const scope = composerReferenceCatalogScope()
  if (scope.kind !== "project" && scope.kind !== "session") return []
  return searchProjectMarketExpertSquads(scope.directory, query, composerIntent().productPillar)
}

async function installComposerMarketExpertSquad(item: ExpertSquadMarketIndexItem) {
  const scope = composerReferenceCatalogScope()
  if (scope.kind !== "project" && scope.kind !== "session")
    throw new Error(t("chat.references.market_install_scope_unavailable"))
  return installExpertSquadMarketPackage(scope.directory, item, "project")
}

async function searchComposerExpertSquads(
  query: string,
  selectedExpertSquadIDs: readonly string[] = [],
): Promise<void> {
  const sequence = ++expertSquadSearchSequence
  const authority = captureApiAuthority()
  const productPillar = composerIntent().productPillar
  const requestKey = composerReferenceCatalogRequestKey(composerIntent().productPillar)
  const scope = composerReferenceCatalogScope()
  if (scope.kind === "pending" || scope.kind === "unavailable") return
  const owns = () => sequence === expertSquadSearchSequence && isApiAuthorityCurrent(authority) &&
    requestKey === composerReferenceCatalogRequestKey(composerIntent().productPillar)
  try {
    await refreshExpertSquads(scope, requestKey, selectedExpertSquadIDs)
    if (!owns()) return
    setComposerExpertSquadCatalogSnapshot((current) => beginComposerExpertSquadSearch(current, requestKey, query))
    const page =
      scope.kind === "global"
        ? await searchGlobalComposerExpertSquads({
            query,
            productPillar,
            authority,
            limit: 20,
          })
        : await searchExpertSquads({
            directory: scope.directory,
            query,
            productPillar,
            authority,
            limit: 20,
          })
    if (!owns()) return
    setComposerExpertSquadCatalogSnapshot((current) =>
      updateComposerExpertSquadSearch(
        current,
        requestKey,
        query,
        { status: "fulfilled", value: page },
        selectedExpertSquadIDs,
      ),
    )
  } catch (error) {
    if (!owns()) return
    const message = `expert squad search: ${runtimeErrorMessage(error)}`
    setComposerExpertSquadCatalogSnapshot((current) =>
      updateComposerExpertSquadSearch(
        current,
        requestKey,
        query,
        { status: "rejected", reason: error },
        selectedExpertSquadIDs,
      ),
    )
    AppLog.warn("composer-reference", "Expert Squad search failed", { error: message, requestKey })
  }
}

function newRequestComposerDraftKey(): string {
  return workspaceComposerDraftKey("", "", activeDirectory())
}

const panelComposerDraftKey = () => {
  return workspaceComposerDraftKey(activeTaskID(), activeSessionID(), activeDirectory())
}

function missionSubmitActive(): boolean {
  return composerIntent().conversationTarget === "mission" && !activeTaskID() && !activeSessionID()
}

function conversationSubmitActive(): boolean {
  return composerIntent().conversationTarget === "chat" && !boardStore.selectedSource
}

function launcherHomeActive(): boolean {
  const panel = primaryCenterPanel()
  return (
    (panel === "chat" || panel === "mission") &&
    !activeTaskID() &&
    !activeSessionID() &&
    cardTreeStore.order.length === 0
  )
}

// ── Initialise application ──

const [settingsHydrated, setSettingsHydrated] = createSignal(false)

const paneCallbacks = {
  getState: () => ({
    sidebarCollapsed: sidebarCollapsedForLayout(),
    sidebarWidth: settingsStore.sidebarWidth,
  }),
  onWidthsChanged: (sidebarWidth: number | null) => {
    setSettingsStore({
      ...(sidebarWidth != null ? { sidebarWidth } : {}),
    })
    if (sidebarWidth != null) persistMainSettings("settings.persist-pane-width", "sidebarWidth")
  },
}

function OverlayRoot() {
  const [fileTextShortcutsByTabID, setFileTextShortcutsByTabID] = createSignal<Record<string, FileEditorTextShortcuts>>({})
  const activeFileTextShortcuts = () => {
    const active = rightDockActiveTab()
    return active?.panel === "file" ? fileTextShortcutsByTabID()[active.id] : undefined
  }

  let hydratedRightDockKey = ""
  let restoringRightDockKey = ""
  let rightDockRestoreSeq = 0
  let rightDockPersistTimer: ReturnType<typeof setTimeout> | undefined
  const rightDockPersistReadyKeys = new Set<string>()

  function flushRightDockPersistence(serverUrl: string, directory: string): void {
    const key = rightDockPersistenceProjectKey(serverUrl, directory)
    if (!key || !rightDockPersistReadyKeys.has(key) || restoringRightDockKey === key) return
    const snapshot = serializeRightDockSnapshot({
      open: untrack(rightDockOpen),
      expanded: untrack(rightDockExpanded),
      activeTabID: untrack(rightDockActiveTabID),
      splitTabID: untrack(rightDockSplitTabID),
      splitRatio: untrack(rightDockSplitRatio),
      tabs: untrack(rightDockTabs),
      fileTargetForTab,
      browserUrlForTab: (tabID) => untrack(browserPreviewTabUrls)[tabID],
      terminalInfoForTab: (tabID) => terminalTabState(tabID),
    })
    void savePersistedRightDockProjectState(serverUrl, directory, snapshot)
  }

  createEffect(() => {
    const connected = appStore.connected
    const dir = activeDirectory().trim()
    const serverUrl = settingsStore.serverUrl
    if (!connected || !dir) return
    const projectKey = rightDockPersistenceProjectKey(serverUrl, dir)
    if (!projectKey || projectKey === hydratedRightDockKey) return
    hydratedRightDockKey = projectKey
    const seq = ++rightDockRestoreSeq
    void (async () => {
      try {
        const saved = await loadPersistedRightDockProjectState(serverUrl, dir)
        if (seq !== rightDockRestoreSeq || activeDirectory().trim() !== dir) return
        if (saved && untrack(rightDockTabs).length === 0 && !untrack(rightDockOpen) && (saved.tabs.length > 0 || saved.open)) {
          restoringRightDockKey = projectKey
          const restoredIDs: string[] = []
          for (const item of saved.tabs) {
            if (seq !== rightDockRestoreSeq || activeDirectory().trim() !== dir) return
            if (item.kind === "panel") {
              openRightDockTab(
                { id: item.panel, panel: item.panel, ...(item.pinned ? { pinned: true } : {}) },
                { reveal: false },
              )
              restoredIDs.push(item.panel)
            } else if (item.kind === "browser") {
              const id = item.taskPreview ? "browser" : `browser:${randomUUID()}`
              if (item.url && !item.taskPreview) {
                setBrowserPreviewTabUrls((current) => ({ ...current, [id]: item.url! }))
              }
              openRightDockTab(
                {
                  id,
                  panel: "browser",
                  ...(item.url ? { initialUrl: item.url } : {}),
                  ...(item.taskPreview ? { taskPreview: true as const } : {}),
                  ...(item.pinned ? { pinned: true } : {}),
                },
                { reveal: false },
              )
              restoredIDs.push(id)
            } else if (item.kind === "terminal") {
              const id = `terminal:${randomUUID()}`
              openNewTerminalTab(id, item.profileID, {
                ptyID: item.ptyID,
                title: item.title,
                pinned: item.pinned,
                reveal: false,
              })
              restoredIDs.push(id)
            } else if (item.kind === "file") {
              try {
                if (item.sourceAbsolutePath) {
                  await openSourceFileEditor(item.sourceAbsolutePath, { directory: dir })
                } else {
                  await openFileEditor(item.path, { directory: dir })
                }
                const openedID = untrack(activeFileTabID)
                if (openedID) {
                  openRightDockTab(
                    { id: openedID, panel: "file", ...(item.pinned ? { pinned: true } : {}) },
                    { reveal: false },
                  )
                  if (item.pinned) updateRightDockTab(openedID, { pinned: true })
                  restoredIDs.push(openedID)
                }
              } catch {
                // Skip deleted or unreadable persisted files gracefully.
              }
            }
          }
          if (seq !== rightDockRestoreSeq || activeDirectory().trim() !== dir) return
          const targetActiveID = restoredIDs[saved.activeTabIndex] ?? restoredIDs[0] ?? null
          if (targetActiveID) {
            selectRightDockTab(targetActiveID)
            if (targetActiveID.startsWith("file:")) selectFileTab(targetActiveID)
          }
          if (saved.splitTabIndex !== undefined) {
            const targetSplitID = restoredIDs[saved.splitTabIndex]
            if (targetSplitID && targetSplitID !== targetActiveID) {
              if (saved.splitRatio !== undefined) setRightDockSplitRatio(saved.splitRatio)
              openRightDockSplitTab(targetSplitID)
            }
          }
          setRightDockVisible(saved.open)
          if (saved.open && saved.expanded) setRightDockExpanded(true)
        }
      } finally {
        if (restoringRightDockKey === projectKey) restoringRightDockKey = ""
        if (seq === rightDockRestoreSeq && activeDirectory().trim() === dir) {
          rightDockPersistReadyKeys.add(projectKey)
        }
      }
    })()
  })

  createEffect(() => {
    const dir = activeDirectory().trim()
    const serverUrl = settingsStore.serverUrl
    rightDockOpen()
    rightDockExpanded()
    rightDockActiveTabID()
    rightDockSplitTabID()
    rightDockSplitRatio()
    rightDockTabs()
    openFileTabs()
    browserPreviewTabUrls()
    terminalTabStates()
    const key = rightDockPersistenceProjectKey(serverUrl, dir)
    if (!key || !rightDockPersistReadyKeys.has(key) || restoringRightDockKey === key) return
    if (rightDockPersistTimer) clearTimeout(rightDockPersistTimer)
    rightDockPersistTimer = setTimeout(() => {
      rightDockPersistTimer = undefined
      flushRightDockPersistence(serverUrl, dir)
    }, 250)
  })

  onCleanup(() => {
    if (rightDockPersistTimer) {
      clearTimeout(rightDockPersistTimer)
      rightDockPersistTimer = undefined
    }
  })
  const taskBrowserPreview = createTaskBrowserPreviewRead(() => {
    const taskID = activeBrowserPreviewTaskID()
    const directory = activeDirectory().trim()
    if (!taskID || !directory || !appStore.connected || boardStore.taskSwitching) return undefined
    return { taskID, directory, authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch }
  })
  let previewPresentationScope: ReturnType<typeof taskBrowserPreview.scope>
  let previewBaselineAccepted = false
  const seenReadyTargets = new Set<string>()
  createEffect(() => {
    const scope = taskBrowserPreview.scope()
    if (scope !== previewPresentationScope) {
      previewPresentationScope = scope
      previewBaselineAccepted = false
      seenReadyTargets.clear()
    }
    const target = taskBrowserPreview.target()
    if (!target) return
    const key = target.status === "ready" && target.url ? target.id ?? target.url : undefined
    if (!previewBaselineAccepted) {
      previewBaselineAccepted = true
      if (key) seenReadyTargets.add(key)
    } else if (key && !seenReadyTargets.has(key)) {
      seenReadyTargets.add(key)
      presentRightDockPanel("browser")
    }
  })

  const selectionRequest = createMemo(() => {
    const source = boardStore.selectedSource
    const authority = captureApiAuthority()
    if (!source || boardStore.taskSwitching || !appStore.connected || !source.directory) return undefined
    return {
      kind: source.kind, id: source.id, directory: source.directory, authority,
      // A surface change can supersede navigation while this record stays selected.
      key: JSON.stringify([authority.revision, source.kind, source.id, source.directory]),
    }
  }, undefined, { equals: (a, b) => a?.key === b?.key })
  let selectionController: AbortController | undefined
  const [selection, { refetch: refetchSelection }] = createResource<
    WorkLedgerSelectionRead,
    NonNullable<ReturnType<typeof selectionRequest>>
  >(selectionRequest, (request, { value }) => {
    selectionController?.abort()
    selectionController = new AbortController()
    return readWorkLedgerSelection({ ...request, signal: selectionController.signal }, value)
  })
  const selectionRead = createMemo(() => {
    const current = selection()
    return current && current.key === selectionRequest()?.key ? current : undefined
  })
  const readableSelectedItem = () => selectionRead()?.row ?? null
  const activeComposerContext = (): ChatComposerProps["activeComposerContext"] => {
    const item = readableSelectedItem()
    if (item) {
      return item.kind === "chat"
        ? { kind: item.kind, productPillar: productPillarFromConversationExperience(item.experience) }
        : { kind: item.kind, productPillar: item.productPillar }
    }
    const source = boardStore.selectedSource
    if (!source) return undefined
    if (source.kind === "task") return { kind: "task" }
    if (source.sessionKind !== "conversation") return { kind: "mission" }
    const experience = conversationSourceExperience(source)
    return {
      kind: "chat",
      productPillar: experience ? productPillarFromConversationExperience(experience) : undefined,
    }
  }
  const selectedItem = () => {
    const read = selectionRead()
    return read?.kind === "current" ? read.row : null
  }
  createEffect(on(() => {
    const request = selectionRequest()
    const item = selectedItem()
    return request && item ? {
      key: request.key,
      epoch: boardStore.selectEpoch,
      authority: request.authority,
      directory: item.directory,
      active: workLedgerPresentationStatus(item) === "active",
    } : undefined
  }, (current, previous) => {
    if (
      !current || !previous || current.key !== previous.key || current.epoch !== previous.epoch ||
      !previous.active || current.active || !isApiAuthorityCurrent(current.authority)
    ) return
    const file = selectedFileTarget()
    if (file && !file.sourceAbsolutePath &&
      projectDirectoryKey(file.directory) === projectDirectoryKey(current.directory)) requestOpenFileDiskCheck()
  }, { defer: true }))
  const selectionReadError = () => {
    const read = selectionRead()
    return read?.kind === "unavailable" ? read.cause : undefined
  }
  createEffect(() => {
    const item = readableSelectedItem()
    setTurnForkEnabled(Boolean(item && item.kind === "chat" && item.archived === undefined && !selectionReadError()))
  })
  onCleanup(() => setTurnForkEnabled(false))
  type ArchiveFocusIntent = {
    key: string
    selectionID: string
    directory: string
    epoch: number
    authority: ApiAuthority
    owner: Element
  }
  const [archiveFocus, setArchiveFocus] = createSignal<ArchiveFocusIntent>()
  const ownsArchiveFocus = (intent: ArchiveFocusIntent) =>
    ownsWorkspaceSelection(intent.epoch) && isApiAuthorityCurrent(intent.authority) &&
    appStore.connected && !dialogStore.config.open && document.activeElement === intent.owner

  createEffect(() => {
    const intent = archiveFocus()
    if (!intent) return
    const clear = () => {
      if (archiveFocus() === intent) setArchiveFocus(undefined)
    }
    const request = selectionRequest()
    if (!ownsArchiveFocus(intent) || (selectionReadError() && request?.id === intent.selectionID &&
      projectDirectoryKey(request.directory) === intent.directory)) {
      clear()
      return
    }
    const current = selectedItem()
    if (current && archiveRowKey(current) === intent.key && primaryWorkspaceSurface() === "conversation") {
      queueMicrotask(() => {
        if (archiveFocus() !== intent) return
        clear()
        if (!ownsArchiveFocus(intent) || current.archived === undefined || selectedItem() !== current) return
        const notice = document.getElementById("archivedWorkNotice")
        if (notice?.getClientRects().length && !notice.closest('[inert], [hidden], [aria-hidden="true"]')) {
          notice.focus({ preventScroll: true })
        }
      })
      return
    }
    const onFocus = (event: FocusEvent) => {
      if (event.target !== intent.owner) clear()
    }
    document.addEventListener("focusin", onFocus, true)
    onCleanup(() => document.removeEventListener("focusin", onFocus, true))
  })

  const openArchivedItem = (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => {
    setArchiveFocus(undefined)
    let intent: ArchiveFocusIntent | undefined
    const dismissSettings: WorkspaceSettingsDismissal = (epoch) => {
      const handoff = dialogStore.config.open && document.activeElement === trigger
      const authority = captureApiAuthority()
      const closing = closeConfigDialog()
      if (handoff) {
        queueMicrotask(() => {
          const owner = document.activeElement
          if (!owner || !ownsWorkspaceSelection(epoch) || !isApiAuthorityCurrent(authority) || dialogStore.config.open) return
          intent = {
            key: archiveRowKey(row),
            selectionID: row.kind === "task" ? row.id : row.sessionID,
            directory: projectDirectoryKey(row.directory),
            epoch,
            authority,
            owner,
          }
          setArchiveFocus(intent)
        })
      }
      return closing
    }
    return runUserNavigation("archive.open", async () => {
      try {
        if (row.kind === "task") await selectWorkLedgerTask(row, dismissSettings)
        else if (row.kind === "mission") await openWorkLedgerMission(row, dismissSettings)
        else await openWorkLedgerChat(row, dismissSettings)
      } catch (error) {
        if (intent && archiveFocus() === intent) setArchiveFocus(undefined)
        throw error
      }
    })
  }
  function composerStop(scope: ComposerStopAction["scope"], stop: () => Promise<void | boolean>): ComposerStopAction {
    return {
      scope,
      run: () => {
        void runMainAsync("chat.stop", async () => {
          if (composerStopping()) return
          const authority = captureApiAuthority()
          const epoch = boardStore.selectEpoch
          const viewport = document.getElementById("chatScroll")
          const follow = viewport?.getClientRects().length && primaryWorkspaceSurface() === "conversation"
            ? captureTranscriptActionFollow(viewport)
            : undefined
          setComposerStopping(true)
          try {
            const accepted = await stop()
            if (accepted !== false && epoch === boardStore.selectEpoch && isApiAuthorityCurrent(authority) &&
              primaryWorkspaceSurface() === "conversation") follow?.()
          } finally {
            setComposerStopping(false)
          }
        })
      },
    }
  }
  const composerStopAction = createMemo((): ComposerStopAction | undefined => {
    const request = messageStore.chatRequest
    if (request) {
      return composerStop(request.target.kind === "session" ? "conversation" : request.target.kind, stopChatRequest)
    }
    const taskID = activeTaskID()
    if (taskID && isTaskInterruptable()) {
      return composerStop("task", () => cancelTask({ taskID, directory: taskOwningDirectory(taskID) }, {
        surface: "overlay.composer_stop",
        reason: "Operator stopped the active task from the composer",
      }))
    }
    const sessionID = activeSessionID()
    const currentItem = selectedItem()
    const execution =
      currentItem && currentItem.kind !== "task" && currentItem.sessionID === sessionID
        ? currentItem
        : workLedgerSessionExecution(sessionID)
    const interruptible =
      execution?.kind === "mission" ? execution.interruptible : execution?.status === "active"
    if (!interruptible || !execution) return undefined
    if (execution.kind === "mission") {
      return composerStop("mission", async () => {
        const ok = await abortMission(
          { missionID: execution.missionID, directory: execution.directory },
          {
            surface: "overlay.composer_stop",
            reason: "Operator stopped the active Mission from the composer",
          },
        )
        if (!ok) throw new Error(t("mission.error.action.abort"))
        refreshWorkLedgerViews()
      })
    }
    if (execution.kind === "chat") {
      return composerStop("conversation", async () => {
        await stopConversationSession({
          sessionID: execution.sessionID,
          directory: execution.directory,
          experience: execution.experience,
        })
        refreshWorkLedgerViews({ sessionID: execution.sessionID })
      })
    }
  })
  const selectionUnavailable = () => !!boardStore.selectedSource && !selectedItem()
  const selectedArchived = () => selectedItem()?.archived !== undefined
  const chatTarget = () => JSON.stringify([
    panelComposerDraftKey(), boardStore.selectEpoch, activeDirectory(), captureApiAuthority().revision,
  ])
  const writableComposer = () => {
    if (!canComposeChat() || selectionUnavailable() || selectedArchived() || selectionReadError()) return
    const input = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    return input?.isConnected && !input.disabled && !input.readOnly ? input : undefined
  }
  onCleanup(registerRightDockChatComposerBridge((formatted) => {
    const target = chatTarget()
    if (!writableComposer()) return false
    const key = panelComposerDraftKey()
    setComposerDraft(key, appendToDraftText(composerDraftText(key), formatted))
    if (rightDockExpanded()) setRightDockExpanded(false)
    queueMicrotask(() => {
      if (chatTarget() !== target) return
      const textarea = writableComposer()
      if (textarea) {
        textarea.focus()
        textarea.selectionStart = textarea.value.length
        textarea.selectionEnd = textarea.value.length
      }
    })
    return true
  }, chatTarget))
  const archivedComposerReason = () => {
    const item = selectedItem()
    if (item?.archived === undefined) return undefined
    return t(item.kind === "mission" ? "work_ledger.archived_mission_composer" : "work_ledger.archived_readonly")
  }
  const composerUnavailableReason = () => {
    if (selectionReadError()) return t("work_ledger.selection_error_composer")
    const archivedReason = archivedComposerReason()
    if (archivedReason) return archivedReason
    if (appStore.connected && selectionUnavailable() && (boardStore.taskSwitching || selection.loading)) {
      return t("workspace.loading_conversation")
    }
  }
  let refreshPending: Promise<void> | undefined
  let refreshQueued = false
  const refreshSelection = (): Promise<void> => {
    if (!selectionRequest()) return Promise.resolve()
    if (refreshPending) { refreshQueued = true; return refreshPending }
    refreshPending = (async () => {
      do { refreshQueued = false; await refetchSelection() } while (refreshQueued && selectionRequest())
    })().finally(() => { refreshPending = undefined })
    return refreshPending
  }
  const retrySelectionRead = (): Promise<void> => {
    if (!selectionReadError()) return Promise.resolve()
    return refreshPending ?? refreshSelection()
  }
  createEffect(on(workLedgerSelectionRefreshToken, () => {
    void refreshSelection().catch(() => { /* The resource presents the read error with Retry. */ })
  }, { defer: true }))
  createEffect(() => { if (!selectionRequest()) selectionController?.abort() })
  onCleanup(() => selectionController?.abort())
  const [restoringSelection, setRestoringSelection] = createSignal(false)
  const [restoreFailure, setRestoreFailure] = createSignal<unknown>()
  createEffect(on([() => selectionRequest()?.key, () => boardStore.selectEpoch], () => {
    setRestoringSelection(false)
    setRestoreFailure(undefined)
  }))
  createEffect(() => {
    if (!restoreFailure()) return
    const current = selectedItem()
    if (current && current.archived === undefined) setRestoreFailure(undefined)
  })
  async function restoreSelection(): Promise<void> {
    const item = selectedItem(), request = selectionRequest()
    if (!item || item.archived === undefined || !request || restoringSelection()) return
    const epoch = boardStore.selectEpoch
    const owns = () => ownsWorkspaceSelection(epoch) && selectionRequest()?.key === request.key &&
      isApiAuthorityCurrent(request.authority)
    const trigger = document.activeElement
    setRestoringSelection(true)
    setRestoreFailure(undefined)
    let restored = false
    try {
      await restoreArchivedWork(item, request.authority)
      restored = true
      if (!owns()) return
      await refreshSelection()
      if (owns()) {
        setWorkLedgerListRefreshToken((value) => value + 1)
        const current = selectedItem()
        if (current && current.archived === undefined &&
          (document.activeElement === trigger || document.activeElement === document.body)) focusComposerInput(trigger)
      }
    } catch (error) { if (owns() && !restored) setRestoreFailure(error) }
    finally { if (owns()) setRestoringSelection(false) }
  }
  const homeActive = createMemo(launcherHomeActive)
  const composerExpertSquadCatalog = createMemo(() => {
    const catalog = composerExpertSquadCatalogForRequest(
      composerExpertSquadCatalogSnapshot(),
      composerReferenceCatalogRequestKey(composerIntent().productPillar),
    )
    return {
      ...catalog,
      squads: catalog.squads.filter((squad) => squad.product_pillars.includes(composerIntent().productPillar)),
    }
  })
  const composerLaunchContext = createMemo<ChatComposerProps["launchContext"]>(() => {
    const item = readableSelectedItem()
    if (item?.kind === "mission" && item.pendingPromptText) {
      return { origin: "saved-mission-request", references: visibleComposerReferences(item.pendingPromptText) }
    }
    const source = boardStore.selectedSource
    const board = boardStore.board
    const origin = selectedItem()?.kind === "task" ? "task-request" : "first-message"
    if (source?.kind === "task" && board?.task?.id === source.id) {
      return { origin, references: visibleComposerReferences(typeof board.task.request === "string" ? board.task.request : "") }
    }
    if (source?.kind === "session" && board?.kind === "session" && board.sessionID === source.id) {
      return { origin, references: VisibleComposerReferencesSchema.parse(board.composerReferences) }
    }
    return { origin, references: visibleComposerReferences("") }
  })

  onMount(() => {
    measurePanelInlineSize()
    const disposePaneResizers = initPaneResizers(paneCallbacks, workspacePaneConfig)
    onCleanup(disposePaneResizers)
    onCleanup(observeTooltipPointer(document))
    onCleanup(
      listenTurnFork(async (request) => {
        const item = readableSelectedItem()
        if (!item || item.kind !== "chat" || item.sessionID !== request.sessionID || item.archived !== undefined) {
          throw new Error(t("fork.error.chat_required"))
        }
        await forkWorkLedgerChat(item, {
          messageID: request.messageID,
          throughMessageID: request.throughMessageID,
          initialDraft: request.initialDraft,
        })
      }),
    )
  })

  createEffect<string>((previousKey) => {
    const requestKey = composerReferenceCatalogRequestKey(composerIntent().productPillar)
    if (requestKey === previousKey) return previousKey
    const scope = composerReferenceCatalogScope()
    if (scope.kind === "pending" || scope.kind === "unavailable") {
      expertSquadLoadSequence++
      expertSquadInFlight = null
      expertSquadLoadedRequestKey = ""
      setComposerExpertSquadCatalogSnapshot(emptyComposerExpertSquadCatalog())
      return requestKey
    }
    void refreshExpertSquads(scope, requestKey)
    return requestKey
  }, "")

  createEffect(() => {
    const open = rightDockOpen()
    if (!open && rightDockAddMenuOpen()) setRightDockAddMenuOpen(false)
    if (!open && rightDockOverflowMenuOpen()) setRightDockOverflowMenuOpen(false)
    const dock = document.getElementById("rightDock")
    const resizer = document.getElementById("rightDockResizer")
    const focused = document.activeElement
    if (
      !open &&
      (dock?.contains(focused) || focused === resizer) &&
      untrack(primaryWorkspaceSurface) === "conversation" &&
      !untrack(() => dialogStore.config.open)
    ) {
      const toggle = document.querySelector<HTMLButtonElement>('[data-ui="chat-header-right-dock-toggle"]')
      if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
        toggle.focus({ preventScroll: true })
      }
    }
    if (dock) {
      dock.dataset.open = open ? "true" : "false"
      dock.inert = !open
      dock.setAttribute("aria-hidden", String(!open))
    }
    if (resizer) {
      resizer.dataset.open = open ? "true" : "false"
      resizer.setAttribute("aria-hidden", String(!open))
      resizer.tabIndex = open ? 0 : -1
    }
    renderRightDockWidth()
  })

  createEffect(() => {
    const open = rsiDockOpen()
    rsiDockExpanded()
    rsiDockWidth()
    const dock = document.getElementById("rsiDock")
    const resizer = document.getElementById("rsiDockResizer")
    const focused = document.activeElement
    if (
      !open &&
      (dock?.contains(focused) || focused === resizer) &&
      !untrack(() => dialogStore.config.open)
    ) {
      const toggle =
        document.querySelector<HTMLButtonElement>('[data-ui="chat-header-rsi-dock-toggle"]') ??
        document.querySelector<HTMLButtonElement>('[data-ui="work-ledger-rsi"]')
      if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
        toggle.focus({ preventScroll: true })
      }
    }
    if (dock) {
      dock.dataset.open = open ? "true" : "false"
      dock.inert = !open
      dock.setAttribute("aria-hidden", String(!open))
    }
    if (resizer) {
      resizer.dataset.open = open ? "true" : "false"
      resizer.setAttribute("aria-hidden", String(!open))
      resizer.tabIndex = open ? 0 : -1
    }
    renderRsiDockWidth()
  })

  createEffect(() => {
    if (primaryWorkspaceSurface() === "mission-board" && rightDockOpen()) setRightDockVisible(false)
  })

  // body.dataset.workspace / .connection writes were dead — no CSS or JS in
  // the codebase reads either attribute. Removed (rule 10). The static
  // initial `data-workspace="offline"` in index.html is also stripped.

  createEffect(() => {
    if (!settingsHydrated()) return
    applyTheme(settingsStore.theme)
    applyZoom(settingsStore.zoom)
    measurePanelInlineSize()
  })

  createEffect(() => {
    if (!settingsHydrated()) return
    configureApi({
      directory: activeDirectory(),
    })
  })

  createEffect(
    on(
      () => captureApiAuthority().revision,
      () => {
        setSideChatRequest(undefined)
        setMissionLauncherSubmitting(false)
        setExpertSquadLauncherSubmitting(false)
        setComposerStopping(false)
      },
    ),
  )

  // Request invalidation also advances during same-source recovery. Retire the
  // reader only when its actual connection, conversation or directory changes.
  const subagentSelectionScope = createMemo(() => {
    const source = boardStore.selectedSource
    return JSON.stringify([captureApiAuthority().revision, source?.kind, source?.id, activeDirectory()])
  })
  createEffect(on(subagentSelectionScope, () => setSelectedSubagentSessionID("")))

  createEffect(
    on(
      () => settingsStore.workspaceEpoch,
      () => {
        pendingPrimaryBrowserPreviewNavigation = undefined
      },
    ),
  )

  createEffect(() => {
    runMainAsync("locale.apply-settings", () => setLocale(settingsStore.locale))
  })

  onMount(() => syncScrollbarGuttersOnFrame.schedule())

  createEffect(() => {
    const primarySurface = primaryWorkspaceSurface()
    const workbench = document.getElementById("centerWorkbench")
    const conversation = document.getElementById("centerWorkbenchConversation")
    if (conversation) {
      conversation.dataset.workbenchView = primaryCenterPanel()
      conversation.dataset.open = String(primarySurface === "conversation")
      conversation.dataset.active = String(primarySurface === "conversation")
    }
    const missionBoard = document.getElementById("centerWorkbenchMissionBoard")
    if (missionBoard) {
      missionBoard.dataset.open = String(primarySurface === "mission-board")
      missionBoard.dataset.active = String(primarySurface === "mission-board")
    }
    if (workbench) {
      workbench.dataset.open = "true"
      workbench.hidden = false
    }
  })

  createEffect(() => {
    const fileTabs = openFileTabs()
    const fileTabIDs = new Set(fileTabs.map((tab) => tab.id))
    removeRightDockTabs((tab) => tab.panel === "file" && !fileTabIDs.has(tab.id))
    const existingIDs = new Set(untrack(rightDockTabs).map((tab) => tab.id))
    const activeID = activeFileTabID()
    const splitReq = untrack(fileEditorSplitOpenRequest)
    for (const fileTab of fileTabs) {
      if (!existingIDs.has(fileTab.id)) {
        const silentRestore = Boolean(restoringRightDockKey)
        const isSplitOpen = !silentRestore && splitReq?.tabID === fileTab.id
        if (!silentRestore) showRightDockForExplicitAction()
        if (isSplitOpen) {
          const prevPrimary = untrack(rightDockActiveTabID)
          openRightDockTab({ id: fileTab.id, panel: "file" }, { reveal: false })
          if (prevPrimary && prevPrimary !== fileTab.id) {
            selectRightDockTab(prevPrimary)
            openRightDockSplitTab(fileTab.id)
          }
        } else {
          openRightDockTab({ id: fileTab.id, panel: "file" }, { reveal: !silentRestore })
          if (!silentRestore && fileTab.id === activeID) scheduleRightDockReveal(fileTab.id)
        }
      }
    }
  })

  createEffect(
    on(
      fileEditorSplitOpenRequest,
      (req) => {
        if (!req) return
        showRightDockForExplicitAction()
        const tabs = untrack(rightDockTabs)
        if (!tabs.some((tab) => tab.id === req.tabID)) return
        const primaryID = untrack(rightDockActiveTabID)
        if (primaryID && primaryID !== req.tabID) {
          openRightDockSplitTab(req.tabID)
        } else {
          selectRightDockTab(req.tabID)
        }
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      fileEditorRevealRevision,
      () => {
        const activeID = activeFileTabID()
        if (!activeID) return
        showRightDockForExplicitAction()
        openRightDockTab({ id: activeID, panel: "file" })
        scheduleRightDockReveal(activeID)
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const active = rightDockActiveTab()
    if (active?.panel === "file" && activeFileTabID() !== active.id) {
      selectFileTab(active.id)
    }
  })

  createEffect(on(fileEditorNavigationBlockedTabID, (blockedID) => {
    if (!blockedID) return
    showRightDockForExplicitAction()
    openRightDockTab({ id: blockedID, panel: "file" })
    scheduleRightDockReveal(blockedID)
  }))

  createEffect(on(fileExplorerFolderRequest, (request) => {
    if (!request) return
    if (request.selectionEpoch !== boardStore.selectEpoch || !isApiAuthorityCurrent(request.authority) ||
      request.directory !== activeDirectory().trim()) {
      completeFileExplorerFolderRequest(request)
      return
    }
    openRightDockPanel("explorer")
  }))

  createEffect(() => {
    if (!settingsHydrated()) return
    // Read layout only after the theme owner has applied the current scale.
    // The measurement also invalidates token geometry when only scale changes.
    void panelInlineSize()
    const sidebarCollapsed = sidebarCollapsedForLayout()

    const sidebar = document.getElementById("sidebar")
    const leftActivityShell = document.getElementById("leftActivityShell")

    if (sidebar) {
      sidebar.dataset.collapsed = String(sidebarCollapsed)
      sidebar.hidden = false
    }
    if (leftActivityShell) {
      if (sidebarCollapsed && leftActivityShell.contains(document.activeElement)) {
        document.querySelector<HTMLButtonElement>('[data-ui="titlebar-sidebar-toggle"]')?.focus({ preventScroll: true })
      }
      leftActivityShell.dataset.collapsed = String(sidebarCollapsed)
      leftActivityShell.inert = sidebarCollapsed
      leftActivityShell.setAttribute("aria-hidden", String(sidebarCollapsed))
    }

    schedulePaneLayout({
      sidebarCollapsed,
      sidebarWidth: settingsStore.sidebarWidth,
    })
    renderRightDockWidth()
  })

  createEffect(() => {
    const open = rsiDockOpen()
    rsiDockExpanded()
    rsiDockWidth()
    const dock = document.getElementById("rsiDock")
    const resizer = document.getElementById("rsiDockResizer")
    const focused = document.activeElement
    if (
      !open &&
      (dock?.contains(focused) || focused === resizer) &&
      !untrack(() => dialogStore.config.open)
    ) {
      const toggle =
        document.querySelector<HTMLButtonElement>('[data-ui="chat-header-rsi-dock-toggle"]') ??
        document.querySelector<HTMLButtonElement>('[data-ui="work-ledger-rsi"]')
      if (toggle?.isConnected && !toggle.disabled && !toggle.closest("[inert]") && toggle.getClientRects().length) {
        toggle.focus({ preventScroll: true })
      }
    }
    if (dock) {
      dock.dataset.open = open ? "true" : "false"
      dock.inert = !open
      dock.setAttribute("aria-hidden", String(!open))
    }
    if (resizer) {
      resizer.dataset.open = open ? "true" : "false"
      resizer.setAttribute("aria-hidden", String(!open))
      resizer.tabIndex = open ? 0 : -1
    }
    renderRsiDockWidth()
  })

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
                !boardHadFocus || (focused !== opener && focused !== document.body) ||
                !isApiAuthorityCurrent(authority) || primaryWorkspaceSurface() !== "conversation"
              ) return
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
          onDeleteMission={deleteMissionBoardMission}
        />
      }
      composerDraftKey={panelComposerDraftKey()}
      hasStagedAttachments={messageStore.chatAttachments.length > 0}
      onNewChat={() => openGlobalComposer(projectComposerIntent(settingsStore.serverUrl, activeDirectory()))}
      onStartGoal={async (input, context) => {
        const authority = context.authority
        assertApiAuthorityCurrent(authority)
        assertUserNavigationCurrent(context.selectionEpoch)
        if (context.composerDraftKey !== panelComposerDraftKey()) {
          throw new DOMException("Home Goal draft superseded", "AbortError")
        }
        let request:
          | { sessionID: string; authority: typeof authority; selectionEpoch: number; input: typeof input }
          | undefined
        await runUserNavigation("goal.start-chat", async () => {
          const directory = activeDirectory().trim()
          const model = appStore.composerModel || undefined
          const experience = conversationExperienceFromProductPillar(composerIntent().productPillar)
          const composerDraftKey = panelComposerDraftKey()
          const admission = await requestWorkspaceSelection("project-launch")
          if (admission.kind === "unchanged") return
          await closeConfigDialog()
          assertApiAuthorityCurrent(authority)
          assertUserNavigationCurrent(admission.epoch)
          resetCenterWorkbenchToPrimaryPanel("chat", admission.retainedProjectFiles)
          const options = { authority, selectionEpoch: admission.epoch, experience, model, composerDraftKey }
          const created = directory
            ? await createConversationSession({ ...options, directory })
            : await createGlobalConversationSession(options)
          assertApiAuthorityCurrent(authority)
          assertUserNavigationCurrent(admission.epoch)
          request = { sessionID: created, authority, selectionEpoch: admission.epoch, input }
        })
        return request
      }}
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
            : activeItem?.title ||
              (primaryCenterPanel() === "mission"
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
      onConversationPinnedChange={(row, pinned) =>
        setActiveWorkLedgerItemPinned(row, pinned)
      }
      onRenameConversationItem={(row) =>
        renameActiveWorkLedgerItem(row)
      }
      onArchiveConversationItem={(row) =>
        archiveActiveWorkLedgerItem(row)
      }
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
            batch(() => {
              if (show && sidebarNeedsReadingSpace()) setRightDockVisible(false)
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
          onCreateGlobalChat={() => openGlobalComposer(projectComposerIntent(settingsStore.serverUrl, activeDirectory()))}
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
      conversation={(container, onFiles, filesAvailable) => (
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
            onFiles={onFiles}
            filesAvailable={filesAvailable}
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
          onGoal={onGoal}
          goalHud={goalHud}
          onAcceptedSubmit={() => setAcceptedComposerSubmissionRevision((revision) => revision + 1)}
          onSideChat={async (prompt, sourceDraft) => requestSideChat(undefined, prompt, sourceDraft)}
          onForkConversation={
            readableSelectedItem()?.kind === "chat" && !selectedArchived() && !selectionReadError()
              ? async (prompt, sourceDraft) => {
                  const item = readableSelectedItem()
                  if (!item || item.kind !== "chat" || item.archived !== undefined) {
                    throw new Error(t("fork.error.chat_required"))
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
          availability={
            !canComposeChat() || selectionUnavailable() || selectedArchived()
              ? "unavailable"
              : missionLauncherSubmitting() || expertSquadLauncherSubmitting()
                ? "submitting"
                : "ready"
          }
          unavailableReason={composerUnavailableReason()}
          stopAction={composerStopAction()}
          stopping={composerStopping()}
          draftKey={panelComposerDraftKey()}
          placeholder={
            archivedComposerReason() ?? (missionSubmitActive()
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
          onExpertSquadQuery={(query, selectedIDs) => void searchComposerExpertSquads(query, selectedIDs)}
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
            if (!sessionID || source?.kind !== "session" || source.id !== sessionID || selectedArchived() || selectionReadError()) {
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
            if (intentRoute.kind === "mission" && (submitRoute.kind === "mission" || missionSubmitActive())) {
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
                const { directory, model } = context
                if (!ownsWorkspaceSelection(selectionEpoch))
                  throw new DOMException("Mission submission superseded", "AbortError")
                resetCenterWorkbenchToPrimaryPanel("mission", admission.retainedProjectFiles)
                const result = await wakeMission({
                  authority,
                  directory,
                  text,
                  attachments,
                  model,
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
              const admission = await requestWorkspaceSelection("project-launch")
              assertApiAuthorityCurrent(authority)
              if (admission.kind === "unchanged") throw new DOMException("Conversation submission cancelled", "AbortError")
              const selectionEpoch = admission.epoch
              submission.onScope(sourceDraftKey, selectionEpoch)
              resetCenterWorkbenchToPrimaryPanel("chat", admission.retainedProjectFiles)
              const directory = activeDirectory().trim()
              const experience = intentRoute.kind === "conversation" ? intentRoute.experience : undefined
              if (!experience) throw new Error("Conversation submit resolved without a conversation experience")
              if (directory) {
                await createConversationSession({
                  authority,
                  selectionEpoch,
                  directory,
                  experience,
                  model: appStore.composerModel || undefined,
                  composerDraftKey: sourceDraftKey,
                  onSessionCreated: (id) => submission.onScope(workspaceComposerDraftKey("", id, ""), selectionEpoch),
                })
              } else
                await createGlobalConversationSession({
                  authority,
                  selectionEpoch,
                  experience,
                  model: appStore.composerModel || undefined,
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
              const result = await panelMessage(text, attachments, metadata, submission.onDispatch, {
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
            const result = await panelMessage(text, attachments, metadata, submission.onDispatch, {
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
      rightDock={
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
          onSaveAllDirty={() => void saveAllDirtyFileTabs()}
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
              const url = browserPreviewTabUrls()[tab.id] || tab.initialUrl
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
              if (totalErrors || totalWarnings) return {
                dot: totalErrors ? "bad" : "warn", title: problemCountLabel(totalErrors, totalWarnings),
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
              if (state.status === "error") return { dot: "bad", title: t("terminal.status.error") }
              return { dot: "muted", title: t("terminal.status.exited") }
            }
            if (tab.panel === "diff") {
              const source = currentConversationFileChangeSource()
              const agentChanges = source ? reduceToolFileChangeGroups(source.inputs, source.facts, source.directory) : []
              const files = new Set(
                [...agentChanges, ...currentChangeGroups()].flatMap((group) => group.changes.map((c) => c.file)),
              )
              if (files.size > 0) return { text: String(files.size) }
              const dir = activeDirectory().trim()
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
              const goals = (boardStore.board as any)?.goals
              if (!Array.isArray(goals) || goals.length === 0) return undefined
              const passed = goals.filter((item: any) => item?.acceptance?.accepted === true).length
              return { text: `${passed}/${goals.length}` }
            }
            if (tab.panel === "requirements") {
              const reqs = (boardStore.board as any)?.requirements
              if (!Array.isArray(reqs) || reqs.length === 0) return undefined
              const passed = reqs.filter((item: any) => item?.acceptance?.accepted === true).length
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
            void copyText(nativePath).catch(() => undefined)
          }}
          canCopyRelativeTabPath={(tab) => {
            if (tab.panel !== "file") return false
            const target = fileTargetForTab(tab.id)
            return Boolean(target && !target.attachment && !target.sourceAbsolutePath && target.path)
          }}
          onCopyRelativeTabPath={(tab) => {
            const target = fileTargetForTab(tab.id)
            if (!target || target.attachment || target.sourceAbsolutePath) return
            void copyText(target.path).catch(() => undefined)
          }}
          canRevealTabInExplorer={(tab) => {
            if (tab.panel !== "file") return false
            const target = fileTargetForTab(tab.id)
            return Boolean(
              target &&
                !target.attachment &&
                !target.sourceAbsolutePath &&
                target.directory === activeDirectory().trim(),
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
            return Boolean(browserPreviewTabUrls()[tab.id] || tab.initialUrl)
          }}
          onCopyBrowserUrl={(tab) => {
            const url = browserPreviewTabUrls()[tab.id] || tab.initialUrl
            if (url) void copyText(url).catch(() => undefined)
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
                    includeGlob: clean ? `${clean}/**` : "",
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
              <ProblemsPanel active={() => isRightDockTabVisible("problems")}
                directory={activeDirectory} onNavigateToLocation={openProblemLocation} />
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
              <WorkspaceSearchPanel
                active={() => isRightDockTabVisible("search")}
                directory={activeDirectory}
              />
            </div>
          </TabPanel>
          <For each={rightDockTabs().filter((tab) => tab.panel === "terminal").map((tab) => tab.id)}>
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
              <FileChangesPanel
                active={() => isRightDockPanelOpen("diff")}
              />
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
                active={() =>
                  !rightDockOverflowMenuOpen() && isRightDockTabVisible("browser")
                }
                directory={activeDirectory}
                scrollElement={() => document.querySelector<HTMLElement>(".right-dock-body")}
                taskID={() => activeBrowserPreviewTaskID() || undefined}
                targetRead={taskBrowserPreview}
                registerController={registerPrimaryBrowserPreviewController}
                onPageTitleChange={(title) =>
                  setBrowserPreviewPageTitles((current) => ({ ...current, browser: title }))
                }
                onCommentDraft={(text) => {
                  const key = panelComposerDraftKey()
                  const existing = composerDraftText(key)
                  setComposerDraft(key, existing ? `${existing}\n\n${text}` : text)
                }}
              />
            </div>
          </TabPanel>
          <For each={rightDockTabs().filter((tab) => tab.panel === "browser" && !tab.taskPreview).map((tab) => tab.id)}>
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
                      active={() =>
                        !rightDockOverflowMenuOpen() && isRightDockTabVisible(tabID)
                      }
                      directory={activeDirectory}
                      scrollElement={() => document.querySelector<HTMLElement>(".right-dock-body")}
                      taskID={() => undefined}
                      onPageTitleChange={(title) =>
                        setBrowserPreviewPageTitles((current) => ({ ...current, [tabID]: title }))
                      }
                      onCurrentUrlChange={(url) =>
                        setBrowserPreviewTabUrls((current) => ({ ...current, [tabID]: url }))
                      }
                      onCommentDraft={(text) => {
                        const key = panelComposerDraftKey()
                        const existing = composerDraftText(key)
                        setComposerDraft(key, existing ? `${existing}\n\n${text}` : text)
                      }}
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
                if (request.sourceDraft) void clearComposerDraftRevision(request.sourceDraft)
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
                active={() =>
                  !rightDockAddMenuOpen() &&
                  !rightDockOverflowMenuOpen() &&
                  isRightDockTabVisible("subagent")
                }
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
          <For each={rightDockTabs().filter((tab) => tab.panel === "file").map((tab) => tab.id)}>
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
          <For each={rightDockTabs().filter((tab) => tab.panel === "artifact").map((tab) => tab.id)}>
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
                                {(interactive) => <InteractiveArtifactPart part={interactive().part} inRightDock />}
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
      }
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

/**
 * Wait for the frame that paints the mounted application, but never longer
 * than one deadline. `requestAnimationFrame` is only guaranteed to fire while
 * the surface is compositing: a hidden window, a background tab, or a
 * non-displayed embedded pane starves it indefinitely. This await sits in
 * top-level module evaluation, so a starved frame suspends the module before
 * `initApp` is ever reached — the overlay renders its shell, never connects,
 * and reports itself Offline forever with no error to show for it. Showing one
 * frame early is a cosmetic concern; booting at all is not.
 */
function firstPaintedFrame(): Promise<void> {
  const FRAME_DEADLINE_MS = 250
  return new Promise<void>((resolve) => {
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(settle, FRAME_DEADLINE_MS)
    requestAnimationFrame(settle)
  })
}

const overlayAppHost = document.getElementById("overlayAppHost")
if (!overlayAppHost) throw new Error("Overlay application host is missing from index.html")
await startup.ready
const startupSurface = overlayAppHost.firstElementChild
if (!startupSurface) throw new Error("Overlay startup surface is missing before application mount")
try {
  disposers.push(startComposerDraftStorage())
  overlayAppHost.replaceChildren()
  // Register ownership before constructing components: render() cannot return
  // its disposer when the initial component tree throws.
  createRoot((dispose) => {
    disposers.push(() => {
      dispose()
      overlayAppHost.replaceChildren()
    })
    insert(overlayAppHost, <OverlayRoot />)
  })
} catch (error) {
  try {
    runModuleTeardown()
  } catch (cleanupError) {
    console.error("[overlay-startup] failed to clean up the initial mount", cleanupError)
  }
  overlayAppHost.replaceChildren(startupSurface)
  throw error
}
startup.mounted()
await firstPaintedFrame()
await showOverlayWindow()
disposers.push(installExpertSquadInstallHandoffBridge())
const clipboardApiKeyPrompt = installClipboardApiKeyPrompt()
disposers.push(() => clipboardApiKeyPrompt.dispose())

// ── Right dock width resize ──
// The right dock is resized by dragging `#rightDockResizer`. Width persists to
// `settingsStore.rightDockWidth` and renders through `renderRightDockWidth`.

function rightDockResizeBounds(): { min: number; max: number } {
  const workspace = document.getElementById("workspaceMain")
  const min = layoutTokenPx("--ui-workbench-panel-min-width")
  const configuredMax = layoutTokenPx("--ui-right-dock-max-width")
  const conversationMin = layoutTokenPx("--ui-chat-min-width")
  const resizerWidth = layoutTokenPx("--oc-border-width")
  const max = workspace
    ? Math.min(configuredMax, workspace.clientWidth - conversationMin - resizerWidth)
    : configuredMax
  return { min, max: Math.max(max, min) }
}

function clampRightDockWidth(raw: number): number {
  const { min, max } = rightDockResizeBounds()
  return Math.max(min, Math.min(max, raw))
}

function resizeRightDockByKeyboard(event: KeyboardEvent): void {
  const dock = document.getElementById("rightDock")
  if (!dock) return
  const step = 24 * currentUIScale()
  let width = dock.getBoundingClientRect().width
  if (event.key === "ArrowLeft") {
    width += step
  } else if (event.key === "ArrowRight") {
    width -= step
  } else if (event.key === "Home") {
    width = layoutTokenPx("--ui-right-dock-max-width")
  } else if (event.key === "End") {
    width = layoutTokenPx("--ui-workbench-panel-min-width")
  } else {
    return
  }
  event.preventDefault()
  setSettingsStore("rightDockWidth", clampRightDockWidth(width))
  renderRightDockWidth()
  persistMainSettings("settings.persist-right-dock-keyboard", "rightDockWidth")
}

{
  const observer = new ResizeObserver(() => renderRightDockHandleSemanticsOnFrame.schedule())
  for (const id of ["rightDock", "workspaceMain"]) {
    const element = document.getElementById(id)
    if (element) observer.observe(element)
  }
  disposers.push(() => observer.disconnect())
  const resizer = document.getElementById("rightDockResizer")
  if (resizer) {
    disposers.push(bindPaneResize(resizer, () => {
      const dock = document.getElementById("rightDock")
      if (!dock || dock.dataset.open !== "true") return
      const startWidth = dock.getBoundingClientRect().width
      return {
        move(delta) {
          setSettingsStore("rightDockWidth", clampRightDockWidth(startWidth - delta))
          renderRightDockWidth()
        },
        finish: () => persistMainSettings("settings.persist-right-dock-resize", "rightDockWidth"),
      }
    }))
    resizer.addEventListener("keydown", resizeRightDockByKeyboard, listenerOpts)
    resizer.addEventListener(
      "dblclick",
      () => {
        const dock = document.getElementById("rightDock")
        const workspace = document.getElementById("workspaceMain")
        if (!dock || dock.dataset.open !== "true" || !workspace) return
        const defaultWidth = Math.round(396 * currentUIScale())
        const halfWidth = Math.round(workspace.clientWidth * 0.5)
        const currentWidth = Math.round(dock.getBoundingClientRect().width)
        const targetWidth = Math.abs(currentWidth - defaultWidth) < 28 ? halfWidth : defaultWidth
        setSettingsStore("rightDockWidth", clampRightDockWidth(targetWidth))
        renderRightDockWidth()
        persistMainSettings("settings.persist-right-dock-preset", "rightDockWidth")
      },
      listenerOpts,
    )
  }
  const rsiObserver = new ResizeObserver(() => renderRsiDockHandleSemanticsOnFrame.schedule())
  for (const id of ["rsiDock", "workspaceMain"]) {
    const element = document.getElementById(id)
    if (element) rsiObserver.observe(element)
  }
  disposers.push(() => rsiObserver.disconnect())
  const rsiResizer = document.getElementById("rsiDockResizer")
  if (rsiResizer) {
    disposers.push(
      bindPaneResize(rsiResizer, () => {
        const dock = document.getElementById("rsiDock")
        if (!dock || dock.dataset.open !== "true") return
        const startWidth = dock.getBoundingClientRect().width
        return {
          move(delta) {
            setRsiDockWidth(clampRsiDockWidth(startWidth - delta, currentUIScale()))
            renderRsiDockWidth()
          },
          finish() {},
        }
      }),
    )
    rsiResizer.addEventListener(
      "keydown",
      (event: KeyboardEvent) => {
        const dock = document.getElementById("rsiDock")
        if (!dock || dock.dataset.open !== "true") return
        const scale = currentUIScale()
        const step = 24 * scale
        let width = dock.getBoundingClientRect().width
        if (event.key === "ArrowLeft") width += step
        else if (event.key === "ArrowRight") width -= step
        else if (event.key === "Home") width = rightDockResizeBounds().max
        else if (event.key === "End") width = Math.round(380 * scale)
        else return
        event.preventDefault()
        setRsiDockWidth(clampRsiDockWidth(width, scale))
        renderRsiDockWidth()
      },
      listenerOpts,
    )
    rsiResizer.addEventListener(
      "dblclick",
      () => {
        const dock = document.getElementById("rsiDock")
        const workspace = document.getElementById("workspaceMain")
        if (!dock || dock.dataset.open !== "true" || !workspace) return
        const scale = currentUIScale()
        const defaultWidth = Math.round(RSI_DOCK_DEFAULT_WIDTH * scale)
        const halfWidth = Math.round(workspace.clientWidth * 0.56)
        const currentWidth = Math.round(dock.getBoundingClientRect().width)
        const targetWidth = Math.abs(currentWidth - defaultWidth) < 28 ? halfWidth : defaultWidth
        setRsiDockWidth(clampRsiDockWidth(targetWidth, scale))
        renderRsiDockWidth()
      },
      listenerOpts,
    )
  }
}
// ── Global event listeners (

window.addEventListener("keydown", handleZoomHotkey, listenerOpts)
window.addEventListener(
  "keydown",
  (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return
    const hasModal = Boolean(document.querySelector(".dialog"))
    const mod = e.ctrlKey || e.metaKey
    const lowerKey = e.key.toLowerCase()

    if (mod && e.altKey && lowerKey === "s" && sideChatSource()) {
      e.preventDefault()
      requestSideChat()
      return
    }
    if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "e") {
      e.preventDefault()
      const dir = activeDirectory().trim()
      void toggleRsiDock(dir ? { scope: "project", projectDirectory: dir } : { scope: "global" })
      return
    }
    if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "b") {
      e.preventDefault()
      toggleRightDockVisible()
      return
    }
    if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "m") {
      e.preventDefault()
      if (rsiDockOpen()) toggleRsiDockExpanded()
      else toggleRightDockExpanded()
      return
    }
    if (!hasModal && mod && e.altKey && !e.shiftKey && (e.code === "Backslash" || e.key === "\\")) {
      e.preventDefault()
      handleToggleRightDockSplit()
      return
    }
    if (
      !hasModal &&
      mod &&
      e.altKey &&
      e.shiftKey &&
      (e.code === "Backslash" || e.key === "\\" || e.key === "|") &&
      rightDockSplitTabID()
    ) {
      e.preventDefault()
      handleSwapRightDockSplit()
      return
    }
    if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "t" && rightDockClosedHistory().length > 0) {
      e.preventDefault()
      reopenLastClosedRightDockTab()
      return
    }
    if (!hasModal && e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === "`" && activeDirectory().trim()) {
      e.preventDefault()
      openOrFocusTerminalTab()
      return
    }
    if (!hasModal && mod && e.shiftKey && !e.altKey && lowerKey === "f" && activeDirectory().trim()) {
      e.preventDefault()
      openWorkspaceSearchPanel()
      return
    }
    if (!hasModal && mod && e.shiftKey && !e.altKey && lowerKey === "e" && activeDirectory().trim()) {
      e.preventDefault()
      openProjectFiles()
      return
    }
    if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "w" && rightDockOpen()) {
      const activeID = rightDockActiveTabID()
      if (activeID) {
        e.preventDefault()
        void closeRightDockTab(activeID)
        return
      }
    }
    if (!hasModal && e.altKey && !mod && !e.shiftKey && rightDockOpen()) {
      if ((e.key === "[" || e.key === "]") && rightDockTabs().length > 1) {
        e.preventDefault()
        selectAdjacentRightDockTab(e.key === "]" ? 1 : -1)
        return
      }
      if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1
        if (idx < rightDockTabs().length) {
          e.preventDefault()
          selectRightDockTabByIndex(idx)
          return
        }
      }
    }
    if (!hasModal && e.key === "Escape" && !mod && !e.shiftKey && !e.altKey && (rightDockExpanded() || rsiDockExpanded())) {
      const activeEl = document.activeElement
      const inSearchOrInput =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable)
      if (!inSearchOrInput) {
        e.preventDefault()
        if (rsiDockExpanded()) toggleRsiDockExpanded()
        if (rightDockExpanded()) setRightDockExpanded(false)
        return
      }
    }
    if (e.key === "F12" && getHostTransport().capabilities.nativeCommands["devtools.toggle"]) {
      e.preventDefault()
      runMainAsync("devtools.toggle", () => toggleDevtools())
    }
  },
  listenerOpts,
)
function applyWindowResize(): void {
  applyZoom(settingsStore.zoom)
  measurePanelInlineSize()
  syncScrollbarGutters()
  schedulePaneLayout(paneCallbacks.getState())
  renderRightDockWidth()
}

const applyWindowResizeOnFrame = createAnimationFrameScheduler(applyWindowResize)
disposers.push(() => applyWindowResizeOnFrame.cancel())
window.addEventListener("resize", applyWindowResizeOnFrame.schedule, listenerOpts)
if (window.visualViewport)
  window.visualViewport.addEventListener("resize", applyWindowResizeOnFrame.schedule, listenerOpts)
function confirmUnsavedPageExit(event: BeforeUnloadEvent): void {
  event.preventDefault()
  event.returnValue = ""
}
disposers.push(
  createRoot((dispose) => {
    createEffect(() => {
      if (!hasUnsavedFileChanges()) return
      window.addEventListener("beforeunload", confirmUnsavedPageExit)
      onCleanup(() => window.removeEventListener("beforeunload", confirmUnsavedPageExit))
    })
    createEffect(
      on(
        () => [appStore.connected, activeDirectory().trim(), captureApiAuthority().revision] as const,
        ([connected, directory]) => {
          if (!connected) return
          void scanLocalProviders({ directory })
          void scanExternalMcp({ directory })
        },
      ),
    )
    return dispose
  }),
)
window.addEventListener(
  "pagehide",
  (event) => {
    if (!event.persisted) runModuleTeardown()
  },
  listenerOpts,
)
installSystemThemeListener(() => applyTheme(settingsStore.theme))

// ── Init ──
runMainAsync("initApp", async () => {
  startDesktopUpdateMonitor()
  disposers.push(stopDesktopUpdateMonitor)
  try {
    await initApp({
      restoreClientLocation,
      onSettingsLoaded: () => {
        setSettingsHydrated(true)
      },
      onConnected: async () => {
        await focusInitialRestoredTaskWorkspace()
        void clipboardApiKeyPrompt.checkNow()
      },
    })
  } catch (error) {
    reportOverlayRuntimeError("initApp", error)
  } finally {
    try {
      await waitForLogDrain()
    } catch (error) {
      console.error("[initApp] failed to drain overlay logs", error)
    }
  }
})
