import { batch } from "solid-js"
import {
  setPendingArtifactSpaceIntent,
  type ArtifactSpaceItem,
  type ArtifactSpaceNavigationIntent,
} from "../services/artifact-space"
import { activeDirectory, supersedePendingWorkspaceSelection } from "../services/workspace"
import { isApplyingWorkspaceHistoryNavigation, pushWorkspaceLocation } from "../services/workspace-location"
import { setRightDockVisible } from "../store/right-dock"
import { rsiDockExpanded, setRsiDockExpanded } from "../store/rsi-dock"
import { primaryWorkspaceSurface, setPrimaryWorkspaceSurface } from "./composer-runtime"
import { closeConfigDialog } from "../services/config-dialog-control"
import {
  openMissionWithUILifecycle,
  selectConversationWithUILifecycle,
  selectTaskWithUILifecycle,
} from "./navigation"
import { openSubagentConversation, requestSideChat } from "./dock"
import { artifactSourceAnchor, requestConversationCardScroll, type ConversationCardScrollRequest } from "../services/conversation-scroll"
import { documentChatTarget, sendContextToChat } from "../services/right-dock-chat-bridge"
import { formatArtifactSpaceQuoteForChat, interactiveArtifactReaderStateKey } from "../services/artifact-quote"
import { artifactCodeLocalDraft } from "../store/conversation-ui"
import { t } from "../utils/i18n"
import { captureApiAuthority, isApiAuthorityCurrent, apiJson } from "../services/api"
import { loadMissionStatus } from "../services/mission"
import { directoryScopedPath } from "../services/task-path"
import { cardTreeStore } from "../store/card-tree"
import { projectDirectoryKey } from "../utils/project-directory"
import { settingsStore } from "../store/settings"
import { activeTaskSelectionError, boardStore, rootTaskSessionID } from "../store/board"

export function openArtifactSpace(intent?: ArtifactSpaceNavigationIntent): void {
  const alreadyInSpace = primaryWorkspaceSurface() === "space"
  supersedePendingWorkspaceSelection()
  // Push the Space history entry BEFORE activating the Space surface so
  // ArtifactSpace.gallery's synchronous reactive replaceWorkspaceLocation
  // refines the new Space entry instead of overwriting the preceding surface.
  if (!alreadyInSpace && !isApplyingWorkspaceHistoryNavigation()) {
    const directory = intent?.directory?.trim()
    const entryID = intent?.entryID?.trim()
    const search = intent?.search?.trim()
    pushWorkspaceLocation({
      kind: "space",
      ...(directory ? { directory } : {}),
      ...(intent?.category && intent.category !== "all" ? { category: intent.category } : {}),
      ...(intent?.ownerKind && intent.ownerKind !== "all" ? { ownerKind: intent.ownerKind } : {}),
      ...(intent?.pinnedOnly ? { pinnedOnly: true } : {}),
      ...(intent?.includeArchived ? { includeArchived: true } : {}),
      ...(intent?.includeForkCopies ? { includeForkCopies: true } : {}),
      ...(intent?.sort && intent.sort !== "newest" ? { sort: intent.sort } : {}),
      ...(intent?.layout && intent.layout !== "grid" ? { layout: intent.layout } : {}),
      ...(entryID ? { entryID } : {}),
      ...(search ? { search } : {}),
    })
  }
  batch(() => {
    if (intent) setPendingArtifactSpaceIntent(intent)
    setRightDockVisible(false)
    if (rsiDockExpanded()) setRsiDockExpanded(false)
    setPrimaryWorkspaceSurface("space")
  })
  requestAnimationFrame(() => {
    const candidates = [
      document.getElementById("artifactSpaceTitle"),
      document.querySelector<HTMLElement>('[data-ui="space-inspector-expand"]'),
      document.querySelector<HTMLElement>('[data-ui="space-inspector-close"]'),
    ]
    for (const candidate of candidates) {
      if (
        candidate?.isConnected &&
        !("disabled" in candidate && (candidate as HTMLButtonElement).disabled) &&
        candidate.getClientRects().length > 0
      ) {
        candidate.focus({ preventScroll: true })
        return
      }
    }
  })
}

function focusArchivedConversationFallback(): void {
  const active = document.activeElement
  if (active && active !== document.body && active !== document.documentElement) return
  const restoreButton = document.querySelector<HTMLButtonElement>(
    '#archivedWorkNoticeMessage',
  )?.closest('[role="status"], .oc-feedback')?.querySelector<HTMLButtonElement>("button:not(:disabled)")
  if (restoreButton?.isConnected) {
    restoreButton.focus({ preventScroll: true })
    return
  }
  const textarea = document.getElementById("chatTextarea") as HTMLTextAreaElement | null
  if (textarea?.isConnected && !textarea.disabled) {
    textarea.focus({ preventScroll: true })
  }
}

function scheduleMessageAnchorScroll(
  owns: () => boolean,
  anchor: ReturnType<typeof artifactSourceAnchor>,
  surface: ConversationCardScrollRequest["surface"],
  archived: boolean,
): void {
  const { messageID, sessionID } = anchor
  if (!messageID) {
    if (archived) window.setTimeout(() => { if (owns()) focusArchivedConversationFallback() }, 80)
    return
  }
  let attempts = 0
  const maxAttempts = 12
  const tryScroll = async () => {
    if (!owns()) return
    attempts++
    // Producer transcripts are owned by the dock and may have no main-tree card.
    const cardID = surface === "main"
      ? Object.values(cardTreeStore.cards).find(candidate =>
          (!sessionID || !candidate.sessionID || candidate.sessionID === sessionID) &&
          (candidate.id === messageID || candidate.messageID === messageID ||
            candidate.parts.some(part => part.messageID === messageID)),
        )?.id
      : messageID
    if (cardID && await requestConversationCardScroll({
      ...anchor, cardID, surface, block: "center", highlight: true,
    })) {
      if (archived && owns()) focusArchivedConversationFallback()
      return
    }
    if (attempts < maxAttempts && owns()) {
      window.setTimeout(tryScroll, 120)
    } else if (archived && owns()) {
      focusArchivedConversationFallback()
    }
  }
  window.setTimeout(tryScroll, 80)
}

