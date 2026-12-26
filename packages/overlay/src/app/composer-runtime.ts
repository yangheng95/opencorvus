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
import { projectComposerIntent } from "../services/project-composer-preferences"
import { settingsStore } from "../store/settings"
import { type WorkLedgerChangeIdentity, workLedgerRefreshScope } from "../services/work-ledger"
import { type ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { cardTreeStore } from "../store/card-tree"

// ── Application-level signals (shared across mount points) ──

export const [logOpen, setLogOpen] = createSignal(false)

export type PrimaryCenterPanel = "task" | "mission" | "chat"

type PrimaryWorkspaceSurface = "conversation" | "mission-board" | "space"

export const [browserPreviewPageTitles, setBrowserPreviewPageTitles] = createSignal<Record<string, string>>({})

export const [browserPreviewTabUrls, setBrowserPreviewTabUrls] = createSignal<Record<string, string>>({})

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
  setComposerQuotation(panelComposerDraftKey(), quotation)
  queueMicrotask(() => document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")?.focus())
}

const initialComposerIntent = projectComposerIntent(settingsStore.serverUrl, activeDirectory())

export const [primaryCenterPanel, setPrimaryCenterPanel] = createSignal<PrimaryCenterPanel>(
  initialComposerIntent.conversationTarget === "mission" ? "mission" : "chat",
)

export const [primaryWorkspaceSurface, setPrimaryWorkspaceSurface] =
  createSignal<PrimaryWorkspaceSurface>("conversation")

export const [workLedgerListRefreshToken, setWorkLedgerListRefreshToken] = createSignal(0)

const [missionBoardRefreshToken, setMissionBoardRefreshToken] = createSignal(0)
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
    setWorkLedgerListRefreshToken((value) => value + 1)
    if (scope.missionBoard) setMissionBoardRefreshToken((value) => value + 1)
    if (scope.selection) setWorkLedgerSelectionRefreshToken((value) => value + 1)
  })
}

export const [missionLauncherSubmitting, setMissionLauncherSubmitting] = createSignal(false)

export const [expertSquadLauncherSubmitting, setExpertSquadLauncherSubmitting] = createSignal(false)

export const [acceptedComposerSubmissionRevision, setAcceptedComposerSubmissionRevision] = createSignal(0)

export const [composerIntent, setComposerIntent] = createSignal<ComposerIntent>(initialComposerIntent)

export function newRequestComposerDraftKey(): string {
  return workspaceComposerDraftKey("", "", activeDirectory())
}

export const panelComposerDraftKey = () => {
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
    (panel === "chat" || panel === "mission") &&
    !activeTaskID() &&
    !activeSessionID() &&
    cardTreeStore.order.length === 0
  )
}

// ── Initialise application ──

export const [settingsHydrated, setSettingsHydrated] = createSignal(false)
