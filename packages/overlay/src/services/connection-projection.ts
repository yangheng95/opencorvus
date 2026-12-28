import {
  retireBoardRequests,
  retireTaskListRequests,
  boardStore,
  setBoardStore,
  loadBoard,
  rootTaskSessionID,
} from "../store/board"
import { retireMetaProjection } from "./meta"
import { retireConversationSessionProjection } from "../store/conversation-session"
import { retireMissionBoardProjection } from "./mission-board"
import { retireWorkLedgerProjection } from "./work-ledger"
import { retireConversationSource } from "./conversation"
import { retireMcpAppEventStreams } from "./interactive-artifact"
import { retireSelectedTaskRecovery } from "./selected-task-recovery"
import { stopSSE, stopWorkLedgerSSE, startSSE, startWorkLedgerSSE } from "./sse"
import { clearConversationUiState, loadConversationUiStateForSource } from "../store/conversation-ui"
import { retireChatRequestProjection } from "../store/messages"
import { retireOperatorSteers } from "../store/operator-steer"
import { retireRightDockArtifacts } from "../store/right-dock"
import { retireClientLogs } from "../utils/log"
import { retireGlobalComposerReferences } from "./global-composer-references"
import { retireExpertSquadProjection } from "./expert-squad"
import { captureApiAuthority, isApiAuthorityCurrent } from "./api"
import { activeProjectDirectory } from "./project-directory"
import { reloadProjectScope } from "./config"
import { loadConversation } from "./conversation"
import { projectComposerModelFromSession, restoreDraftComposerModel } from "./composer-model"

let projectionGeneration = 0

/** Retire readers before credential changes and on final module disposal. */
export function retireConnectionProjections(clear: boolean): void {
  projectionGeneration++
  retireClientLogs()
  retireRightDockArtifacts()
  retireOperatorSteers()
  retireChatRequestProjection()
  retireGlobalComposerReferences()
  retireExpertSquadProjection()
  retireSelectedTaskRecovery()
  stopSSE()
  stopWorkLedgerSSE()
  retireBoardRequests()
  retireTaskListRequests()
  retireMetaProjection(clear)
  retireConversationSessionProjection(clear)
  retireMissionBoardProjection(clear)
  retireConversationSource()
  clearConversationUiState()
  retireMcpAppEventStreams()
  if (clear) retireWorkLedgerProjection()
}

/** Rebind the existing selected view after scope-preserving reauthentication. */
export async function refreshConnectionWorkspace(authority = captureApiAuthority()): Promise<void> {
  if (!isApiAuthorityCurrent(authority)) return
  const source = boardStore.selectedSource
  const generation = projectionGeneration
  const epoch = boardStore.selectEpoch
  const directory = activeProjectDirectory()
  const owns = () =>
    generation === projectionGeneration && isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch && boardStore.selectedSource === source
  setBoardStore("taskSwitching", !!source)
  try {
    // The fresh snapshot owns this selection until its stream resumes at the
    // returned cursor. A retry from the old stream would cancel that snapshot.
    if (source) {
      retireSelectedTaskRecovery()
      stopSSE()
    }
    startWorkLedgerSSE()
    await reloadProjectScope({ authority, restoreWorkspace: false })
    if (!owns()) return
    if (!source) {
      restoreDraftComposerModel()
      return
    }
    if (source.kind === "task") await loadBoard({ authority, requireFresh: true })
    if (!owns()) return
    loadConversationUiStateForSource(source, authority)
    const sequence = await loadConversation(source, {
      authority,
      directory,
      scrollIntent: "preserve",
      resetCause: "connection-rebind",
    })
    if (!owns()) return
    const sessionID = source.kind === "session" ? source.id : rootTaskSessionID()
    startSSE(source, sequence, { authority, directory, refreshComposerModelOnConnect: !sessionID })
    const failure = boardStore.taskSelectionError
    if (source.kind === "task" && sessionID && owns() && boardStore.board?.task?.id === source.id &&
        failure?.taskID === source.id && failure.directory === directory) {
      setBoardStore("taskSelectionError", null)
    }
    if (sessionID) void projectComposerModelFromSession({ sessionID, directory, authority }, owns)
  } finally {
    if (owns()) setBoardStore("taskSwitching", false)
  }
}
