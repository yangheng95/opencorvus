import { batch } from "solid-js"
import {
  setPendingArtifactSpaceIntent,
  type ArtifactSpaceItem,
  type ArtifactSpaceNavigationIntent,
} from "../services/artifact-space"
import { supersedePendingWorkspaceSelection } from "../services/workspace"
import { setRightDockVisible } from "../store/right-dock"
import { setPrimaryWorkspaceSurface } from "./composer-runtime"
import { closeConfigDialog } from "../services/config-dialog-control"
import {
  openMissionWithUILifecycle,
  selectConversationWithUILifecycle,
  selectTaskWithUILifecycle,
} from "./navigation"
import { openSubagentConversation } from "./dock"
import { requestConversationCardScroll } from "../services/conversation-scroll"
import { formatFileContextForChat, sendContextToChat } from "../services/right-dock-chat-bridge"
import { captureApiAuthority, isApiAuthorityCurrent, apiJson } from "../services/api"
import { loadMissionStatus } from "../services/mission"
import { directoryScopedPath } from "../services/task-path"
import { cardTreeStore } from "../store/card-tree"
import { boardStore } from "../store/board"

export function openArtifactSpace(intent?: ArtifactSpaceNavigationIntent): void {
  supersedePendingWorkspaceSelection()
  batch(() => {
    if (intent) setPendingArtifactSpaceIntent(intent)
    setRightDockVisible(false)
    setPrimaryWorkspaceSurface("space")
  })
  queueMicrotask(() => document.getElementById("artifactSpaceTitle")?.focus())
}

function scheduleMessageAnchorScroll(messageID: string, sessionID?: string | null): void {
  if (!messageID) return
  let attempts = 0
  const maxAttempts = 12
  const tryScroll = () => {
    attempts++
    const card = Object.values(cardTreeStore.cards).find(
      (candidate) =>
        candidate.id === messageID ||
        candidate.messageID === messageID ||
        candidate.parts.some((part) => part.messageID === messageID),
    )
    if (card) {
      void requestConversationCardScroll({
        cardID: card.id,
        messageID,
        ...(sessionID ? { sessionID } : {}),
        block: "center",
        highlight: true,
      })
      return
    }
    if (attempts < maxAttempts) {
      window.setTimeout(tryScroll, 120)
    }
  }
  window.setTimeout(tryScroll, 80)
}

async function revealChildSubagentIfApplicable(
  item: ArtifactSpaceItem,
  rootSessionID: string,
  authority: ReturnType<typeof captureApiAuthority>,
): Promise<void> {
  if (!item.sessionID || item.sessionID === rootSessionID) return
  try {
    const child = await apiJson<{ parentID?: string | null }>(
      directoryScopedPath(`session/${encodeURIComponent(item.sessionID)}`, item.directory),
      { authority },
    )
    if (!isApiAuthorityCurrent(authority)) return
    if (child.parentID) openSubagentConversation(item.sessionID)
  } catch {
    // Root conversation is already open; leave subagent panel closed if child lookup fails.
  }
}

export async function jumpToArtifactSpaceSource(item: ArtifactSpaceItem): Promise<void> {
  await closeConfigDialog()
  if (item.ownerKind === "task" && item.taskID) {
    await selectTaskWithUILifecycle(item.taskID, item.directory)
    if (item.messageID) scheduleMessageAnchorScroll(item.messageID, item.sessionID)
    return
  }
  const rootSessionID = item.ownerID || item.sessionID
  if (item.ownerKind === "mission" && rootSessionID) {
    const authority = captureApiAuthority()
    const session = await apiJson<{ metadata?: { mission?: { id?: string } } }>(
      directoryScopedPath(`session/${encodeURIComponent(rootSessionID)}`, item.directory),
      { authority },
    )
    if (!isApiAuthorityCurrent(authority)) return
    const missionID = session.metadata?.mission?.id
    if (missionID) {
      const mission = await loadMissionStatus({ missionID, directory: item.directory, authority })
      if (!isApiAuthorityCurrent(authority)) return
      await openMissionWithUILifecycle(mission, mission.directory)
      if (item.sessionID === rootSessionID && item.messageID) {
        scheduleMessageAnchorScroll(item.messageID, item.sessionID)
      } else {
        await revealChildSubagentIfApplicable(item, rootSessionID, authority)
      }
      return
    }
  }
  if (rootSessionID) {
    const authority = captureApiAuthority()
    const experience = item.ownerKind === "work" ? "work" : "chat"
    await selectConversationWithUILifecycle(rootSessionID, item.directory, experience)
    if (!isApiAuthorityCurrent(authority)) return
    if (item.sessionID === rootSessionID && item.messageID) {
      scheduleMessageAnchorScroll(item.messageID, item.sessionID)
    } else {
      await revealChildSubagentIfApplicable(item, rootSessionID, authority)
    }
  }
}

export async function quoteArtifactSpaceItemInChat(item: ArtifactSpaceItem): Promise<void> {
  if (item.archived !== null) return
  await jumpToArtifactSpaceSource(item)
  const label =
    item.locator.kind === "task_resource"
      ? item.locator.path
      : item.sourceDownload?.kind === "attachment" && item.sourceDownload.filename
        ? item.sourceDownload.filename
        : item.title
  const formatted = formatFileContextForChat({ path: label })
  if (!formatted) return
  const epoch = boardStore.selectEpoch
  if (sendContextToChat(formatted)) return
  let attempts = 0
  const maxAttempts = 12
  const retry = () => {
    if (boardStore.selectEpoch !== epoch) return
    if (sendContextToChat(formatted)) return
    attempts++
    if (attempts < maxAttempts) {
      window.setTimeout(retry, 80)
    }
  }
  window.setTimeout(retry, 60)
}
