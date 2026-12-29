import { type PanelInput } from "./schemas"
import { Tool } from "../tool"
import { PanelSurface, type PanelActor } from "@/panel/capability"
import z from "zod"
import { captureWindowScreenshot, ManagedWindowUnavailable } from "@/computer-use/managed-window-screenshot"
import { localOnly } from "./access"
import { panelUIRequestContext } from "./context"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { MessageStore } from "@/session/message-store"
import { panelMutationIdentity } from "./identity"
import { EngineService } from "@/task-api"

export async function handleSessions(
  params: Extract<
    PanelInput,
    {
      action:
        | "capture_overlay_screenshot"
        | "select_workspace"
        | "create_session"
        | "fork_session"
        | "delete_session"
        | "update_goal"
        | "delete_goal"
    }
  >,
  ctx: Tool.Context,
  actor: PanelActor,
  surface: z.infer<typeof PanelSurface>,
) {
  switch (params.action) {
    case "capture_overlay_screenshot":
      try {
        const shot = await captureWindowScreenshot(params.match)
        return {
          title: "Screenshot captured",
          output: JSON.stringify({
            kind: "panel_response",
            message: `Captured OpenCorvus GUI: ${shot.title} (${shot.width}x${shot.height}).`,
            attachments: [
              {
                mime: shot.mime,
                url: shot.url,
                filename: shot.filename,
              },
            ],
          }),
          metadata: {},
        }
      } catch (error) {
        return {
          title: "Screenshot unavailable",
          output: JSON.stringify({
            kind: "panel_response",
            code: error instanceof ManagedWindowUnavailable ? error.code : "PANEL_SCREENSHOT_FAILED",
            message: `Failed to capture OpenCorvus GUI: ${error instanceof Error ? error.message : String(error)}`,
          }),
          metadata: {},
        }
      }
    case "select_workspace": {
      if (!localOnly(ctx)) throw new Error("Workspace selection is only available in the desktop panel.")
      const { kind, id } = params.target
      if (kind === "task") {
        await EngineService.getTask(id)
      } else {
        await Session.getInProject({ sessionID: id, projectID: Instance.project.id })
      }
      return {
        title: kind === "task" ? "Task selected" : "Session selected",
        output: JSON.stringify({
          kind: "panel_response",
          ...(kind === "task" ? { task_id: id } : { session_id: id }),
          message: `Selected ${kind} ${id}.`,
          local_action:
            kind === "task" ? { type: "select_task", taskID: id } : { type: "select_session", sessionID: id },
        }),
        metadata: {},
      }
    }
    case "create_session": {
      await Instance.ensureRegistered()
      const requestID = panelUIRequestContext(ctx)?.requestID
      const session = requestID
        ? await Session.createWithRequestID({ kind: "assistant", requestID })
        : await Session.createNext({ kind: "assistant", directory: Instance.directory, signal: ctx.abort })
      return {
        title: "Session created",
        output: JSON.stringify({
          kind: "panel_response",
          session_id: session.id,
          message: `Session created: ${session.id}`,
          ...(localOnly(ctx)
            ? {
                local_action: {
                  type: "select_session",
                  sessionID: session.id,
                },
              }
            : {}),
        }),
        metadata: {},
      }
    }
    case "fork_session": {
      const target = await Session.getInProject({ sessionID: params.sessionID, projectID: Instance.project.id })
      assertPublicSessionOperationAuthority(target, "session.fork")
      const requestID = panelUIRequestContext(ctx)?.requestID
      let messageID = params.messageID
      if (params.sessionID === ctx.sessionID && params.throughMessageID === undefined && messageID === undefined) {
        const self = MessageStore.info({ sessionID: ctx.sessionID, messageID: ctx.messageID })
        if (self.role === "assistant" && self.time.completed === undefined) messageID = self.id
      }
      const session = await Session.fork({
        sessionID: params.sessionID,
        signal: ctx.abort,
        ...(requestID ? { requestID } : {}),
        ...(params.throughMessageID !== undefined ? { throughMessageID: params.throughMessageID } : {}),
        ...(messageID !== undefined ? { messageID } : {}),
        ...(params.isolation !== undefined ? { isolation: params.isolation } : {}),
        ...(params.title !== undefined ? { title: params.title } : {}),
      })
      return {
        title: "Session forked",
        output: JSON.stringify({
          kind: "panel_response",
          session_id: session.id,
          message: `Session forked: ${session.id}`,
          ...(localOnly(ctx)
            ? {
                local_action: {
                  type: "select_session",
                  sessionID: session.id,
                },
              }
            : {}),
        }),
        metadata: {},
      }
    }
    case "delete_session": {
      const deletionIdentity = await panelMutationIdentity(ctx, actor, "delete_session")
      let deletion = await EngineService.replaySessionDeletion(params.sessionID, {
        projectID: Instance.project.id,
        authority: { surface: "panel" },
      })
      if (!deletion) {
        const target = await Session.getInProject({ sessionID: params.sessionID, projectID: Instance.project.id })
        assertPublicSessionOperationAuthority(target, "session.delete")
        deletion = await EngineService.deleteSession(params.sessionID, {
          deleteTasks: true,
          cancellationOrigin: {
            ...deletionIdentity,
            source: "session.delete",
            surface,
            reason: "Session deletion requested",
          },
        })
      }
      const retained = deletion.sessionHistoryRetained
      const pendingRuntimeCleanup = deletion.status === "physically_deleted_with_residue"
      return {
        title: retained ? "Session retired" : pendingRuntimeCleanup ? "Session cleanup pending" : "Session deleted",
        output: JSON.stringify({
          kind: "panel_response",
          session_id: params.sessionID,
          deletion,
          message: retained
            ? `Session retired with immutable Session history and authorization audit: ${params.sessionID}`
            : pendingRuntimeCleanup
              ? `Session causal history deleted; authorization audit retained; conversation runtime cleanup remains pending for ${params.sessionID}`
              : `Session causal history and conversation runtime deleted; authorization audit retained: ${params.sessionID}`,
          ...(localOnly(ctx)
            ? {
                local_action: {
                  type: "invalidate_session",
                  sessionID: params.sessionID,
                },
              }
            : {}),
        }),
        metadata: {},
      }
    }
    case "update_goal":
      await EngineService.replaceGoalContract(params.goalID, {
        title: params.title,
        acceptance_specs: params.acceptance_specs as import("@/acceptance/types").AcceptanceSpec[],
      })
      return {
        title: "Goal updated",
        output: JSON.stringify({ kind: "panel_response", message: "Goal updated." }),
        metadata: {},
      }
    case "delete_goal":
      await EngineService.deleteGoal(params.goalID)
      return {
        title: "Goal deleted",
        output: JSON.stringify({ kind: "panel_response", message: "Goal deleted." }),
        metadata: {},
      }
  }
}
