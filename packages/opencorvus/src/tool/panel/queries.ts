import { NotFoundError } from "@/storage/db"
import { type PanelInput } from "./schemas"
import { Tool } from "../tool"
import { type PanelActor } from "@/panel/capability"
import { Session } from "@/session"
import { missionProductPillar, missionVisibleExpertSquadIDs, requireMissionSession } from "@/mission/session"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { MulticaExpertSquadImport } from "@/expert-squad/multica-import"
import { Instance } from "@/project/instance"
import { TaskArtifactObservationFields, type TaskArtifactObservation } from "@/engine/task-observation-schema"
import { EngineService } from "@/task-api"
import { panelUIRequestContext } from "./context"
import { assertCurrentTaskArtifactObservation, currentTaskArtifactObservation } from "@/engine/task-observation"
import { reviewedTaskArtifactObservationBeforePanelAction } from "@/agent/task-review-facts"
import { requirePanelInvocation } from "./identity"
import {
  resolvePanelArtifactLocatorReferenceBeforeRead,
  requirePanelArtifactContinuationBeforeQuery,
} from "@/agent/artifact-read-facts"
import { artifactReadBatch, artifactSearchBatch, resolveArtifactBatchReads } from "../artifact-batch"
import { panelTaskArtifactPage, panelStructuredOutput, panelQueryTaskRow } from "./views"
import {
  ArtifactSchemaLimits,
  ArtifactReadReferenceChunkSchema,
  mintArtifactReadReference,
} from "@opencorvus-ai/plugin/artifact-catalog"
import z from "zod"
import { Buffer } from "node:buffer"
import { projectAgentMessageEvidence } from "@/tool/read-agent-message"
import { PANEL_TASK_MESSAGE_BATCH_MAX_BYTES, PANEL_TASK_MESSAGE_BATCH_MAX_PARTS } from "./limits"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { MessageStore } from "@/session/message-store"
import { UTF8ChunkBudgetError, utf8Chunk } from "@/artifact-catalog"
import { createHash } from "node:crypto"
import { listMissionTaskPage } from "@/engine/store"
import { PanelQueryTaskListRow, PanelQueryTaskOutput } from "@/panel/task-query"

