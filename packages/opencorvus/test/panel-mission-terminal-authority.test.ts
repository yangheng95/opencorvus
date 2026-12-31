import { z } from "zod"
import { toolSchemaModel } from "./fixture/tool-schema-model"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { ArtifactReferenceResolutionError } from "@/agent/artifact-read-facts"
import { Config } from "@/config/config"
import { recordEngineArtifact } from "@/engine/artifact"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import { sameTaskObservationAnchor } from "@/engine/task-observation-schema"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { persistEstablishedTask as persistTask, settleEstablishedTaskIdle } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { requireTask } from "@/engine/store"
import { Identifier } from "@/id/id"
import { missionBoardProjection } from "@/mission/board"
import { MissionCompletionActionInput, MissionCompletionReceipt } from "@/mission/completion"
import { ensureMissionSession } from "@/mission/session"
import { openMissionThroughRealWake } from "./fixture/mission-opened"
import { panelActionSchemaForAgent } from "@/panel/capability"
import { PanelQueryTaskOutput } from "@/panel/task-query"
import { Instance } from "@/project/instance"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { observeMissionSettlement } from "../script/mission-settlement"
import { missionStatusRecord } from "@/mission/projection"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Database } from "@/storage/db"
import { AutomationFireTable, AutomationTable } from "@/scheduler/automation.sql"
import { SessionProcessor } from "@/session/processor"
import { Tool } from "@/tool/tool"
import { createPanelUIRequestToolContext, PanelLeafTools, PanelTool } from "@/tool/panel"
import { panelLeafToolID, type PanelActionID } from "@/panel/action-ids"
import { ToolTurnExecutionConflictError } from "@/tool/execution-mode"
import { EngineService } from "@/task-api"
import { ArtifactSchemaLimits, EngineArtifactLocatorSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { resolveTestCapabilityTools } from "./fixture/capability-occurrence"

async function panelLeaf(action: PanelActionID, agentID = "mission") {
  const id = panelLeafToolID(action)
  const definition = PanelLeafTools.find((tool) => tool.id === id)
  if (!definition) throw new Error(`Missing Panel leaf ${id}.`)
  return { id, tool: await definition.init({ agentID }) }
}

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "base",
  version: "2026.08.09.1",
  packageDigest: "a".repeat(64),
}

const locator = {
  source: "engine_artifact" as const,
  artifact_id: "art_terminal_authority",
  catalog_revision: 1,
  expected_sha256: "b".repeat(64),
}

const baseModel = toolSchemaModel("mission-panel-execution-mode-model", "mission-panel-execution-mode-provider", "@ai-sdk/anthropic")
const providerModel = {
  ...baseModel,
  name: "Mission panel execution mode",
  limit: { context: 1_000_000, input: 900_000, output: 4_096 },
  capabilities: { ...baseModel.capabilities, temperature: true },
  api: { ...baseModel.api, id: "mission-panel-execution-mode" },
}
const CatalogEntry = z.looseObject({ locator: EngineArtifactLocatorSchema })
const catalogIDs = (entries: unknown) => CatalogEntry.array().parse(entries).map(entry => entry.locator.artifact_id).sort()

afterEach(async () => {
  await resetMemoryDatabase()
})

