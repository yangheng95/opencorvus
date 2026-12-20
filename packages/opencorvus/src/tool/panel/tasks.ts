import { type PanelInput } from "./schemas"
import { Tool } from "../tool"
import { PanelSurface, type PanelActor } from "@/panel/capability"
import z from "zod"
import { panelUIRequestContext, controlContext } from "./context"
import { callerUserAttachmentRefs, resolveCreateTaskChannelBinding } from "./bindings"
import { requireMissionTaskSemanticTitle } from "./creation"
import { resolvePanelTaskCreator } from "./access"
import { resolveConfiguredModelRef } from "@/agent/model"
import {
  RIGHT_SIDEBAR_CONVERSATION_SOURCE,
  rightSidebarConversationExperience,
  setRightSidebarConversationSelectedTask,
} from "@/chat/session"
import { requireMissionSession } from "@/mission/session"
import { Session } from "@/session"
import { EngineService } from "@/task-api"
import { requirePanelInvocation, panelMutationIdentity } from "./identity"
import {
  reviewedSettledTaskObservationBeforePanelAction,
  reviewedTaskArtifactObservationBeforePanelAction,
} from "@/agent/task-review-facts"
import { readTaskAcceptanceLedgerArtifact } from "@/mission/acceptance-ledger"
import { resolvePanelArtifactReadReferencesBeforeAction } from "@/agent/artifact-read-facts"
import {
  acceptanceGapEvidenceLocators,
  acceptanceGapReadReferences,
  materializeMissionAcceptanceGap,
} from "@/mission/acceptance-gap"

