import { Session } from "@/session"
import { Message } from "@/session/message"
import { PanelCreationFact, panelCreationTargetID } from "@/engine/panel-creation-fact"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { panelLeafToolID } from "@/panel/action-ids"
import z from "zod"
import { taskIDForCreatorToolPart } from "@/engine/task-creation-contract"
import { TaskCreationAcceptedTargetUnavailableError } from "@/engine/task-project-error"
import { EngineService } from "@/task-api"
import { Database, and, eq, sql } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { Instance } from "@/project/instance"
import { frozenPanelTargetModel } from "./creation"
import { handoffFiles, wakePanelWork } from "./handoff"
import { attachMissionCaller, publishMissionHandoff } from "@/mission/caller-receipt"
import {
  missionOperatorAttachmentInputs,
  missionOperatorWakeReason,
  openMissionExecutionWithWake,
} from "@/mission/execution-closure"
import { missionProductPillar, missionVisibleExpertSquadIDs } from "@/mission/session"
import { SessionWake } from "@/session/wake"

type RecoveredPanelCreationResult = {
  title: string
  output: string
  metadata: Record<string, unknown>
}

function recoveredUnavailablePanelCreationResult(input: {
  operation: "create_task" | "wake_mission" | "wake_work"
  targetID: string
}): RecoveredPanelCreationResult {
  return {
    title: "Accepted target unavailable",
    output: JSON.stringify({
      kind: "accepted_target_unavailable",
      operation: input.operation,
      target_id: input.targetID,
      message: `The accepted ${input.operation} target ${input.targetID} is no longer available.`,
    }),
    metadata: { truncated: false },
  }
}

function recoveredPanelCreationMetadata(input: {
  session: Session.Info
  operation: "wake_mission" | "wake_work"
  messageID: string
  part: Message.ToolPart
  params: unknown
}) {
  const raw = (input.session.metadata as { panelCreation?: unknown } | undefined)?.panelCreation
  const parsed = PanelCreationFact.safeParse(raw)
  if (!parsed.success) throw new Error(`Session ${input.session.id} has an invalid persisted panel creation fact`)
  const value = parsed.data
  if (
    value.operation !== input.operation ||
    value.tool_part_id !== input.part.id ||
    value.tool_call_id !== input.part.callID ||
    value.message_id !== input.messageID ||
    value.target_id !== panelCreationTargetID(input.operation, input.part.id) ||
    canonicalJSONValue(value.input, `Session ${input.session.id} persisted panel input`) !==
      canonicalJSONValue(input.params, `Session ${input.session.id} recovered panel input`)
  ) {
    throw new Error(`Session ${input.session.id} conflicts with persisted panel Tool occurrence ${input.part.id}`)
  }
  return value
}

/** Recover only creation effects whose durable target was already accepted.
 * A pre-target interruption has no aggregate to replay and remains an ordinary
 * interrupted Tool. A post-target interruption completes the exact same wake,
 * caller receipt and visible Tool outcome. */
