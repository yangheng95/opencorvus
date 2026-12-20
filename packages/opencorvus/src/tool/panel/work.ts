import { type PanelInput } from "./schemas"
import { Tool } from "../tool"
import { type PanelActor } from "@/panel/capability"
import { Session } from "@/session"
import { isRightSidebarConversationSession, rightSidebarConversationExperience } from "@/chat/session"
import { requirePanelInvocation } from "./identity"
import { handoffFiles, requestConversationHandoff, wakePanelWork } from "./handoff"
import { resolveConfiguredModelRef } from "@/agent/model"
import { panelCreationMetadata, ensurePanelWorkSession, initialForwardedConversationOverlay } from "./creation"

export async function handleWork(
  params: Extract<PanelInput, { action: "wake_work" }>,
  ctx: Tool.Context,
  actor: PanelActor,
) {
  switch (params.action) {
    case "wake_work": {
      if (actor !== "right_sidebar_conversation") {
        throw new Error(`panel.wake_work is only permitted for a right-sidebar conversation.`)
      }
      const callerSession = await Session.get(ctx.sessionID)
      if (!isRightSidebarConversationSession(callerSession)) {
        throw new Error(`panel.wake_work requires a right-sidebar conversation: ${ctx.sessionID}`)
      }
      const callerExperience = rightSidebarConversationExperience(callerSession)
      if (callerExperience !== "chat") {
        throw new Error(`panel.wake_work requires a Chat caller, found ${callerExperience ?? "unknown"}.`)
      }
      const { toolIdentity, callerMessageID } = await requirePanelInvocation(ctx, "wake_work")
      const callerFileParts = await handoffFiles({ callerSession, callerMessageID })
      const decision = await requestConversationHandoff(ctx, "Work", params.reason)
      if (decision) return decision
      const callerModel = await resolveConfiguredModelRef({ sessionID: callerSession.id })
      const creationMetadata = panelCreationMetadata({
        operation: "wake_work",
        toolIdentity,
        params,
        callerUserMessageID: callerMessageID,
      })
      await ensurePanelWorkSession({
        id: creationMetadata.panelCreation.target_id,
        title: params.title,
        configOverlay: await initialForwardedConversationOverlay(`${callerModel.providerID}/${callerModel.modelID}`),
        creationMetadata,
      })
      return wakePanelWork({
        callerSession,
        creation: creationMetadata.panelCreation,
        prompt: params.request,
        author: ctx.agent,
        files: callerFileParts,
      })
    }
  }
}
