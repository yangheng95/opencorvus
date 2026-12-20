import { type PanelInput } from "./schemas"
import { Tool } from "../tool"
import { type PanelActor } from "@/panel/capability"
import z from "zod"
import { ensureMissionSession, requireMissionSession } from "@/mission/session"
import { requirePanelInvocation } from "./identity"
import { requireMissionCurrentSettledChildObservations } from "./evidence"
import { resolveMissionArtifactReadAcceptancesBeforeCompletion } from "@/agent/artifact-read-facts"
import {
  MissionBlockReceipt,
  MissionBlockTaskReview,
  MissionCompletionReceipt,
  MissionCompletionTaskAcceptance,
} from "@/mission/completion"
import { Session } from "@/session"
import { isRightSidebarConversationSession, rightSidebarConversationExperience } from "@/chat/session"
import { handoffFiles, requestConversationHandoff, handoffState } from "./handoff"
import { panelCreationTargetID } from "@/engine/panel-creation-fact"
import { panelCreationMetadata, initialForwardedConversationOverlay, assertPanelCreationMetadata } from "./creation"
import { EffectiveConfig } from "@/config/effective"
import { resolveMissionLaunchExpertSquadIDs } from "@/mission/expert-squad-authority"
import { resolveConfiguredModelRef } from "@/agent/model"
import { attachMissionCaller, publishMissionHandoff } from "@/mission/caller-receipt"
import {
  missionOperatorAttachmentInputs,
  missionOperatorWakeReason,
  openMissionExecutionWithWake,
} from "@/mission/execution-closure"
import { SessionWake } from "@/session/wake"