export async function handleTasks(
  params: Extract<
    PanelInput,
    {
      action:
        | "create_task"
        | "send_task_message"
        | "extend_task_acceptance"
        | "resume_task"
        | "respond_interaction"
        | "cancel_task"
        | "update_checks"
    }
  >,
  ctx: Tool.Context,
  actor: PanelActor,
  surface: z.infer<typeof PanelSurface>,
) {
  switch (params.action) {
    case "create_task": {
      if (params.allow_create === false) {
        return {
          title: "Ignored",
          output: "No task is bound to this thread.",
          metadata: {},
        }
      }
      const panelUIRequest = panelUIRequestContext(ctx)
      const attachments = panelUIRequest ? [] : await callerUserAttachmentRefs(ctx)
      if (actor === "mission") {
        requireMissionTaskSemanticTitle(params.title)
      }
      if (params.artifact_sources && params.artifact_sources.length > 0 && actor !== "mission") {
        throw new Error("panel.create_task artifact_sources is only available to a real Mission")
      }
      const taskCreator = await resolvePanelTaskCreator(actor, ctx)
      const taskChannelBinding = resolveCreateTaskChannelBinding(params, ctx)
      const callerModel = panelUIRequest
        ? params.model
        : (params.model ?? (await resolveConfiguredModelRef({ sessionID: ctx.sessionID })))
      const source = panelUIRequest
        ? params.source
        : actor === "mission"
          ? "mission"
          : actor === "right_sidebar_conversation"
            ? RIGHT_SIDEBAR_CONVERSATION_SOURCE
            : (params.source ??
              (actor === "control_agent" ? controlContext(ctx).source : ctx.extra?.source) ??
              (taskChannelBinding ? `channel:${taskChannelBinding.platform}` : "panel"))
      const productPillar = panelUIRequest
        ? params.productPillar
        : actor === "mission"
          ? (await requireMissionSession(ctx.sessionID)).productPillar
          : actor === "right_sidebar_conversation"
            ? rightSidebarConversationExperience(await Session.get(ctx.sessionID)) === "work"
              ? "work"
              : "code"
            : params.productPillar
      if (!productPillar) {
        throw new Error("panel.create_task requires a product pillar for direct Task creation.")
      }
      if (panelUIRequest && params.request_id !== undefined && params.request_id !== panelUIRequest.requestID) {
        throw new Error("panel.create_task request_id conflicts with the server-owned Panel UI request identity.")
      }
      const taskID = await EngineService.createTask(
        {
          requestID: panelUIRequest
            ? panelUIRequest.requestID
            : (params.request_id ?? (actor === "control_agent" ? controlContext(ctx).requestID : ctx.extra?.requestID)),
          artifactSources: params.artifact_sources,
          directory: params.directory,
          title: params.title,
          request: params.request,
          productPillar,
          ...(callerModel
            ? {
                model:
                  typeof callerModel === "string" ? callerModel : `${callerModel.providerID}/${callerModel.modelID}`,
              }
            : {}),
          promptProfile: params.promptProfile,
          expectedPackageDigest: params.expectedPackageDigest,
          checks: params.checks,
          source,
          ...(taskChannelBinding ? { channelBinding: taskChannelBinding } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          metadata: params.metadata,
        },
        taskCreator,
      )
      if (actor === "right_sidebar_conversation") {
        const callerSession = await Session.get(ctx.sessionID)
        await setRightSidebarConversationSelectedTask({ session: callerSession, taskID })
      }
      return {
        title: "Task created",
        output: JSON.stringify({
          kind: "created",
          task_id: taskID,
          artifact_import_mappings: EngineService.getCrossTaskArtifactImportMappings(taskID),
          message: `Task accepted: \`${taskID}\``,
        }),
        metadata: {},
      }
    }

    case "send_task_message": {
      const panelUIRequest = panelUIRequestContext(ctx)
      const persistedAttachments = panelUIRequest ? [] : await callerUserAttachmentRefs(ctx)
      const requestID = panelUIRequest
        ? panelUIRequest.requestID
        : (await requirePanelInvocation(ctx, "send_task_message")).toolIdentity.toolPartID
      const result = await EngineService.handleTaskMessage(params.taskID, {
        requestID,
        text: params.text,
        source: panelUIRequest
          ? params.source
          : actor === "mission"
            ? "mission"
            : actor === "right_sidebar_conversation"
              ? RIGHT_SIDEBAR_CONVERSATION_SOURCE
              : (params.source ??
                (actor === "control_agent" ? controlContext(ctx).source : ctx.extra?.source) ??
                "panel"),
        user_id: params.user_id,
        model: params.model,
        ...(persistedAttachments.length > 0 ? { attachments: persistedAttachments } : {}),
      })
      return {
        title: "Task message",
        output: JSON.stringify({ kind: "message", task_id: params.taskID, message: result.message }),
        metadata: {},
      }
    }
    case "extend_task_acceptance":
    case "resume_task": {
      if (actor !== "mission") {
        throw new Error(`panel.${params.action} is only available to a real Mission.`)
      }
      const mission = await requireMissionSession(ctx.sessionID)
      const { toolIdentity: identity } = await requirePanelInvocation(ctx, params.action)
      const observation = reviewedTaskArtifactObservationBeforePanelAction({
        sessionID: ctx.sessionID,
        assistantMessageID: ctx.messageID,
        toolPartID: identity.toolPartID,
        taskID: params.taskID,
      })
      const extension = params.action === "extend_task_acceptance"
      const baseLedgerID = params.acceptance_gap.current_ledger_revision_artifact_id
      if (extension && (observation.task_observation.settled || !baseLedgerID))
        throw new Error("An acceptance extension requires a running Task repair wave and its exact current ledger.")
      const reviewedTaskObservation = extension
        ? readTaskAcceptanceLedgerArtifact(params.taskID, baseLedgerID!).revision.gap.reviewed_task_observation
        : reviewedSettledTaskObservationBeforePanelAction({
            sessionID: ctx.sessionID,
            assistantMessageID: ctx.messageID,
            toolPartID: identity.toolPartID,
            taskID: params.taskID,
          })
      const evidenceByReadReference = resolvePanelArtifactReadReferencesBeforeAction({
        sessionID: ctx.sessionID,
        assistantMessageID: identity.messageID,
        toolPartID: identity.toolPartID,
        taskID: params.taskID,
        observation,
        references: acceptanceGapReadReferences(params.acceptance_gap),
      })
      const acceptanceGap = materializeMissionAcceptanceGap({
        gap: params.acceptance_gap,
        reviewedTaskObservation,
        evidenceByReadReference,
      })
      const evidenceLocators = acceptanceGapEvidenceLocators(acceptanceGap)
      const shared = {
        taskID: params.taskID,
        importer: {
          missionID: mission.missionID,
          sessionID: mission.id,
          messageID: identity.messageID,
          toolCallID: identity.toolCallID,
        },
        reviewedTaskObservation,
        expectedAcceptanceLedgerArtifactID: params.acceptance_gap.current_ledger_revision_artifact_id,
        acceptanceGap,
        completeEvidenceLocators: evidenceLocators,
        toolPartID: identity.toolPartID,
      }
      const result = extension
        ? await EngineService.extendMissionTaskAcceptance({
            ...shared,
            expectedAcceptanceLedgerArtifactID: baseLedgerID!,
            observedTaskAnchor: observation.task_observation,
          })
        : await EngineService.resumeMissionTask({ ...shared, artifactSources: params.artifact_sources })
      return {
        title: result.kind === "accepted" ? "Task acceptance extension request" : "Task resumed",
        output: JSON.stringify(result),
        metadata: { truncated: false },
      }
    }
    case "respond_interaction": {
      const response = params.response
      const result =
        response.kind === "reject"
          ? await EngineService.rejectInteraction(params.interactionID, {
              message: response.message,
              autoReply: false,
            })
          : await EngineService.replyInteraction(
              params.interactionID,
              response.kind === "answer"
                ? { message: response.message, autoReply: false }
                : { decision: response.kind, autoReply: false },
            )
      const rejected = response.kind === "reject"
      return {
        title: rejected ? "Interaction rejected" : "Interaction replied",
        output: JSON.stringify({
          kind: "interaction",
          task_id: result.taskID,
          interaction_id: result.id,
          message: rejected ? "Interaction rejected." : "Interaction answered.",
        }),
        metadata: {},
      }
    }
    case "cancel_task":
      const cancellationIdentity = await panelMutationIdentity(ctx, actor, "cancel_task")
      await EngineService.cancelTask(params.taskID, {
        origin: {
          ...cancellationIdentity,
          source: "panel.cancel_task",
          surface,
          reason: params.reason,
        },
      })
      return {
        title: "Task cancelled",
        output: JSON.stringify({ kind: "message", task_id: params.taskID, message: "Task cancelled." }),
        metadata: {},
      }
    case "update_checks":
      await EngineService.updateTaskChecks(params.taskID, { checks: params.checks })
      return {
        title: "Checks updated",
        output: JSON.stringify({ kind: "message", task_id: params.taskID, message: "Task checks updated." }),
        metadata: {},
      }
  }
}
