import { createSignal, batch } from "solid-js"
import { type SideChatRequest } from "../components/SideChatPanel"
import {
  boardStore,
  rootTaskSessionID,
  selectedConversationDirectory,
  activeTaskID,
  activeSessionID,
} from "../store/board"
import { activeDirectory } from "../services/workspace"
import { captureApiAuthority } from "../services/api"
import { type Quotation } from "../services/quotation"
import { fileEditorReserved } from "../services/file-workbench"
import { setComposerQuotation, workspaceComposerDraftKey } from "../services/composer-draft"
import { rightDockExpanded, setRightDockExpanded, setRightDockVisible } from "../store/right-dock"
import { projectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore } from "../store/settings"
import { type WorkLedgerChangeIdentity, type WorkLedgerListRefresh, workLedgerRefreshScope } from "../services/work-ledger"
import { type ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { cardTreeStore } from "../store/card-tree"
import type { BrowserDockMode } from "../utils/browser-dock"

// ── Application-level signals (shared across mount points) ──

export const [logOpen, setLogOpen] = createSignal(false)

export type PrimaryCenterPanel = "task" | "mission" | "chat"

export { primaryWorkspaceSurface, setPrimaryWorkspaceSurface } from "../store/board.selection"

export const [browserPreviewPageTitles, setBrowserPreviewPageTitles] = createSignal<Record<string, string>>({})

export const [browserPreviewTabUrls, setBrowserPreviewTabUrls] = createSignal<Record<string, string>>({})

export const [browserPreviewTabModes, setBrowserPreviewTabModes] = createSignal<Record<string, BrowserDockMode>>({})

export const [terminalRenameRevisions, setTerminalRenameRevisions] = createSignal<Record<string, number>>({})

export const [selectedSubagentSessionID, setSelectedSubagentSessionID] = createSignal("")

export const [sideChatRequest, setSideChatRequest] = createSignal<SideChatRequest>()

export function sideChatSource() {
  const source = boardStore.selectedSource
  const sessionID = source?.kind === "session" ? source.id : rootTaskSessionID()
  const directory = (selectedConversationDirectory() || activeDirectory()).trim()
  return sessionID && directory ? { sessionID, directory, authority: captureApiAuthority() } : undefined
}

export function quoteInMain(quotation: Quotation) {
  if (fileEditorReserved()) return
  setComposerQuotation(panelComposerDraftKey(), quotation, composerIntent())
  const openWorkspaces = Array.from(
    document.querySelectorAll<HTMLElement>("[data-artifact-workspace]:popover-open"),
  )
  for (const workspace of openWorkspaces) {
    workspace.dataset.artifactFocusHandoff = "composer"
    if (typeof workspace.hidePopover === "function") {
      try { workspace.hidePopover() } catch {}
    }
  }
  const wasExpanded = rightDockExpanded()
  if (wasExpanded) setRightDockExpanded(false)
  const compactSingle =
    document.getElementById("workspaceMain")?.dataset.rightDockCompactSingle === "true"
  if (compactSingle) setRightDockVisible(false)
  const focusComposer = () => {
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (textarea?.isConnected && !textarea.disabled && !textarea.readOnly) {
      textarea.focus({ preventScroll: true })
    }
  }
  if (wasExpanded || compactSingle || openWorkspaces.length > 0) {
    requestAnimationFrame(focusComposer)
  } else {
    queueMicrotask(focusComposer)
  }
}

const initialComposerIntent = projectComposerIntent(settingsStore.serverUrl, activeDirectory())

export const [primaryCenterPanel, setPrimaryCenterPanel] = createSignal<PrimaryCenterPanel>(
  initialComposerIntent.conversationTarget === "mission" ? "mission" : "chat",
)

export const [workLedgerListRefreshToken, setWorkLedgerListRefreshToken] = createSignal<WorkLedgerListRefresh>({ revision: 0 })

const [missionBoardRefreshToken, setMissionBoardRefreshToken] =
  createSignal<Pick<WorkLedgerListRefresh, "revision" | "sessionID">>({ revision: 0 })
export { missionBoardRefreshToken }

const [workLedgerSelectionRefreshToken, setWorkLedgerSelectionRefreshToken] = createSignal(0)
export { workLedgerSelectionRefreshToken }

let currentSelectedForkSourceSessionID: string | undefined

export function setSelectedForkSourceSessionID(sourceSessionID: string | undefined): void {
  currentSelectedForkSourceSessionID = sourceSessionID?.trim() || undefined
}

export function refreshWorkLedgerViews(change?: WorkLedgerChangeIdentity): void {
  const scope = workLedgerRefreshScope(change, boardStore.selectedSource, currentSelectedForkSourceSessionID)
  batch(() => {
    setWorkLedgerListRefreshToken(({ revision }) => ({
      revision: revision + 1, addedDirectory: scope.addedDirectory, sessionID: scope.sessionID,
    }))
    if (scope.missionBoard) setMissionBoardRefreshToken(({ revision }) => ({ revision: revision + 1, sessionID: scope.sessionID }))
    if (scope.selection) setWorkLedgerSelectionRefreshToken((value) => value + 1)
  })
}

export const [missionLauncherSubmitting, setMissionLauncherSubmitting] = createSignal(false)

export const [expertSquadLauncherSubmitting, setExpertSquadLauncherSubmitting] = createSignal(false)

export const [acceptedComposerSubmissionRevision, setAcceptedComposerSubmissionRevision] = createSignal(0)

export const [composerIntent, setComposerIntent] = createSignal<ComposerIntent>(initialComposerIntent)

// Before the first workspace restore, having no source does not identify a launcher.
const [initialWorkspaceReady, setInitialWorkspaceReady] = createSignal(false)

export function finishInitialWorkspacePresentation(): void {
  setInitialWorkspaceReady(true)
}

export function waitingForComposerOwner(): boolean {
  return !initialWorkspaceReady() && !boardStore.selectedSource
}

export function newRequestComposerDraftKey(): string {
  return workspaceComposerDraftKey("", "", activeDirectory())
}

export const panelComposerDraftKey = () => {
  if (waitingForComposerOwner()) return ""
  return workspaceComposerDraftKey(activeTaskID(), activeSessionID(), activeDirectory())
}

export function missionSubmitActive(): boolean {
  return composerIntent().conversationTarget === "mission" && !activeTaskID() && !activeSessionID()
}

export function conversationSubmitActive(): boolean {
  return composerIntent().conversationTarget === "chat" && !boardStore.selectedSource
}

export function launcherHomeActive(): boolean {
  const panel = primaryCenterPanel()
  return (
    !waitingForComposerOwner() &&
    (panel === "chat" || panel === "mission") &&
    !activeTaskID() &&
    !activeSessionID() &&
    cardTreeStore.order.length === 0
  )
}

// ── Initialise application ──

export const [settingsHydrated, setSettingsHydrated] = createSignal(false)