describe("Mission terminal Task authority", () => {
  test("projects Mission panel queries as ordinary work and mutations as exclusive turn control", async () => {
    const missionViewTasks = await panelLeaf("query_task")
    const missionInspectSquad = await panelLeaf("expert_squad_inspect")
    const missionCreateTask = await panelLeaf("create_task")
    const missionComplete = await panelLeaf("complete_mission")
    const ordinaryCreateTask = await panelLeaf("create_task", "base")

    expect({
      viewTasks: missionViewTasks.tool.executionMode,
      inspectSquad: missionInspectSquad.tool.executionMode,
      createTask: missionCreateTask.tool.executionMode,
      completeMission: missionComplete.tool.executionMode,
      ordinaryPanel: ordinaryCreateTask.tool.executionMode,
    }).toEqual({
      viewTasks: "ordinary",
      inspectSquad: "ordinary",
      createTask: "turn_control_exclusive",
      completeMission: "turn_control_exclusive",
      ordinaryPanel: "ordinary",
    })
  })

  test("coordinates overlapping queries and a control mutation on the final Mission SessionLoop panel surface", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "mission-overlapping-panel-queries",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        await openMissionThroughRealWake({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.dispatch",
          requestID: "mission-overlapping-panel-queries:dispatch",
        })
        const now = Date.now()
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "mission",
          model: { providerID: "test", modelID: "mission-query-overlap" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: user.id,
          type: "text",
          text: "Inspect current Mission capabilities and create the requested Task.",
          kind: "user_content",
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 1 },
          agent: "mission",
          providerID: "test",
          modelID: "mission-query-overlap",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (assistant.role !== "assistant") throw new Error("Expected saved assistant")
        const config = await Config.get()
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: mission.id,
          model: providerModel,
          abort: new AbortController().signal,
        })
        const runtime = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("mission", { config }))
        const { tools } = await resolveTestCapabilityTools({
          agent: runtime,
          agentID: "mission",
          model: providerModel,
          session: mission,
          assistant,
          processor,
          messages: await Session.messages({ sessionID: mission.id }),
          config,
          includeMcpTools: false,
          extra: { surface: "panel" },
          activeLocalRefs: ["panel_expert_squad_inspect", "panel_query_task", "panel_create_task"],
        })
        const inspectSquad = tools.panel_expert_squad_inspect
        const viewTasks = tools.panel_query_task
        const createTask = tools.panel_create_task
        if (!inspectSquad?.execute || !viewTasks?.execute || !createTask?.execute) {
          throw new Error("Final Mission SessionLoop surface did not project the exact Panel leaves.")
        }
        const options = (toolCallId: string) => ({
          toolCallId,
          messages: [],
          context: {}, abortSignal: new AbortController().signal,
        })
        const originalRecommendationCatalog = PromptProfileResolver.recommendationCatalog
        const order: string[] = []
        let markInspectionEntered!: () => void
        let releaseInspection!: () => void
        const inspectionEntered = new Promise<void>((resolve) => (markInspectionEntered = resolve))
        const inspectionGate = new Promise<void>((resolve) => (releaseInspection = resolve))
        const recommendationSpy = spyOn(PromptProfileResolver, "recommendationCatalog").mockImplementation(
          async (input) => {
            order.push("inspection:start")
            markInspectionEntered()
            await inspectionGate
            order.push("inspection:end")
            return originalRecommendationCatalog(input)
          },
        )
        const taskID = Identifier.ascending("task")
        const createSpy = spyOn(EngineService, "createTask").mockImplementation(async () => {
          order.push("mutation:effect")
          return taskID
        })
        const mappingSpy = spyOn(EngineService, "getCrossTaskArtifactImportMappings").mockReturnValue([])
        try {
          const inspectionPromise = inspectSquad.execute({ id: "base" }, options("call_final_surface_inspection"))
          await inspectionEntered
          const tasks = await viewTasks.execute({}, options("call_final_surface_tasks"))
          order.push("tasks:done")
          const mutationPromise = createTask.execute(
            {
              title: "Verify action-aware Mission control",
              request: "Verify action-aware Mission control",
              model: "firmware/gpt-5",
              promptProfile: "base",
            },
            options("call_final_surface_mutation"),
          )
          const fencedQuery = await viewTasks
            .execute({}, options("call_query_behind_pending_mutation"))
            .then(() => ({ kind: "completed" as const }))
            .catch((error) => ({
              kind: "rejected" as const,
              name: error instanceof Error ? error.name : typeof error,
              message: error instanceof Error ? error.message : String(error),
              typed: error instanceof ToolTurnExecutionConflictError,
            }))
          releaseInspection()
          const [inspection, mutation] = await Promise.all([inspectionPromise, mutationPromise])
          const inspected = JSON.parse((inspection as { output: string }).output) as { squad: { id: string } }
          const taskResult = JSON.parse((mutation as { output: string }).output) as { task_id: string }

          expect({
            order,
            tasks: {
              title: (tasks as { title: string }).title,
              output: (tasks as { output: string }).output,
              metadata: (tasks as { metadata: unknown }).metadata,
            },
            inspection: { title: (inspection as { title: string }).title, squadID: inspected.squad.id },
            mutation: {
              taskID: taskResult.task_id,
            },
            fencedQuery,
          }).toEqual({
            order: ["inspection:start", "tasks:done", "inspection:end", "mutation:effect"],
            tasks: {
              title: "Mission Tasks",
              output: JSON.stringify({ tasks: [] }),
              metadata: { missionID: mission.missionID, count: 0, truncated: false },
            },
            inspection: { title: "Expert Squad", squadID: "base" },
            mutation: { taskID },
            fencedQuery: {
              kind: "rejected",
              name: "ToolTurnExecutionConflictError",
              message: "An exclusive Tool occurrence is already pending in this assistant turn",
              typed: true,
            },
          })
        } finally {
          mappingSpy.mockRestore()
          createSpy.mockRestore()
          recommendationSpy.mockRestore()
        }
      },
    })
  })

  test("returns the exact durable creation receipt to its Mission caller", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "mission-create-task-boundary",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const opened = await openMissionThroughRealWake({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.dispatch",
          requestID: "mission-create-task-boundary:dispatch",
        })
        const now = Date.now()
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "mission",
          model: { providerID: "test", modelID: "mission-create-boundary" },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 1 },
          agent: "mission",
          providerID: "test",
          modelID: "mission-create-boundary",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (assistant.role !== "assistant") throw new Error("Expected saved assistant")
        const callID = "create-one-mission-task"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: assistant.id,
          type: "tool",
          callID,
          tool: "panel_create_task",
          state: {
            status: "running",
            input: {
              title: "Build one bounded game",
              request: "Build one bounded game",
            },
            time: { start: now + 1 },
          },
        })
        const taskID = Identifier.ascending("task")
        const createSpy = spyOn(EngineService, "createTask").mockResolvedValue(taskID)
        const mappingSpy = spyOn(EngineService, "getCrossTaskArtifactImportMappings").mockReturnValue([])
        try {
          const panel = await panelLeaf("create_task")
          const result = await panel.tool.execute(
            {
              title: "Build one bounded game",
              request: "Build one bounded game",
              model: "firmware/gpt-5",
              promptProfile: "base",
            },
            {
              sessionID: mission.id,
              messageID: assistant.id,
              callID,
              agent: "mission",
              abort: new AbortController().signal,
              messages: [],
              executionSurface: Tool.executionSurface([panel.id], []),
              extra: { surface: "panel" },
              metadata() {},
            },
          )

          expect({ output: JSON.parse(result.output) }).toEqual({
            output: {
              kind: "created",
              task_id: taskID,
              artifact_import_mappings: [],
              message: `Task accepted: \`${taskID}\``,
            },
          })
          expect(createSpy).toHaveBeenCalledTimes(1)
          expect(createSpy.mock.calls[0]?.[1]).toMatchObject({
            actor: "mission",
            sessionID: mission.id,
            openedOccurrence: {
              eventID: opened.eventID,
              operationID: opened.operationID,
            },
          })
        } finally {
          mappingSpy.mockRestore()
          createSpy.mockRestore()
        }
      },
    })
  })

  test("enumerates a terminal child catalog through Host-backed numbered pages", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "mission-numbered-artifact-pages",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const taskSession = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Paged terminal child",
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        persistTask({
          taskID,
          rootSession: taskSession,
          now,
          title: "Paged terminal child",
          request: "Publish a multi-page evidence catalog",
          productPillar: "work",
          source: "mission",
          metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        for (let index = 0; index < 33; index += 1) {
          recordEngineArtifact({
            taskID,
            kind: "expert_output",
            label: `Paged evidence ${index.toString().padStart(2, "0")}`,
            payload: { index, accepted: true },
            timeCreated: now + index,
          })
        }
        settleEstablishedTaskIdle(taskID, now + 34)
        const settledAnchor = currentTaskObservationAnchor(taskID)
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "user",
          time: { created: now + 35 },
          agent: "mission",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        })
        const caller = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 36 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: caller.id,
          type: "step-start",
        })
        const viewTasksLeaf = await panelLeaf("query_task")
        const queryTaskLeaf = await panelLeaf("query_task")
        const queryArtifactsLeaf = await panelLeaf("query_task_artifacts")
        const readArtifactLeaf = await panelLeaf("read_task_artifact")
        const context = (toolID: string, callID?: string, messageID = caller.id) => ({
          sessionID: mission.id,
          messageID,
          callID,
          agent: "mission",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([toolID], []),
          extra: { surface: "panel" },
          metadata() {},
        })
        const missionTasks = await viewTasksLeaf.tool.execute({}, context(viewTasksLeaf.id))
        expect({ output: missionTasks.output, metadata: missionTasks.metadata }).toEqual({
          output: JSON.stringify({ tasks: [{ taskID, title: "Paged terminal child", status: "inactive" }] }),
          metadata: { missionID: mission.missionID, count: 1, truncated: false },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: caller.id,
          type: "tool",
          callID: "view-mission-tasks-before-artifact-catalog",
          tool: viewTasksLeaf.id,
          state: {
            status: "completed",
            input: {},
            output: missionTasks.output,
            title: missionTasks.title,
            metadata: missionTasks.metadata,
            time: { start: now + 36, end: now + 37 },
          },
        })
        const unboundCatalogCallID = "query-terminal-artifacts-before-task-query"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: caller.id,
          type: "tool",
          callID: unboundCatalogCallID,
          tool: queryArtifactsLeaf.id,
          state: { status: "running", input: { queries: [{ taskID, page_number: 1 }] }, time: { start: Date.now() } },
        })
        await expect(
          queryArtifactsLeaf.tool.execute(
            { queries: [{ taskID, page_number: 1 }] },
            context(queryArtifactsLeaf.id, unboundCatalogCallID),
          ),
        ).rejects.toThrow(
          `requires a completed panel.query_task observation row for Task ${taskID} earlier in the same Turn`,
        )
        const queriedTask = await queryTaskLeaf.tool.execute({ taskIDs: [taskID] }, context(queryTaskLeaf.id))
        expect(PanelQueryTaskOutput.parse(JSON.parse(queriedTask.output))).toEqual({
          tasks: [
            expect.objectContaining({
              taskID,
              status: "inactive",
              task_observation: settledAnchor,
            }),
          ],
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: caller.id,
          type: "tool",
          callID: "query-terminal-task-before-artifact-catalog",
          tool: queryTaskLeaf.id,
          state: {
            status: "completed",
            input: { taskIDs: [taskID] },
            output: queriedTask.output,
            title: queriedTask.title,
            metadata: queriedTask.metadata,
            time: { start: now + 37, end: now + 38 },
          },
        })
        const catalogMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 38 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const entries: Array<{ locator: unknown; artifact_locator_ref: string }> = []
        const visitedPageNumbers: number[] = []
        let pageNumber: number | null = 1
        let cursor: string | undefined
        while (pageNumber !== null) {
          const queryInput = {
            queries: [
              {
                taskID,
                page_number: pageNumber,
                ...(cursor ? { cursor } : {}),
                kinds: ["expert_output"] as const,
                sort: "oldest" as const,
              },
            ],
          }
          const queryCallID = `query-terminal-artifact-page-${pageNumber}`
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: mission.id,
            messageID: catalogMessage.id,
            type: "step-start",
          })
          const pageStart = Date.now()
          const queryPart = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: mission.id,
            messageID: catalogMessage.id,
            type: "tool",
            callID: queryCallID,
            tool: queryArtifactsLeaf.id,
            state: { status: "running", input: queryInput, time: { start: pageStart } },
          })
          if (queryPart.type !== "tool") throw new Error("Expected saved tool")
          const result = await queryArtifactsLeaf.tool.execute(
            queryInput,
            context(queryArtifactsLeaf.id, queryCallID, catalogMessage.id),
          )
          expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(
            ArtifactSchemaLimits.structuredOutputBytes,
          )
          const page = JSON.parse(result.output).results[0].value as {
            taskID: string
            task_observation: typeof settledAnchor
            page_number: number
            entries: Array<{ locator: unknown; artifact_locator_ref: string }>
            filtered_total: number
            catalog_complete: boolean
          }
          expect(page).toEqual(
            expect.objectContaining({
              taskID,
              task_observation: settledAnchor,
              page_number: pageNumber,
              filtered_total: 33,
              catalog_complete: true,
            }),
          )
          await Session.updatePart({
            ...queryPart,
            state: {
              status: "completed",
              input: queryInput,
              output: result.output,
              title: result.title,
              metadata: result.metadata,
              time: { start: pageStart, end: Date.now() },
            },
          })
          visitedPageNumbers.push(page.page_number)
          entries.push(...page.entries)
          pageNumber = JSON.parse(result.output).next_queries[0]?.page_number ?? null
          cursor = JSON.parse(result.output).next_queries[0]?.cursor
        }
        expect(visitedPageNumbers).toEqual([1, 2])
        expect(entries).toHaveLength(33)
        expect(new Set(entries.map((entry) => JSON.stringify(entry.locator))).size).toBe(33)
        expect(new Set(entries.map((entry) => entry.artifact_locator_ref)).size).toBe(33)
        const panelUI = await PanelTool.init({ agentID: "panel_ui" })
        const panelUIPage = await panelUI.execute(
          {
            action: "query_task_artifacts",
            queries: [{ taskID, page_number: 1, kinds: ["expert_output"], sort: "oldest", version_scope: "current" }],
          },
          createPanelUIRequestToolContext({
            surface: "gateway",
            requestID: "00000000-0000-4000-8000-000000000001",
          }),
        )
        expect(JSON.parse(panelUIPage.output).results[0].value).toEqual(
          expect.objectContaining({
            taskID,
            task_observation: settledAnchor,
            page_number: 1,
            filtered_total: 33,
          }),
        )
        const readMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 37 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const readInput = {
          reads: entries.slice(0, 2).map((entry) => ({
            taskID,
            artifact_transport_version: 2 as const,
            artifact_locator_ref: entry.artifact_locator_ref,
            byte_offset: 0,
            max_bytes: 65536,
            delivery: "inline" as const,
          })),
        }
        const readCallID = "read-terminal-artifact"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: readMessage.id,
          type: "step-start",
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: readMessage.id,
          type: "tool",
          callID: readCallID,
          tool: readArtifactLeaf.id,
          state: { status: "running", input: readInput, time: { start: Date.now() } },
        })
        const read = await readArtifactLeaf.tool.execute(readInput, {
          ...context(readArtifactLeaf.id),
          messageID: readMessage.id,
          callID: readCallID,
        })
        expect(z.array(z.object({ value: CatalogEntry })).parse(JSON.parse(read.output).results).map(item => item.value.locator)).toEqual(
          CatalogEntry.array().parse(entries.slice(0, 2)).map(entry => entry.locator),
        )
        expect(JSON.parse(read.output).complete).toBe(true)
        expect(JSON.parse(read.output).results[0].value).toEqual(
          expect.objectContaining({
            taskID,
            task_observation: settledAnchor,
            artifact_transport_version: 2,
            artifact_locator_ref: entries[0]!.artifact_locator_ref,
            artifact_read_ref: expect.stringMatching(/^ar_[A-Za-z0-9_-]{16}$/),
            locator: entries[0]!.locator,
            complete: true,
          }),
        )
        Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "reopened-for-active-inspection",
            inlinePayload: { note: "active inspection turn" },
            semanticTurnLimit: 2,
            activationLimit: 2,
            now: now + 90,
          }),
        )
        // Local protocol driver: execute the real Panel leaves and persist their actual outputs.
        const activeCall = async (leaf: Awaited<ReturnType<typeof panelLeaf>>, input: Parameters<typeof leaf.tool.execute>[0], callID: string) => {
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: mission.id,
            messageID: readMessage.id,
            type: "step-start",
          })
          const started = Date.now()
          const part = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: mission.id,
            messageID: readMessage.id,
            type: "tool",
            callID,
            tool: leaf.id,
            state: { status: "running", input, time: { start: started } },
          })
          if (part.type !== "tool") throw new Error("Expected saved tool")
          const result = await leaf.tool.execute(input, context(leaf.id, callID, readMessage.id))
          await Session.updatePart({
            ...part,
            state: {
              status: "completed",
              input,
              output: result.output,
              title: result.title,
              metadata: result.metadata,
              time: { start: started, end: Date.now() },
            },
          })
          return JSON.parse(result.output)
        }
        const activeTask = (await activeCall(queryTaskLeaf, { taskIDs: [taskID] }, "query-active-task")).tasks[0]
        expect(activeTask).toMatchObject({
          status: "running",
          task_observation: { taskID, settled: false },
        })
        const activeCatalog = await activeCall(
          queryArtifactsLeaf,
          { queries: [{ taskID, page_number: 1, kinds: ["expert_output"], sort: "newest" }] },
          "query-active-artifacts",
        )
        const activePage = activeCatalog.results[0].value
        expect(activePage).toMatchObject({
          task_observation: activeTask.task_observation,
          page_number: 1,
        })
        recordEngineArtifact({
          taskID,
          kind: "expert_output",
          label: "published-between-pages",
          payload: { observation: "new active result after page one" },
          timeCreated: Date.now(),
        })
        const activeContinuation = activeCatalog.next_queries[0]
        const activeSecondCatalog = await activeCall(
          queryArtifactsLeaf,
          {
            queries: [
              {
                taskID,
                page_number: activeContinuation.page_number,
                cursor: activeContinuation.cursor,
                kinds: ["expert_output"],
                sort: "newest",
              },
            ],
          },
          "continue-active-artifacts",
        )
        const activeSecondPage = activeSecondCatalog.results[0].value
        expect(activeSecondPage).toMatchObject({ page_number: 2, filtered_total: 33 })
        expect(catalogIDs([...activePage.entries, ...activeSecondPage.entries])).toEqual(catalogIDs(entries))
        const multipleCatalogs = await activeCall(
          queryArtifactsLeaf,
          {
            queries: [
              { taskID, page_number: 1, kinds: ["expert_output"], labels: ["Paged evidence 00"], sort: "oldest" },
              { taskID, page_number: 1, kinds: ["expert_output"], sort: "newest" },
            ],
          },
          "query-active-catalogs-in-one-batch",
        )
        expect(
          z.array(z.object({ request_index: z.number(), value: z.object({ filtered_total: z.number() }) }))
            .parse(multipleCatalogs.results).map(result => [result.request_index, result.value.filtered_total]),
        ).toEqual([
          [0, 1],
          [1, 34],
        ])
        expect(Buffer.byteLength(JSON.stringify(multipleCatalogs), "utf8")).toBeLessThanOrEqual(
          ArtifactSchemaLimits.structuredOutputBytes,
        )
        expect(multipleCatalogs.next_queries).toEqual([
          expect.objectContaining({ request_index: 1, page_number: 2, cursor: expect.any(String) }),
        ])
        const activeRead = (
          await activeCall(
            readArtifactLeaf,
            {
              reads: [
                {
                  taskID,
                  artifact_transport_version: 2,
                  artifact_locator_ref: activePage.entries[0].artifact_locator_ref,
                  byte_offset: 0,
                  max_bytes: 65536,
                  delivery: "inline",
                },
              ],
            },
            "read-active-artifact",
          )
        ).results[0].value
        expect(activeRead).toMatchObject({
          complete: true,
          task_observation: expect.objectContaining({ taskID, settled: false }),
          locator: activePage.entries[0].locator,
        })
        const completeLeaf = await panelLeaf("complete_mission")
        await expect(
          activeCall(
            completeLeaf,
            {
              summary: "Protocol test of active inspection boundary",
              task_acceptances: [{ task_id: taskID, evidence_read_refs: [activeRead.artifact_read_ref] }],
            },
            "attempt-complete-from-active-read",
          ),
        ).rejects.toThrow(`Cross-Task Artifact source ${taskID} is still running`)
        await EngineService.cancelTask(taskID, {
          origin: {
            actor: "user",
            source: "task.cancel",
            surface: "api",
            requestID: "panel-terminal-authority-settle-2",
            reason: "Settle replacement observation anchor",
          },
        })
        const staleReadMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 40 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const staleReadCallID = "read-stale-terminal-artifact"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: staleReadMessage.id,
          type: "step-start",
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: staleReadMessage.id,
          type: "tool",
          callID: staleReadCallID,
          tool: readArtifactLeaf.id,
          state: { status: "running", input: readInput, time: { start: Date.now() } },
        })
        let staleReadError: unknown
        try {
          await readArtifactLeaf.tool.execute(readInput, {
            ...context(readArtifactLeaf.id),
            messageID: staleReadMessage.id,
            callID: staleReadCallID,
          })
        } catch (error) {
          staleReadError = error
        }
        expect(staleReadError).toEqual(
          expect.objectContaining({
            message: expect.stringContaining(`observed state changed for Task ${taskID}`),
          }),
        )
      },
    })
  }, 30_000)

  test.each(["operator", "scheduled"] as const)(
    "a new %s request opens the next bounded Mission acceptance",
    async (origin) => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const mission = await ensureMissionSession({
            missionID: "bounded-operator-reopen",
            defaultCwd: project.path,
            productPillar: "work",
            heldExpertSquadIDs: ["base"],
          })
          const now = Date.now()
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: mission.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "mission",
            model: { providerID: "openai", modelID: "gpt-5.6-terra" },
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: mission.id,
            role: "assistant",
            author: "mission",
            parentID: user.id,
            time: { created: now + 1 },
            agent: "mission",
            providerID: "openai",
            modelID: "gpt-5.6-terra",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          if (assistant.role !== "assistant") throw new Error("Expected saved assistant")
          const leaf = await panelLeaf("complete_mission")
          const callID = "bounded-completion"
          const args = { summary: "Bounded coordination accepted", task_acceptances: [] }
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: mission.id,
            messageID: assistant.id,
            type: "step-start",
          })
          const partID = Identifier.ascending("part")
          const started = Date.now()
          await Session.updatePart({
            id: partID,
            sessionID: mission.id,
            messageID: assistant.id,
            type: "tool",
            tool: leaf.id,
            callID,
            state: { status: "running", input: args, time: { start: started } },
          })
          const output = await leaf.tool.execute(args, {
            sessionID: mission.id,
            messageID: assistant.id,
            callID,
            agent: "mission",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface([leaf.id], []),
            extra: { surface: "panel" },
            metadata() {},
          })
          await Session.updatePart({
            id: partID,
            sessionID: mission.id,
            messageID: assistant.id,
            type: "tool",
            tool: leaf.id,
            callID,
            state: {
              status: "completed",
              input: args,
              output: output.output,
              title: output.title,
              metadata: output.metadata,
              time: { start: started, end: Date.now() },
            },
          })
          const facts = { hasFailedTurn: false, interruptible: false, pendingInteractions: 0, taskActivityStates: [] }
          expect(missionBoardProjection(mission, facts)).toMatchObject({
            lane: "completed",
            outcome: { kind: "accepted", toolPartID: partID },
          })
          const { orderKey: _priorOrder, ...newInput } = user
          if (origin === "scheduled") {
            Database.immediateTransaction((db) => {
              db.insert(AutomationTable)
                .values({
                  id: "recurring-job",
                  definition_id: "recurring-job",
                  revision: 1,
                  project_id: mission.projectID,
                  session_id: mission.id,
                  name: "daily check",
                  kind: "recurring",
                  scope: "session",
                  recurrence: "FREQ=DAILY",
                  prompt: "Run the next authorized check",
                })
                .run()
              db.insert(AutomationFireTable)
                .values({
                  id: "next-scheduled-fire",
                  automation_revision_id: "recurring-job",
                  scheduled_due_at: now + 3,
                  origin: "scheduled",
                  time_created: now + 3,
                })
                .run()
            })
          }
          await Session.updateMessage({
            ...newInput,
            id: Identifier.ascending("message"),
            time: { created: now + 3 },
            author: origin === "operator" ? "user" : "orchestrator",
            ...(origin === "scheduled"
              ? {
                  extra: {
                    wake_reason: {
                      source: "scheduler.automation",
                      jobID: "recurring-job",
                      jobName: "daily check",
                      fireID: "next-scheduled-fire",
                      scope: "session",
                      recurrence: "FREQ=DAILY",
                    },
                  },
                }
              : {}),
          })
          expect(missionBoardProjection(mission, facts).lane).toBe("backlog")
        },
      })
    },
  )

  test("completes a Mission from canonical terminal reads retained across Mission inputs", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "mission-terminal-authority",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        const taskSession = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Terminal child",
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        persistTask({
          taskID,
          rootSession: taskSession,
          now,
          title: "Terminal child",
          request: "Publish accepted evidence",
          productPillar: "work",
          source: "mission",
          metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        settleEstablishedTaskIdle(taskID, now + 1)
        const initialReference = currentTaskObservationAnchor(taskID)

        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "user",
          time: { created: now + 2 },
          agent: "mission",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        })
        const queryMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 3 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          finish: "tool-calls",
        })
        if (queryMessage.role !== "assistant") throw new Error("Expected saved assistant")
        const queryTaskLeaf = await panelLeaf("query_task")
        const completeMissionLeaf = await panelLeaf("complete_mission")
        const query = await queryTaskLeaf.tool.execute(
          { taskIDs: [taskID] },
          {
            sessionID: mission.id,
            messageID: queryMessage.id,
            agent: "mission",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface([queryTaskLeaf.id], []),
            extra: { surface: "panel" },
            metadata() {},
          },
        )
        expect(PanelQueryTaskOutput.parse(JSON.parse(query.output))).toEqual({
          tasks: [
            expect.objectContaining({
              taskID,
              status: "inactive",
              task_observation: initialReference,
            }),
          ],
        })
        const queryPart = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: queryMessage.id,
          type: "tool",
          callID: "query-terminal-task",
          tool: queryTaskLeaf.id,
          state: {
            status: "completed",
            input: { taskIDs: [taskID] },
            output: query.output,
            title: query.title,
            metadata: query.metadata,
            time: { start: now + 3, end: now + 4 },
          },
        })
        if (queryPart.type !== "tool") throw new Error("Expected saved tool")
        expect(queryPart.type).toBe("tool")
        const locatorRef = "al_1234567890abcdef"
        const readRef = "ar_1234567890abcdef"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: queryMessage.id,
          type: "tool",
          callID: "read-terminal-evidence",
          tool: "panel_read_task_artifact",
          state: {
            status: "completed",
            input: {
              taskID,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              byte_offset: 0,
              max_bytes: 65_536,
              delivery: "inline",
            },
            output: JSON.stringify({
              taskID,
              task_observation: initialReference,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              artifact_read_ref: readRef,
              locator,
              media_type: "application/json",
              byte_start: 0,
              byte_end: 2,
              next_offset: null,
              total_bytes: 2,
              complete: true,
              sha256: locator.expected_sha256,
              text: "xy",
              attachment: false,
            }),
            title: "Task Artifact",
            metadata: { truncated: false },
            time: { start: now + 4, end: now + 5 },
          },
        })
        await Session.updateMessage({
          ...queryMessage,
          time: { ...queryMessage.time, completed: now + 5 },
          finish: "tool-calls",
        })

        const completionUser = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "user",
          time: { created: now + 5 },
          agent: "mission",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        })
        const mutationMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: completionUser.id,
          time: { created: now + 6 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          finish: "tool-calls",
        })
        if (mutationMessage.role !== "assistant") throw new Error("Expected saved assistant")
        const missionSchema = panelActionSchemaForAgent("mission")
        expect(
          missionSchema.parse({
            action: "resume_task",
            taskID,
            acceptance_gap: {
              gap_id: "gap-audit-receipt",
              current_ledger_revision_artifact_id: null,
              criteria: [
                {
                  criterion_id: "audit-receipt",
                  state: "open",
                  disposition: "failed",
                  finding: "The audit receipt requires a corrected canonical revision.",
                  responsibility: { kind: "workflow_node", workflow_id: "repair", workflow_node_id: "builder" },
                  observation_evidence_read_refs: [readRef],
                  repair_evidence_read_refs: [],
                  resolution_evidence_read_refs: [],
                  invalidating_evidence_read_refs: [],
                  irreducible_blocker_evidence_read_refs: [],
                  repair_action: {
                    operation: "correct_artifact",
                    target: "audit-receipt",
                    expected_evidence_kind: "corrected-audit-receipt",
                    parameters: {},
                  },
                },
              ],
            },
          }),
        ).toEqual({
          action: "resume_task",
          taskID,
          acceptance_gap: {
            gap_id: "gap-audit-receipt",
            current_ledger_revision_artifact_id: null,
            criteria: [
              {
                criterion_id: "audit-receipt",
                state: "open",
                disposition: "failed",
                finding: "The audit receipt requires a corrected canonical revision.",
                responsibility: { kind: "workflow_node", workflow_id: "repair", workflow_node_id: "builder" },
                observation_evidence_read_refs: [readRef],
                repair_evidence_read_refs: [],
                resolution_evidence_read_refs: [],
                invalidating_evidence_read_refs: [],
                irreducible_blocker_evidence_read_refs: [],
                repair_action: {
                  operation: "correct_artifact",
                  target: "audit-receipt",
                  expected_evidence_kind: "corrected-audit-receipt",
                  parameters: {},
                },
              },
            ],
          },
        })
        expect(
          missionSchema.parse({
            action: "complete_mission",
            summary: "Accepted terminal evidence",
            task_acceptances: [{ task_id: taskID, evidence_read_refs: [readRef] }],
          }),
        ).toEqual({
          action: "complete_mission",
          summary: "Accepted terminal evidence",
          task_acceptances: [{ task_id: taskID, evidence_read_refs: [readRef] }],
        })
        const completionInput = MissionCompletionActionInput.parse({
          action: "complete_mission",
          summary: "Accepted terminal evidence",
          task_acceptances: [{ task_id: taskID, evidence_read_refs: [readRef] }],
        })
        const { action: _completionAction, ...completionArgs } = completionInput

        const completionCallID = "complete-terminal-mission"
        const observeSettlement = () => observeMissionSettlement({ directory: project.path, missionID: mission.missionID, sessionID: mission.id })
        expect(missionStatusRecord(mission)).toMatchObject({ status: "inactive", tasks: [{ taskID, status: "inactive" }] })
        expect((await observeSettlement()).status).toBe("pending")
        await expect(observeMissionSettlement({ directory: project.path, missionID: mission.missionID, sessionID: "another-session" }))
          .rejects.toMatchObject({ name: "NotFoundError", data: { message: `Mission not found: ${mission.missionID}` } })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: mutationMessage.id,
          type: "step-start",
        })
        const completionPartID = Identifier.ascending("part")
        const completionStart = Date.now()
        await Session.updatePart({
          id: completionPartID,
          sessionID: mission.id,
          messageID: mutationMessage.id,
          type: "tool",
          callID: completionCallID,
          tool: completeMissionLeaf.id,
          state: {
            status: "running",
            input: completionArgs,
            time: { start: completionStart },
          },
        })
        const completion = await completeMissionLeaf.tool.execute(completionArgs, {
          sessionID: mission.id,
          messageID: mutationMessage.id,
          callID: completionCallID,
          agent: "mission",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([completeMissionLeaf.id], []),
          extra: { surface: "panel" },
          metadata() {},
        })
        const receipt = MissionCompletionReceipt.parse(JSON.parse(completion.output))
        expect(receipt).toEqual(
          expect.objectContaining({
            kind: "mission_completed",
            mission_id: mission.missionID,
            mission_session_id: mission.id,
            summary: completionInput.summary,
            task_acceptances: [
              {
                task_id: taskID,
                evidence_locators: [locator],
                task_observation: initialReference,
              },
            ],
            assistant_message_id: mutationMessage.id,
            tool_call_id: completionCallID,
            tool_part_id: completionPartID,
          }),
        )
        await Session.updatePart({
          id: completionPartID,
          sessionID: mission.id,
          messageID: mutationMessage.id,
          type: "tool",
          callID: completionCallID,
          tool: completeMissionLeaf.id,
          state: {
            status: "completed",
            input: completionArgs,
            output: completion.output,
            title: completion.title,
            metadata: completion.metadata,
            time: { start: completionStart, end: Date.now() },
          },
        })
        await Session.updateMessage({
          ...mutationMessage,
          time: { ...mutationMessage.time, completed: now + 7 },
          finish: "tool-calls",
        })
        expect(
          missionBoardProjection(mission, {
            hasFailedTurn: false,
            interruptible: false,
            pendingInteractions: 0,
            taskActivityStates: [{ activityStatus: "inactive", cancellationStatus: "none" }],
          }),
        ).toMatchObject({ lane: "completed", outcome: { kind: "accepted", summary: "Accepted terminal evidence" } })

        // The real Tool receipt is present, but its response occurrence is not finished.
        ensureTaskMessageProtocolBridge()
        const settlementOwner = new AbortController().signal
        SessionStatus.beginPromptGeneration(mission.id, settlementOwner)
        SessionStatus.beginExecutionOccurrence(mission.id, completionUser.id, settlementOwner)
        try {
          await SessionStatus.set(mission.id, { type: "streaming" }, { promptGenerationOwner: settlementOwner })
          expect(await observeSettlement()).toMatchObject({ status: "pending", outcome: { kind: "accepted" }, finalReply: { status: "pending" } })
          const { orderKey: _mutationOrderKey, ...responseFields } = mutationMessage
          const finalResponse = await Session.updateMessage({
            ...responseFields, id: Identifier.ascending("message"), time: { created: now + 7 }, finish: undefined,
          })
          if (finalResponse.role !== "assistant") throw new Error("Expected saved assistant")
          await SessionStatus.settleAcceptedExecutionOccurrence(mission.id, settlementOwner)
          expect((await observeSettlement()).status).toBe("pending")
          await SessionStatus.set(mission.id, { type: "streaming" }, { promptGenerationOwner: settlementOwner })
          await Session.updateMessage({ ...finalResponse, time: { created: now + 7, completed: now + 7 }, finish: "stop" })
          expect((await observeSettlement()).status).toBe("pending")
          await SessionStatus.settleAcceptedExecutionOccurrence(mission.id, settlementOwner)
          expect(await observeSettlement()).toMatchObject({ status: "accepted", finalReply: { status: "settled", responseMessageIDs: [finalResponse.id] } })
        } finally {
          SessionStatus.release(mission.id)
        }
        // A fresh observer uses durable lifecycle facts after the local owner was released.
        expect((await observeSettlement()).status).toBe("accepted")

        Database.immediateTransaction((db) => {
          db.insert(AutomationTable)
            .values({
              id: "delay",
              definition_id: "delay",
              revision: 1,
              project_id: mission.projectID,
              session_id: mission.id,
              name: "session wait",
              kind: "delay",
              prompt: "Observe the pending result",
              due_at: now + 8,
            })
            .run()
          db.insert(AutomationFireTable)
            .values({
              id: "delayed-fire",
              automation_revision_id: "delay",
              scheduled_due_at: now + 8,
              origin: "scheduled",
              time_created: now + 8,
            })
            .run()
        })
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "orchestrator",
          time: { created: now + 8 },
          agent: "mission",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
          extra: {
            wake_reason: {
              source: "scheduler.automation",
              jobID: "delay",
              jobName: "session wait",
              fireID: "delayed-fire",
              scope: "session",
              recurrence: null,
            },
          },
          pendingDelivery: true,
        })
        expect(
          missionBoardProjection(mission, {
            hasFailedTurn: false,
            interruptible: false,
            pendingInteractions: 0,
            taskActivityStates: [{ activityStatus: "inactive", cancellationStatus: "none" }],
          }),
        ).toMatchObject({ lane: "completed", outcome: { kind: "accepted", toolPartID: completionPartID } })
        expect(await observeSettlement()).toMatchObject({ status: "pending", finalReply: { status: "settled" }, latestReply: { status: "pending" } })

        Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "resumed-for-replacement-anchor",
            inlinePayload: { note: "resumed turn" },
            semanticTurnLimit: 2,
            activationLimit: 2,
            now: now + 8,
          }),
        )
        expect(
          missionBoardProjection(mission, {
            hasFailedTurn: false,
            interruptible: false,
            pendingInteractions: 0,
            taskActivityStates: [{ activityStatus: "running", cancellationStatus: "none" }],
          }).lane,
        ).toBe("running")
        await EngineService.cancelTask(taskID, {
          origin: {
            actor: "user",
            source: "task.cancel",
            surface: "api",
            requestID: "panel-terminal-authority-settle-3",
            reason: "Settle new observation anchor",
          },
        })
        const currentReference = currentTaskObservationAnchor(taskID)
        expect(
          missionBoardProjection(mission, {
            hasFailedTurn: false,
            interruptible: false,
            pendingInteractions: 0,
            taskActivityStates: [{ activityStatus: "inactive", cancellationStatus: "none" }],
          }).lane,
        ).toBe("review")
        expect({
          accepted: receipt.task_acceptances[0]!.task_observation,
          current: currentReference,
          sameOccurrence: sameTaskObservationAnchor(initialReference, currentReference),
        }).toEqual({ accepted: initialReference, current: currentReference, sameOccurrence: false })

        const currentQueryMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 9 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (currentQueryMessage.role !== "assistant") throw new Error("Expected saved assistant")
        const currentQuery = await queryTaskLeaf.tool.execute(
          { taskIDs: [taskID] },
          {
            sessionID: mission.id,
            messageID: currentQueryMessage.id,
            agent: "mission",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface([queryTaskLeaf.id], []),
            extra: { surface: "panel" },
            metadata() {},
          },
        )
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: currentQueryMessage.id,
          type: "tool",
          callID: "query-replacement-terminal-task",
          tool: queryTaskLeaf.id,
          state: {
            status: "completed",
            input: { taskIDs: [taskID] },
            output: currentQuery.output,
            title: currentQuery.title,
            metadata: currentQuery.metadata,
            time: { start: now + 9, end: now + 10 },
          },
        })
        const currentPartialReadRef = "ar_currentpartial00"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: currentQueryMessage.id,
          type: "tool",
          callID: "read-partial-current-terminal-task",
          tool: "panel_read_task_artifact",
          state: {
            status: "completed",
            input: {
              taskID,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              byte_offset: 0,
              max_bytes: 1,
              delivery: "inline",
            },
            output: JSON.stringify({
              taskID,
              task_observation: currentReference,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              artifact_read_ref: currentPartialReadRef,
              locator,
              media_type: "application/json",
              byte_start: 0,
              byte_end: 1,
              next_offset: 1,
              total_bytes: 2,
              complete: false,
              sha256: locator.expected_sha256,
              text: "x",
              attachment: false,
            }),
            title: "Partial current Task Artifact",
            metadata: { truncated: true },
            time: { start: now + 10, end: now + 11 },
          },
        })
        const currentFinalReadRef = "ar_currentfinal0000"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: currentQueryMessage.id,
          type: "tool",
          callID: "read-final-current-terminal-task",
          tool: "panel_read_task_artifact",
          state: {
            status: "completed",
            input: {
              taskID,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              byte_offset: 1,
              max_bytes: 1,
              delivery: "inline",
            },
            output: JSON.stringify({
              taskID,
              task_observation: currentReference,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              artifact_read_ref: currentFinalReadRef,
              locator,
              media_type: "application/json",
              byte_start: 1,
              byte_end: 2,
              next_offset: null,
              total_bytes: 2,
              complete: true,
              sha256: locator.expected_sha256,
              text: "y",
              attachment: false,
            }),
            title: "Final current Task Artifact chunk",
            metadata: { truncated: false },
            time: { start: now + 10, end: now + 11 },
          },
        })
        await Session.updateMessage({
          ...currentQueryMessage,
          time: { ...currentQueryMessage.time, completed: now + 11 },
          finish: "tool-calls",
        })
        const staleCompletionMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          parentID: user.id,
          time: { created: now + 11 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const staleCompletionCallID = "complete-with-prior-terminal-read"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: staleCompletionMessage.id,
          type: "step-start",
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: staleCompletionMessage.id,
          type: "tool",
          callID: staleCompletionCallID,
          tool: completeMissionLeaf.id,
          state: { status: "running", input: completionArgs, time: { start: Date.now() } },
        })
        let staleCompletionError: unknown
        try {
          await completeMissionLeaf.tool.execute(completionArgs, {
            sessionID: mission.id,
            messageID: staleCompletionMessage.id,
            callID: staleCompletionCallID,
            agent: "mission",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface([completeMissionLeaf.id], []),
            extra: { surface: "panel" },
            metadata() {},
          })
        } catch (error) {
          staleCompletionError = error
        }
        expect(staleCompletionError).toBeInstanceOf(ArtifactReferenceResolutionError)
        expect(staleCompletionError).toEqual(
          expect.objectContaining({
            code: "ARTIFACT_REFERENCE_UNRESOLVED",
            reference: readRef,
          }),
        )

        const partialCompletionInput = MissionCompletionActionInput.parse({
          action: "complete_mission",
          summary: "Reject incomplete current evidence",
          task_acceptances: [{ task_id: taskID, evidence_read_refs: [currentPartialReadRef] }],
        })
        const { action: _partialCompletionAction, ...partialCompletionArgs } = partialCompletionInput
        const partialCompletionCallID = "complete-with-partial-current-read"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: staleCompletionMessage.id,
          type: "tool",
          callID: partialCompletionCallID,
          tool: completeMissionLeaf.id,
          state: { status: "running", input: partialCompletionArgs, time: { start: Date.now() } },
        })
        let partialCompletionError: unknown
        try {
          await completeMissionLeaf.tool.execute(partialCompletionArgs, {
            sessionID: mission.id,
            messageID: staleCompletionMessage.id,
            callID: partialCompletionCallID,
            agent: "mission",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface([completeMissionLeaf.id], []),
            extra: { surface: "panel" },
            metadata() {},
          })
        } catch (error) {
          partialCompletionError = error
        }
        expect(partialCompletionError).toBeInstanceOf(ArtifactReferenceResolutionError)
        expect(partialCompletionError).toEqual(
          expect.objectContaining({
            code: "ARTIFACT_REFERENCE_UNRESOLVED",
            reference: currentPartialReadRef,
          }),
        )

        const currentCompletionInput = MissionCompletionActionInput.parse({
          action: "complete_mission",
          summary: "Accept the complete current evidence sequence",
          task_acceptances: [{ task_id: taskID, evidence_read_refs: [currentPartialReadRef, currentFinalReadRef] }],
        })
        const { action: _currentCompletionAction, ...currentCompletionArgs } = currentCompletionInput
        const currentCompletionCallID = "complete-with-current-read-sequence"
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: staleCompletionMessage.id,
          type: "tool",
          callID: currentCompletionCallID,
          tool: completeMissionLeaf.id,
          state: { status: "running", input: currentCompletionArgs, time: { start: Date.now() } },
        })
        const currentCompletion = await completeMissionLeaf.tool.execute(currentCompletionArgs, {
          sessionID: mission.id,
          messageID: staleCompletionMessage.id,
          callID: currentCompletionCallID,
          agent: "mission",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([completeMissionLeaf.id], []),
          extra: { surface: "panel" },
          metadata() {},
        })
        expect(MissionCompletionReceipt.parse(JSON.parse(currentCompletion.output)).task_acceptances).toEqual([
          {
            task_id: taskID,
            evidence_locators: [locator],
            task_observation: currentReference,
          },
        ])
      },
    })
  }, 30_000)
})
