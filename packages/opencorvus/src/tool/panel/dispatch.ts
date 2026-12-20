import { Tool } from "../tool"
import { panelActionKind, panelActionSetForActor, panelActionSchemaForAgent } from "@/panel/capability"
import { resolvePanelActor, resolvePanelSurface } from "./access"
import { handleQueries } from "./queries"
import { handleMission } from "./mission"
import { handleTasks } from "./tasks"
import { handleWork } from "./work"
import { handleSessions } from "./sessions"

export const PanelTool = Tool.define<ReturnType<typeof panelActionSchemaForAgent>, {}>("panel", async (initCtx) => ({
  description:
    "Operate the OpenCorvus control plane: inspect plans/boards, manage task state, reply to interactions, and manage sessions.",
  parameters: panelActionSchemaForAgent(initCtx?.agentID),
  executionMode:
    initCtx?.agentID === "mission"
      ? (input) => {
          const action = (input as { action?: unknown } | undefined)?.action
          if (typeof action !== "string") throw new Error("Mission panel execution requires one parsed action.")
          return panelActionKind(action) === "query" ? "ordinary" : "turn_control_exclusive"
        }
      : "ordinary",
  async execute(params, ctx) {
    const actor = await resolvePanelActor(ctx)
    const surface = resolvePanelSurface(ctx)
    const allowedActions = panelActionSetForActor(actor, surface)
    if (!allowedActions.has(params.action)) {
      throw new Error(
        `panel action "${params.action}" is not permitted for actor ${actor} on surface ${surface}. ` +
          `Allowed actions: ${[...allowedActions].join(", ")}.`,
      )
    }
    switch (params.action) {
      case "expert_squad_inspect":
      case "multica_catalog":
      case "query_task_artifacts":
      case "read_task_artifact":
      case "read_task_dispatch_evidence":
      case "read_task_message":
      case "query_task":
        return handleQueries(params, ctx, actor)
      case "complete_mission":
      case "block_mission":
      case "wake_mission":
        return handleMission(params, ctx, actor)
      case "create_task":
      case "send_task_message":
      case "extend_task_acceptance":
      case "resume_task":
      case "respond_interaction":
      case "cancel_task":
      case "update_checks":
        return handleTasks(params, ctx, actor, surface)
      case "wake_work":
        return handleWork(params, ctx, actor)
      case "capture_overlay_screenshot":
      case "select_workspace":
      case "create_session":
      case "fork_session":
      case "delete_session":
      case "update_goal":
      case "delete_goal":
        return handleSessions(params, ctx, actor, surface)
    }
  },
}))