async function navigateToArtifact(item: ArtifactSpaceItem) {
  const authority = captureApiAuthority()
  const openingEpoch = boardStore.selectEpoch
  const openingWorkspace = settingsStore.workspaceEpoch
  const ownsOpening = () => isApiAuthorityCurrent(authority) && boardStore.selectEpoch === openingEpoch &&
    settingsStore.workspaceEpoch === openingWorkspace
  // Capture the admitted epoch inside navigation, before settings dismissal and hydration.
  let epoch: number | undefined
  const dismiss = async (admitted: number) => {
    if (!isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== admitted || settingsStore.workspaceEpoch !== openingWorkspace)
      throw new DOMException("Space navigation superseded", "AbortError")
    epoch = admitted
    await closeConfigDialog()
    if (settingsStore.workspaceEpoch !== openingWorkspace) throw new DOMException("Space navigation superseded", "AbortError")
  }
  const task = item.ownerKind === "task"
  const ownerID = task ? item.taskID : item.ownerID
  if (!ownerID) return
  if (task) {
    await selectTaskWithUILifecycle(ownerID, item.directory, dismiss)
  } else if (item.ownerKind === "mission") {
    const session = await apiJson<{ metadata?: { mission?: { id?: string } } }>(
      directoryScopedPath("session/" + encodeURIComponent(ownerID), item.directory), { authority },
    )
    const missionID = session.metadata?.mission?.id
    if (!ownsOpening() || !missionID) return
    const mission = await loadMissionStatus({ missionID, directory: item.directory, authority })
    if (!ownsOpening() || mission.sessionID !== ownerID ||
        projectDirectoryKey(mission.directory) !== projectDirectoryKey(item.directory)) return
    await openMissionWithUILifecycle(mission, mission.directory, dismiss)
  } else {
    await selectConversationWithUILifecycle(ownerID, item.directory, item.ownerKind === "work" ? "work" : "chat", dismiss)
  }

  const workspace = settingsStore.workspaceEpoch
  const directory = projectDirectoryKey(item.directory)
  const owns = () => {
    const selected = boardStore.selectedSource
    return isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch && workspace === settingsStore.workspaceEpoch &&
      primaryWorkspaceSurface() === "conversation" && !boardStore.taskSwitching && !activeTaskSelectionError() &&
      selected?.kind === (task ? "task" : "session") && selected.id === ownerID &&
      projectDirectoryKey(activeDirectory()) === directory
  }
  if (!owns()) return
  const target = documentChatTarget()
  const root = task ? rootTaskSessionID() : ownerID
  const anchor = artifactSourceAnchor(item)
  const producer = anchor.sessionID
  let surface: ConversationCardScrollRequest["surface"] = "main"
  if (producer && producer !== root) {
    const child = await apiJson<{
      id: string
      kind?: string
      parentID?: string
      sideChatSourceSessionID?: string
      metadata?: { sideChat?: { sourceSessionID?: string } }
    }>(directoryScopedPath("session/" + encodeURIComponent(producer), item.directory), { authority })
    if (!owns() || child.id !== producer) return
    const sideSource = child.sideChatSourceSessionID ?? child.metadata?.sideChat?.sourceSessionID
    if (sideSource === root) {
      surface = "side-chat"
      requestSideChat(undefined, undefined, undefined, producer)
    } else if (child.kind === "orchestrator" || child.kind === "mission") {
      surface = "main"
    } else if (child.parentID) {
      surface = "subagent"
      openSubagentConversation(producer)
    } else return
  }
  scheduleMessageAnchorScroll(owns, anchor, surface, item.archived !== null)
  return { target, owns }
}

export async function jumpToArtifactSpaceSource(item: ArtifactSpaceItem): Promise<void> {
  await navigateToArtifact(item)
}

export async function quoteArtifactSpaceItemInChat(item: ArtifactSpaceItem): Promise<void> {
  if (item.archived !== null) return
  const authority = captureApiAuthority()
  const localDraft =
    item.locator.kind === "interactive"
      ? artifactCodeLocalDraft(
          interactiveArtifactReaderStateKey({
            authorityRevision: authority.revision,
            directory: item.directory,
            sessionID: item.locator.sessionID,
            artifactID: item.locator.artifactID,
          }),
          authority,
        )
      : undefined
  const receipt = await navigateToArtifact(item)
  if (!receipt?.target || !receipt.owns()) return
  const formatted = formatArtifactSpaceQuoteForChat({
    item,
    ...(localDraft
      ? {
          localCodeDraft: {
            source: localDraft.source,
            language: localDraft.language,
            modifiedLabel: t("artifact.code.modified"),
          },
        }
      : {}),
  })
  let attempts = 0
  const retry = () => {
    if (!receipt.owns() || sendContextToChat(formatted, receipt.target)) return
    if (++attempts < 60) window.setTimeout(retry, 100)
  }
  retry()
}
