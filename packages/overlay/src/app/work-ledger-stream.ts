import { boardStore } from "../store/board"
import {
  isConversationSource,
  activeConversationHandoff,
  selectConversationSession,
  setConversationSessionArchived,
} from "../services/conversation-session"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent } from "../services/api"
import { refreshWorkspaceConfigurationAndProviders } from "../services/config-load"
import { activeDirectory, beginWorkspaceSelection, ownsWorkspaceSelection } from "../services/workspace"
import { activeProjectDirectory } from "../services/project-directory"
import { AppLog } from "../utils/log"
import { type WorkLedgerStreamEvent } from "../services/sse"
import { requestOpenFileDiskCheck, observeFileWorkbenchCheckout } from "../services/file-workbench"
import { appStore } from "../store/app"
import { refreshActiveProjectMetadata } from "../services/meta"
import { projectDirectoryKey } from "../utils/project-directory"
import { refreshWorkLedgerViews, setComposerIntent, setPrimaryCenterPanel } from "./composer-runtime"
import { refreshProjectMemory } from "../services/project-memory"
import { bumpArtifactSpaceRefresh } from "../services/artifact-space"
import { activeMissionHandoff } from "../services/mission"
import { runMainAsync } from "./diagnostics"
import { openMissionSession } from "./navigation"
import { productPillarFromConversationExperience } from "@opencorvus-ai/transport-protocol"

export function isMissionSessionSource(): boolean {
  return boardStore.selectedSource?.kind === "session" && !isConversationSource()
}

function refreshWorkspaceConfiguration(directory: string): void {
  const authority = captureApiAuthority()
  void refreshWorkspaceConfigurationAndProviders(directory, { authority }).catch((error) => {
    if (isApiAuthorityCurrent(authority) && activeDirectory() === directory) {
      AppLog.warn("config", "Workspace configuration refresh failed", { directory, error: String(error) })
    }
  })
}

export function handleWorkLedgerStreamEvent(event: WorkLedgerStreamEvent): void {
  if (event.type === "space.artifact-changed") {
    bumpArtifactSpaceRefresh(
      event.action === "removed"
        ? {
            ...(event.entryID ? { entryID: event.entryID } : {}),
            ...(event.artifactID ? { artifactID: event.artifactID } : {}),
            ...(event.sessionID ? { sessionID: event.sessionID } : {}),
            ...(event.taskID ? { taskID: event.taskID } : {}),
            ...(event.projectID ? { projectID: event.projectID } : {}),
            ...(event.directory ? { directory: event.directory } : {}),
            ...(event.sourceType ? { sourceType: event.sourceType } : {}),
          }
        : undefined,
    )
    return
  }
  if (event.type === "work-ledger.side-chat-changed") return
  if (event.type === "work-ledger.file-changed") {
    requestOpenFileDiskCheck(event)
    return
  }
  if (event.type === "work-ledger.connected") {
    bumpArtifactSpaceRefresh()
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
    if (!directory || !event.directory || projectDirectoryKey(directory) !== projectDirectoryKey(event.directory))
      return
    refreshWorkspaceConfiguration(directory)
    return
  }
  if (event.type === "work-ledger.changed" && event.sourceType === "global.disposed") {
    bumpArtifactSpaceRefresh()
    refreshWorkspaceConfiguration(activeDirectory())
    return
  }
  if (event.type === "work-ledger.changed" && event.sourceType === "automation.execution.changed") return
  if (
    event.type === "work-ledger.changed" &&
    (event.titleChanged ||
      event.archiveUpdated ||
      event.sessionArchived ||
      event.sourceType === "session.deleted" ||
      event.sourceType === "task.updated" ||
      event.sourceType === "task.deleted" ||
      event.sourceType === "task.archived" ||
      event.sourceType === "task.restored" ||
      event.sourceType === "project.updated" ||
      event.sourceType === "project.deleted")
  ) {
    bumpArtifactSpaceRefresh(
      event.sourceType === "session.deleted" ||
        event.sourceType === "task.deleted" ||
        event.sourceType === "project.deleted"
        ? {
            ...(event.sessionID ? { sessionID: event.sessionID } : {}),
            ...(event.taskID ? { taskID: event.taskID } : {}),
            ...(event.projectID ? { projectID: event.projectID } : {}),
            ...(event.directory ? { directory: event.directory } : {}),
          }
        : undefined,
    )
  }
  const authority = captureApiAuthority()
  const selectedSource = boardStore.selectedSource
  refreshWorkLedgerViews(event.type === "work-ledger.changed" ? event : undefined)
  if (
    event.type === "work-ledger.changed" &&
    event.sourceType === "project.memory.notice.changed" &&
    activeProjectDirectory().trim().length > 0
  ) {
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