export async function handleQueries(
  params: Extract<
    PanelInput,
    {
      action:
        | "expert_squad_inspect"
        | "multica_catalog"
        | "query_task_artifacts"
        | "read_task_artifact"
        | "read_task_dispatch_evidence"
        | "read_task_message"
        | "query_task"
    }
  >,
  ctx: Tool.Context,
  actor: PanelActor,
) {
  switch (params.action) {
    case "expert_squad_inspect": {
      let heldExpertSquadIDs: string[] | undefined
      let productPillar: "code" | "work" | undefined
      if (actor === "mission") {
        const missionSession = await Session.get(ctx.sessionID)
        heldExpertSquadIDs = missionVisibleExpertSquadIDs(missionSession)
        productPillar = missionProductPillar(missionSession)
        if (!heldExpertSquadIDs.includes(params.id))
          throw new Error(`Mission does not hold Expert Squad ${JSON.stringify(params.id)}.`)
      }
      const projectDirectory = await EffectiveConfig.capabilityProjectDirectory({ sessionID: ctx.sessionID })
      const candidate = productPillar
        ? (
            await PromptProfileResolver.recommendationCatalog({
              projectDirectory,
              productPillar,
              restrictToExpertSquadIDs: [params.id],
            })
          )[0]
        : (await PromptProfileResolver.catalogIndexSnapshot(projectDirectory)).entries.find(
            (entry) => entry.id === params.id,
          )
      const squad = candidate
        ? await PromptProfileResolver.catalogInspection({
            projectDirectory,
            id: candidate.id,
            workflowCursor: params.workflowCursor,
            agentCursor: params.agentCursor,
          })
        : undefined
      if (!squad) throw new NotFoundError({ message: `Expert squad not found: ${params.id}` })
      return {
        title: "Expert Squad",
        output: JSON.stringify({ squad }),
        metadata: {},
      }
    }
    case "multica_catalog": {
      const squads = await MulticaExpertSquadImport.catalog({ projectDirectory: Instance.project.worktree })
      return {
        title: "Multica Squads",
        output: JSON.stringify({ squads }),
        metadata: {},
      }
    }
    case "query_task_artifacts": {
      const mission = actor === "mission" ? await requireMissionSession(ctx.sessionID) : undefined
      const references = new Map<string, TaskArtifactObservation>()
      for (const query of params.queries) {
        const { taskID } = query
        if (mission) {
          EngineService.requireMissionArtifactInspectionSource(taskID, {
            missionID: mission.missionID,
            sessionID: mission.id,
          })
        }
        const observation = panelUIRequestContext(ctx)
          ? currentTaskArtifactObservation(taskID)
          : reviewedTaskArtifactObservationBeforePanelAction({
              sessionID: ctx.sessionID,
              assistantMessageID: ctx.messageID,
              toolPartID: (await requirePanelInvocation(ctx, "query_task_artifacts")).toolIdentity.toolPartID,
              taskID,
            })
        references.set(taskID, observation)
        if (query.cursor && !panelUIRequestContext(ctx)) {
          requirePanelArtifactContinuationBeforeQuery({
            sessionID: ctx.sessionID,
            assistantMessageID: ctx.messageID,
            toolPartID: (await requirePanelInvocation(ctx, "query_task_artifacts")).toolIdentity.toolPartID,
            taskID,
            observation,
            cursor: query.cursor,
            pageNumber: query.page_number,
          })
        }
      }
      const queryCatalog = EngineService.createArtifactCatalogSearchBatch()
      const result = await artifactSearchBatch(
        params.queries,
        async ({ taskID, ...search }, maxOutputBytes) => ({
          output: await panelTaskArtifactPage(
            queryCatalog,
            taskID,
            {
              ...search,
              observation: references.get(taskID)!,
            },
            maxOutputBytes,
          ),
        }),
        (_query, page) =>
          page.next_page_number ? { page_number: page.next_page_number, cursor: page.next_cursor } : undefined,
      )
      for (const [taskID, reference] of references) {
        assertCurrentTaskArtifactObservation(taskID, reference, "Artifact query batch")
      }
      return result
    }
    case "read_task_artifact": {
      if (actor !== "mission") {
        throw new Error(`panel.read_task_artifact is only available to a real Mission.`)
      }
      const mission = await requireMissionSession(ctx.sessionID)
      const toolPartID = (await requirePanelInvocation(ctx, "read_task_artifact")).toolIdentity.toolPartID
      const references = new Map(
        params.reads.map((transport) => {
          EngineService.requireMissionArtifactInspectionSource(transport.taskID, {
            missionID: mission.missionID,
            sessionID: mission.id,
          })
          const resolved = resolvePanelArtifactLocatorReferenceBeforeRead({
            sessionID: ctx.sessionID,
            assistantMessageID: ctx.messageID,
            toolPartID,
            taskID: transport.taskID,
            reference: transport.artifact_locator_ref,
          })
          return [transport.artifact_locator_ref, resolved] as const
        }),
      )
      const reads = resolveArtifactBatchReads(params.reads, (reference) => references.get(reference)!.locator)
      const batch = await artifactReadBatch(params.reads, async (transport, index) => {
        const { taskID } = transport
        const resolvedReference = references.get(transport.artifact_locator_ref)!
        assertCurrentTaskArtifactObservation(taskID, resolvedReference.observation, "panel.read_task_artifact")
        const result = await EngineService.readMissionTaskArtifact({
          taskID,
          importer: { missionID: mission.missionID, sessionID: mission.id },
          read: { ...reads[index]!, max_bytes: transport.max_bytes },
        })
        const settledReference = assertCurrentTaskArtifactObservation(
          taskID,
          resolvedReference.observation,
          "panel.read_task_artifact",
        )
        const transportChunk = ArtifactReadReferenceChunkSchema.extend({
          taskID: z.string().min(1),
          ...TaskArtifactObservationFields,
        }).parse({
          ...result.chunk,
          taskID,
          ...settledReference,
          artifact_transport_version: 2,
          artifact_locator_ref: transport.artifact_locator_ref,
          artifact_read_ref: mintArtifactReadReference(),
        })
        return {
          title: "Task Artifact",
          output: JSON.stringify(transportChunk),
          metadata: { truncated: false },
          ...(result.attachment
            ? {
                attachments: [
                  {
                    type: "file" as const,
                    mime: result.chunk.media_type,
                    filename: result.attachment.filename,
                    url: `data:${result.chunk.media_type};base64,${Buffer.from(result.attachment.bytes).toString("base64")}`,
                  },
                ],
              }
            : {}),
        }
      })
      for (const transport of params.reads) {
        assertCurrentTaskArtifactObservation(
          transport.taskID,
          references.get(transport.artifact_locator_ref)!.observation,
          "Artifact read batch",
        )
      }
      return batch
    }
    case "read_task_dispatch_evidence": {
      if (actor !== "mission") {
        throw new Error("panel.read_task_dispatch_evidence is only available to a real Mission")
      }
      const mission = await requireMissionSession(ctx.sessionID)
      const { taskID, action: _action, ...request } = params
      EngineService.requireMissionArtifactSource(taskID, {
        missionID: mission.missionID,
        sessionID: mission.id,
      })
      const reviewedObservation = reviewedTaskArtifactObservationBeforePanelAction({
        sessionID: ctx.sessionID,
        assistantMessageID: ctx.messageID,
        toolPartID: (await requirePanelInvocation(ctx, "read_task_dispatch_evidence")).toolIdentity.toolPartID,
        taskID,
      })
      assertCurrentTaskArtifactObservation(taskID, reviewedObservation, "panel.read_task_dispatch_evidence")
      const evidence = await projectAgentMessageEvidence(taskID, request)
      const settledObservation = assertCurrentTaskArtifactObservation(
        taskID,
        reviewedObservation,
        "panel.read_task_dispatch_evidence",
      )
      return {
        title: "Task dispatch evidence",
        output: JSON.stringify({
          taskID,
          task_observation: settledObservation.task_observation,
          ...evidence,
        }),
        metadata: { truncated: false },
      }
    }
    case "read_task_message": {
      if (actor !== "mission") {
        throw new Error(`panel.read_task_message is only available to a real Mission.`)
      }
      const mission = await requireMissionSession(ctx.sessionID)
      const { taskID, messages, max_bytes: maxBytes = PANEL_TASK_MESSAGE_BATCH_MAX_BYTES } = params
      const messageKeys = messages.map((item) => `${item.sessionID}\u0000${item.messageID}`)
      if (new Set(messageKeys).size !== messageKeys.length) {
        throw new Error("panel.read_task_message requires each exact Message identity once")
      }
      EngineService.requireMissionArtifactSource(taskID, {
        missionID: mission.missionID,
        sessionID: mission.id,
      })
      const reviewedObservation = reviewedTaskArtifactObservationBeforePanelAction({
        sessionID: ctx.sessionID,
        assistantMessageID: ctx.messageID,
        toolPartID: (await requirePanelInvocation(ctx, "read_task_message")).toolIdentity.toolPartID,
        taskID,
      })
      assertCurrentTaskArtifactObservation(taskID, reviewedObservation, "panel.read_task_message")
      const resolved = await Promise.all(
        messages.map(async ({ sessionID, messageID }) => {
          if (taskIDForSession(sessionID) !== taskID) {
            throw new Error(`Session Message ${sessionID}/${messageID} does not belong to Task ${taskID}`)
          }
          const message = await MessageStore.get({ sessionID, messageID })
          return { message }
        }),
      )
      const settledObservation = assertCurrentTaskArtifactObservation(
        taskID,
        reviewedObservation,
        "panel.read_task_message",
      )
      const preparedMessages = resolved.map(({ message }, messageIndex) => {
        const requested = messages[messageIndex]!
        const textParts = message.parts.filter((part) => part.type === "text")
        const requestedPartIndex = requested.text_part_id
          ? textParts.findIndex((part) => part.id === requested.text_part_id)
          : 0
        if (requested.text_part_id && requestedPartIndex < 0) {
          throw new Error(
            `Message ${requested.sessionID}/${requested.messageID} does not contain text Part ${requested.text_part_id}`,
          )
        }
        if (requested.byte_offset !== undefined && requested.byte_offset !== 0 && !requested.text_part_id) {
          throw new Error(
            "panel.read_task_message a positive byte_offset requires the exact text_part_id returned in next_messages",
          )
        }
        const requestedByteOffset = requested.byte_offset ?? 0
        if (requested.text_part_id) {
          const bytes = Buffer.from(textParts[requestedPartIndex]!.text, "utf8")
          utf8Chunk({
            bytes,
            offset: requestedByteOffset,
            maxBytes: 4,
            context: `panel.read_task_message ${requested.sessionID}/${requested.messageID}/${requested.text_part_id}`,
          })
        }
        return { message, requested, textParts, requestedPartIndex, requestedByteOffset }
      })
      let aggregateBytes = 0
      let aggregateParts = 0
      const messageBatch: Array<Record<string, unknown>> = []
      let nextMessages: Array<{
        sessionID: string
        messageID: string
        text_part_id?: string
        byte_offset?: number
      }> = []
      for (let messageIndex = 0; messageIndex < preparedMessages.length; messageIndex++) {
        const { message, requested, textParts, requestedPartIndex, requestedByteOffset } =
          preparedMessages[messageIndex]!
        const outputParts: Array<Record<string, unknown>> = []
        for (let partIndex = requestedPartIndex; partIndex < textParts.length; partIndex++) {
          const part = textParts[partIndex]!
          const bytes = Buffer.from(part.text, "utf8")
          const byteOffset = partIndex === requestedPartIndex ? requestedByteOffset : 0
          if (aggregateParts >= PANEL_TASK_MESSAGE_BATCH_MAX_PARTS || aggregateBytes >= maxBytes) {
            nextMessages = [
              {
                sessionID: requested.sessionID,
                messageID: requested.messageID,
                text_part_id: part.id,
                byte_offset: byteOffset,
              },
              ...messages.slice(messageIndex + 1),
            ]
            break
          }
          let chunk: { text: string; byteEnd: number }
          try {
            chunk = utf8Chunk({
              bytes,
              offset: byteOffset,
              maxBytes: maxBytes - aggregateBytes,
              context: `panel.read_task_message ${requested.sessionID}/${requested.messageID}/${part.id}`,
            })
          } catch (error) {
            if (aggregateParts > 0 && error instanceof UTF8ChunkBudgetError) {
              nextMessages = [
                {
                  sessionID: requested.sessionID,
                  messageID: requested.messageID,
                  text_part_id: part.id,
                  byte_offset: byteOffset,
                },
                ...messages.slice(messageIndex + 1),
              ]
              break
            }
            throw error
          }
          const complete = chunk.byteEnd === bytes.byteLength
          aggregateBytes += chunk.byteEnd - byteOffset
          aggregateParts += 1
          outputParts.push({
            part_id: part.id,
            byte_start: byteOffset,
            byte_end: chunk.byteEnd,
            next_offset: complete ? null : chunk.byteEnd,
            total_bytes: bytes.byteLength,
            complete,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            text: chunk.text,
          })
          if (!complete) {
            nextMessages = [
              {
                sessionID: requested.sessionID,
                messageID: requested.messageID,
                text_part_id: part.id,
                byte_offset: chunk.byteEnd,
              },
              ...messages.slice(messageIndex + 1),
            ]
            break
          }
        }
        messageBatch.push({
          message: {
            session_id: message.info.sessionID,
            message_id: message.info.id,
            role: message.info.role,
            author: message.info.author,
            agent: message.info.agent,
            finish: message.info.role === "assistant" ? (message.info.finish ?? null) : null,
            time_created: message.info.time.created,
            time_completed: message.info.role === "assistant" ? (message.info.time.completed ?? null) : null,
          },
          text_parts: outputParts,
        })
        if (nextMessages.length > 0) break
      }
      return {
        title: "Task evidence Messages",
        output: JSON.stringify({
          taskID,
          task_observation: settledObservation.task_observation,
          mode: "message_batch",
          messages: messageBatch,
          aggregate_bytes: aggregateBytes,
          aggregate_parts: aggregateParts,
          max_bytes: maxBytes,
          max_parts: PANEL_TASK_MESSAGE_BATCH_MAX_PARTS,
          next_messages: nextMessages,
          complete: nextMessages.length === 0,
        }),
        metadata: { truncated: false },
      }
    }

    case "query_task": {
      if (params.taskIDs && (params.cursor || params.limit))
        throw new Error("Mission pagination applies only when listing Tasks.")
      if (!params.taskIDs) {
        const mission = actor === "mission" ? await requireMissionSession(ctx.sessionID) : undefined
        const page = mission
          ? listMissionTaskPage({
              projectID: mission.projectID,
              missionID: mission.missionID,
              sessionID: mission.id,
              cursor: params.cursor,
              limit: params.limit,
            })
          : {
              tasks: (await EngineService.getProjectBoard({ limit: 8 })).tasks.map(({ task }) =>
                PanelQueryTaskListRow.parse({ taskID: task.id, title: task.title, status: task.status }),
              ),
              nextCursor: undefined,
            }
        const { tasks } = page
        while (
          mission &&
          tasks.length > 1 &&
          Buffer.byteLength(JSON.stringify(page)) > ArtifactSchemaLimits.structuredOutputBytes
        ) {
          tasks.pop()
          page.nextCursor = tasks.at(-1)!.taskID
        }
        return {
          title: mission ? "Mission Tasks" : "Tasks",
          output: panelStructuredOutput(PanelQueryTaskOutput.parse(page), "panel.query_task"),
          metadata: { truncated: false, count: tasks.length, ...(mission ? { missionID: mission.missionID } : {}) },
        }
      }
      const results = await Promise.all(
        params.taskIDs.map((taskID) =>
          panelQueryTaskRow(taskID, {
            includeInteractions: params.includeInteractions,
            include: params.include,
          }),
        ),
      )
      return {
        title: "Tasks",
        output: panelStructuredOutput(PanelQueryTaskOutput.parse({ tasks: results }), "panel.query_task"),
        metadata: { truncated: false },
      }
    }
  }
}
