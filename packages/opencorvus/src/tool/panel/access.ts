import { Tool } from "../tool"
import { panelUIRequestContext, controlContext } from "./context"
import { Session } from "@/session"
import { isRightSidebarConversationSession } from "@/chat/session"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { EffectiveConfig } from "@/config/effective"
import { isProjectedWorkerRuntimeContract } from "@/session/runtime-contract"
import { derivePanelActor, PanelSurface } from "@/panel/capability"
import z from "zod"
import { requirePanelInvocation } from "./identity"
import { requireMissionTaskCreationOpenedOccurrence } from "@/task-api/task-creator"

export const localOnly = (ctx: Tool.Context) => {
  const surface = resolvePanelSurface(ctx)
  return surface === "panel" || surface === "right-sidebar"
}

export async function resolvePanelActor(ctx: Tool.Context) {
  if (panelUIRequestContext(ctx)) return "panel_ui" as const
  const session = await Session.get(ctx.sessionID)
  if (isRightSidebarConversationSession(session)) return "right_sidebar_conversation"
  if (typeof ctx.agent !== "string" || !ctx.agent.trim()) {
    throw new Error("panel Session-bound execution requires an explicit nonblank agent identity.")
  }
  const identity = await resolveSessionMessageIdentity({
    session,
    requestedAgentID: ctx.agent,
    config: await EffectiveConfig.effective({ sessionID: session.id }),
  })
  const actor = identity.runtimeContract
    ? isProjectedWorkerRuntimeContract(identity.runtimeContract) && identity.baseRole === "explore"
      ? "explore"
      : undefined
    : derivePanelActor(identity.agentID)
  if (!actor) {
    throw new Error(
      `panel tool does not recognize Session-bound agent "${ctx.agent || "<empty>"}"; ` +
        "panel_ui authority requires a server-created panel-ui-request context.",
    )
  }
  return actor
}

const PanelTaskCreatorActor = z.enum(["control_agent", "mission", "right_sidebar_conversation"])

export async function resolvePanelTaskCreator(actor: string, ctx: Tool.Context) {
  if (actor === "panel_ui" && panelUIRequestContext(ctx)) {
    return { actor: "user" as const }
  }
  const parsed = PanelTaskCreatorActor.safeParse(actor)
  if (!parsed.success) {
    throw new Error(`panel.create_task is not permitted for non-author actor ${actor}.`)
  }
  const { toolIdentity } = await requirePanelInvocation(ctx, "create_task")
  return parsed.data === "mission"
    ? {
        actor: parsed.data,
        openedOccurrence: requireMissionTaskCreationOpenedOccurrence(ctx.sessionID),
        ...toolIdentity,
      }
    : { actor: parsed.data, ...toolIdentity }
}

export function resolvePanelSurface(ctx: Tool.Context): z.infer<typeof PanelSurface> {
  const panelUIRequest = panelUIRequestContext(ctx)
  const result = PanelSurface.safeParse(
    panelUIRequest?.surface ?? (ctx.agent === "control" ? controlContext(ctx).surface : ctx.extra?.surface),
  )
  if (!result.success) {
    throw new Error("panel tool requires ctx.extra.surface to authorize surface-specific actions.")
  }
  return result.data
}