export async function recoverPanelCreationToolPart(input: {
  sessionID: string
  messageID: string
  agent: string
  part: Message.ToolPart
}): Promise<RecoveredPanelCreationResult | undefined> {
  const operation =
    input.part.tool === panelLeafToolID("create_task")
      ? "create_task"
      : input.part.tool === panelLeafToolID("wake_mission")
        ? "wake_mission"
        : input.part.tool === panelLeafToolID("wake_work")
          ? "wake_work"
          : undefined
  if (!operation) return undefined
  const params = z.record(z.string(), z.unknown()).parse(input.part.state.input)
  if (Object.hasOwn(params, "action")) {
    throw new Error(`Recovered ${input.part.tool} input must not repeat its Tool action`)
  }
  if (operation === "create_task") {
    let taskID: string | undefined
    try {
      taskID = taskIDForCreatorToolPart(input.part.id)
    } catch (error) {
      if (!TaskCreationAcceptedTargetUnavailableError.isInstance(error)) throw error
      return recoveredUnavailablePanelCreationResult({
        operation: "create_task",
        targetID: error.data.taskID,
      })
    }
    if (!taskID) return undefined
    return {
      title: "Task created",
      output: JSON.stringify({
        kind: "created",
        task_id: taskID,
        artifact_import_mappings: EngineService.getCrossTaskArtifactImportMappings(taskID),
        message: `Task accepted: \`${taskID}\``,
      }),
      metadata: { truncated: false },
    }
  }
  const callerSession = await Session.get(input.sessionID)
  const request = typeof params.request === "string" ? params.request : undefined
  if (!request) throw new Error(`Recovered panel.${operation} has no persisted request text`)

  if (operation === "wake_mission") {
    const missionID = panelCreationTargetID("wake_mission", input.part.id)
    const target = Database.use((db) => {
      const row = db
        .select()
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.project_id, Instance.project.id),
            sql`json_type(${SessionTable.metadata}, '$.panelCreation') IS NOT NULL`,
            sql`json_extract(${SessionTable.metadata}, '$.panelCreation.tool_part_id') = ${input.part.id}`,
          ),
        )
        .get()
      return row ? { session: Session.fromRow(row), deleted: Session.deletedInTransaction(db, row.id) } : undefined
    })
    if (!target) return undefined
    const missionSession = target.session
    const creation = recoveredPanelCreationMetadata({
      session: missionSession,
      operation: "wake_mission",
      messageID: input.messageID,
      part: input.part,
      params,
    })
    if (target.deleted) {
      return recoveredUnavailablePanelCreationResult({ operation: "wake_mission", targetID: missionSession.id })
    }
    const frozenTarget = frozenPanelTargetModel(missionSession)
    const callerFileParts = await handoffFiles({
      callerSession,
      callerMessageID: creation.caller_user_message_id,
    })
    const attached = await attachMissionCaller({
      missionSessionID: missionSession.id,
      callerSession,
      callerMessageID: creation.caller_user_message_id,
    })
    await openMissionExecutionWithWake({
      missionID,
      sessionID: missionSession.id,
      source: "mission.wake",
      requestID: input.part.id,
      acceptedInput: {
        text: request,
        model: frozenTarget.modelID,
        attachments: missionOperatorAttachmentInputs(callerFileParts),
        configPatch: frozenTarget.overlay,
        context: {
          surface: "panel.wake_mission",
          callerSessionID: callerSession.id,
          callerMessageID: creation.caller_user_message_id,
          title: typeof params.title === "string" ? params.title : null,
          productPillar: missionProductPillar(missionSession),
          heldExpertSquadIDs: missionVisibleExpertSquadIDs(missionSession),
        },
      },
      wake: (admission) =>
        SessionWake.wakeWithReceipt({
          sessionID: missionSession.id,
          messageID: admission.messageID,
          textPartID: admission.textPartID,
          controlID: admission.controlID,
          prompt: request,
          author: input.agent,
          agent: "mission",
          model: frozenTarget.model,
          surface: "panel",
          parts: callerFileParts,
          reason: missionOperatorWakeReason(admission, missionID),
          commitBundle: admission.commitBundle,
          preflightBundle: admission.preflightBundle,
          ownerPreflight: admission.ownerPreflight,
          ownerLifecycle: admission.ownerLifecycle,
        }),
    })
    await publishMissionHandoff(attached)
    return {
      title: "Mission started",
      output: JSON.stringify({
        kind: "mission_wake",
        mission_id: missionID,
        session_id: missionSession.id,
        message: `Mission accepted: \`${missionID}\``,
      }),
      metadata: { truncated: false },
    }
  }

  const workSessionID = panelCreationTargetID("wake_work", input.part.id)
  const target = Database.use((db) => {
    const row = db
      .select()
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.id, workSessionID),
          eq(SessionTable.project_id, Instance.project.id),
          sql`json_type(${SessionTable.metadata}, '$.panelCreation') IS NOT NULL`,
          sql`json_extract(${SessionTable.metadata}, '$.panelCreation.tool_part_id') = ${input.part.id}`,
        ),
      )
      .get()
    return row ? { session: Session.fromRow(row), deleted: Session.deletedInTransaction(db, row.id) } : undefined
  })
  if (!target) return undefined
  const workSession = target.session
  const creation = recoveredPanelCreationMetadata({
    session: workSession,
    operation: "wake_work",
    messageID: input.messageID,
    part: input.part,
    params,
  })
  if (target.deleted) {
    return recoveredUnavailablePanelCreationResult({ operation: "wake_work", targetID: workSession.id })
  }
  return wakePanelWork({
    callerSession,
    creation,
    prompt: request,
    author: input.agent,
    files: await handoffFiles({ callerSession, callerMessageID: creation.caller_user_message_id }),
  })
}