export async function handleMission(
  params: Extract<PanelInput, { action: "complete_mission" | "block_mission" | "wake_mission" }>,
  ctx: Tool.Context,
  actor: PanelActor,
) {
  switch (params.action) {
    case "complete_mission": {
      if (actor !== "mission") {
        throw new Error(`panel.complete_mission is only available to a real Mission.`)
      }
      const mission = await requireMissionSession(ctx.sessionID)
      const { toolIdentity: identity } = await requirePanelInvocation(ctx, "complete_mission")
      const currentObservationByTaskID = requireMissionCurrentSettledChildObservations({
        mission,
        taskIDs: params.task_acceptances.map((acceptance) => acceptance.task_id),
        operation: "complete_mission",
      })
      const resolvedAcceptances = resolveMissionArtifactReadAcceptancesBeforeCompletion({
        sessionID: ctx.sessionID,
        assistantMessageID: ctx.messageID,
        toolPartID: identity.toolPartID,
        acceptances: params.task_acceptances.map((acceptance) => ({
          taskID: acceptance.task_id,
          taskObservation: currentObservationByTaskID.get(acceptance.task_id)!,
          references: acceptance.evidence_read_refs,
        })),
      })
      const resolvedByTaskID = new Map(
        resolvedAcceptances.map((acceptance) => [acceptance.taskID, acceptance.evidenceLocators]),
      )
      const authoritativeAcceptances: Array<z.infer<typeof MissionCompletionTaskAcceptance>> =
        params.task_acceptances.map((acceptance) => ({
          task_id: acceptance.task_id,
          evidence_locators: resolvedByTaskID.get(acceptance.task_id)!,
          task_observation: currentObservationByTaskID.get(acceptance.task_id)!,
        }))
      return {
        title: "Mission completed",
        output: JSON.stringify(
          MissionCompletionReceipt.parse({
            kind: "mission_completed",
            mission_id: mission.missionID,
            mission_session_id: mission.id,
            summary: params.summary,
            task_acceptances: authoritativeAcceptances,
            assistant_message_id: identity.messageID,
            tool_call_id: identity.toolCallID,
            tool_part_id: identity.toolPartID,
            time_recorded: Date.now(),
          }),
        ),
        metadata: { truncated: false },
      }
    }
    case "block_mission": {
      if (actor !== "mission") {
        throw new Error("panel.block_mission is only available to a real Mission")
      }
      const mission = await requireMissionSession(ctx.sessionID)
      const { toolIdentity: identity } = await requirePanelInvocation(ctx, "block_mission")
      const currentObservationByTaskID = requireMissionCurrentSettledChildObservations({
        mission,
        taskIDs: params.task_reviews.map((review) => review.task_id),
        operation: "block_mission",
      })
      const resolvedReviews = resolveMissionArtifactReadAcceptancesBeforeCompletion({
        sessionID: ctx.sessionID,
        assistantMessageID: ctx.messageID,
        toolPartID: identity.toolPartID,
        acceptances: params.task_reviews.map((review) => ({
          taskID: review.task_id,
          taskObservation: currentObservationByTaskID.get(review.task_id)!,
          references: review.evidence_read_refs,
        })),
      })
      const resolvedByTaskID = new Map(resolvedReviews.map((review) => [review.taskID, review.evidenceLocators]))
      const taskReviews: Array<z.infer<typeof MissionBlockTaskReview>> = params.task_reviews.map((review) => ({
        task_id: review.task_id,
        evidence_locators: resolvedByTaskID.get(review.task_id)!,
        task_observation: currentObservationByTaskID.get(review.task_id)!,
      }))
      return {
        title: "Mission blocked",
        output: JSON.stringify(
          MissionBlockReceipt.parse({
            kind: "mission_blocked",
            mission_id: mission.missionID,
            mission_session_id: mission.id,
            summary: params.summary,
            unresolved_criteria: params.unresolved_criteria,
            task_reviews: taskReviews,
            assistant_message_id: identity.messageID,
            tool_call_id: identity.toolCallID,
            tool_part_id: identity.toolPartID,
            time_recorded: Date.now(),
          }),
        ),
        metadata: { truncated: false },
      }
    }

    case "wake_mission": {
      if (actor !== "right_sidebar_conversation") {
        throw new Error(`panel.wake_mission is only permitted for a right-sidebar conversation.`)
      }
      const callerSession = await Session.get(ctx.sessionID)
      if (!isRightSidebarConversationSession(callerSession)) {
        throw new Error(`panel.wake_mission requires a right-sidebar conversation: ${ctx.sessionID}`)
      }
      const { toolIdentity, callerMessageID } = await requirePanelInvocation(ctx, "wake_mission")
      const callerFileParts = await handoffFiles({ callerSession, callerMessageID })
      const decision = await requestConversationHandoff(ctx, "Mission", params.reason)
      if (decision) return decision
      const missionID = panelCreationTargetID("wake_mission", toolIdentity.toolPartID)
      const creationMetadata = panelCreationMetadata({
        operation: "wake_mission",
        toolIdentity,
        params,
        callerUserMessageID: callerMessageID,
      })
      const capabilityProjectDirectory = await EffectiveConfig.capabilityProjectDirectory({
        sessionID: callerSession.id,
      })
      const heldExpertSquadIDs = await resolveMissionLaunchExpertSquadIDs({
        projectDirectory: capabilityProjectDirectory,
        productPillar: rightSidebarConversationExperience(callerSession) === "work" ? "work" : "code",
      })
      // The title and model overlay are resolved BEFORE the Session exists
      // and commit in its insert, so a Mission Session is never published
      // carrying the base model with its real one still unwritten.
      const callerModel = await resolveConfiguredModelRef({ sessionID: callerSession.id })
      const intendedModel = `${callerModel.providerID}/${callerModel.modelID}`
      const intendedOverlay = await initialForwardedConversationOverlay(intendedModel)
      const missionSession = await ensureMissionSession({
        missionID,
        defaultCwd: callerSession.directory,
        productPillar: rightSidebarConversationExperience(callerSession) === "work" ? "work" : "code",
        heldExpertSquadIDs,
        initialTitle: params.title,
        initialConfigOverlay: intendedOverlay,
        creationMetadata,
      })
      assertPanelCreationMetadata(missionSession, creationMetadata.panelCreation)
      if (params.title && missionSession.title !== params.title) {
        await Session.setTitle({ sessionID: missionSession.id, title: params.title })
      }
      const attachedMissionSession = await attachMissionCaller({
        missionSessionID: missionSession.id,
        callerSession,
        callerMessageID,
      })
      await openMissionExecutionWithWake({
        missionID,
        sessionID: missionSession.id,
        source: "mission.wake",
        requestID: toolIdentity.toolPartID,
        acceptedInput: {
          text: params.request,
          model: intendedModel,
          attachments: missionOperatorAttachmentInputs(callerFileParts),
          configPatch: intendedOverlay,
          context: {
            surface: "panel.wake_mission",
            callerSessionID: callerSession.id,
            callerMessageID,
            title: params.title ?? null,
            productPillar: rightSidebarConversationExperience(callerSession) === "work" ? "work" : "code",
            heldExpertSquadIDs,
          },
        },
        wake: (admission) =>
          (handoffState.missionWakeForTest ?? SessionWake.wakeWithReceipt)({
            sessionID: missionSession.id,
            messageID: admission.messageID,
            textPartID: admission.textPartID,
            controlID: admission.controlID,
            prompt: params.request,
            author: ctx.agent,
            agent: "mission",
            model: callerModel,
            surface: "panel",
            parts: callerFileParts,
            reason: missionOperatorWakeReason(admission, missionID),
            commitBundle: admission.commitBundle,
            preflightBundle: admission.preflightBundle,
            ownerPreflight: admission.ownerPreflight,
            ownerLifecycle: admission.ownerLifecycle,
          }),
      })
      await publishMissionHandoff(attachedMissionSession)
      return {
        title: "Mission started",
        output: JSON.stringify({
          kind: "mission_wake",
          mission_id: missionID,
          session_id: missionSession.id,
          message: `Mission accepted: \`${missionID}\``,
        }),
        metadata: {},
      }
    }
  }
}
