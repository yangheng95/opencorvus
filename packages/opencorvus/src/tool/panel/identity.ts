import { Tool } from "../tool"
import { type PanelActor } from "@/panel/capability"
import { panelUIRequestContext, panelCancellationActor, controlContext } from "./context"
import { nonEmptyString } from "./values"
import { requireMissionSession } from "@/mission/session"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { MessageStore } from "@/session/message-store"

export async function panelMutationIdentity(
  ctx: Tool.Context,
  actor: PanelActor,
  operation: "cancel_task" | "complete_mission" | "delete_session" | "resume_task",
) {
  const panelUIRequest = panelUIRequestContext(ctx)
  if (panelUIRequest) {
    return {
      actor: "user" as const,
      requestID: panelUIRequest.requestID,
    }
  }
  if (actor === "panel_ui") {
    throw new Error(`panel.${operation} panel_ui authority requires a server-created panel-ui-request context.`)
  }
  const cancellationActor = panelCancellationActor(actor)
  const { toolIdentity } = await requirePanelInvocation(ctx, operation)
  if (cancellationActor === "control_agent") {
    const requestID = nonEmptyString(controlContext(ctx).requestID)
    if (!requestID) {
      throw new Error(`panel.${operation} by control_agent requires its projected request identifier.`)
    }
    return {
      actor: cancellationActor,
      requestID,
      ...toolIdentity,
    }
  }
  if (cancellationActor === "mission") {
    const mission = await requireMissionSession(ctx.sessionID)
    return {
      actor: cancellationActor,
      requestID: toolIdentity.toolCallID,
      missionID: mission.missionID,
      ...toolIdentity,
    }
  }
  return {
    actor: cancellationActor,
    requestID: toolIdentity.toolCallID,
    ...toolIdentity,
  }
}

export async function requirePanelInvocation(
  ctx: Tool.Context,
  operation:
    | "cancel_task"
    | "complete_mission"
    | "block_mission"
    | "create_task"
    | "delete_session"
    | "query_task_artifacts"
    | "read_task_artifact"
    | "read_task_dispatch_evidence"
    | "read_task_message"
    | "send_task_message"
    | "resume_task"
    | "extend_task_acceptance"
    | "wake_mission"
    | "wake_work",
) {
  const callID = nonEmptyString(ctx.callID)
  if (!callID) {
    throw new Error(`panel.${operation} requires the current persisted tool-call identifier.`)
  }
  await Session.assertLineageInProject({
    sessionID: ctx.sessionID,
    projectID: Instance.project.id,
  })
  const { info, toolPart } = MessageStore.toolInvocation({ sessionID: ctx.sessionID, messageID: ctx.messageID, callID })
  if (info.role !== "assistant") {
    throw new Error(`panel.${operation} message ${ctx.messageID} is not an assistant message.`)
  }
  if (toolPart?.tool !== `panel_${operation}`) {
    throw new Error(
      `panel.${operation} requires one persisted panel ToolPart for message=${ctx.messageID} call=${callID}; found 0.`,
    )
  }
  return {
    callerMessageID: info.parentID,
    toolIdentity: { sessionID: ctx.sessionID, messageID: ctx.messageID, toolCallID: callID, toolPartID: toolPart.id },
  }
}
