import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { afterEach, describe, expect, test } from "bun:test"
import { TestHooks as TaskControlTestHooks } from "../src/engine/task-root-ingress-delivery"
import { EngineTaskCreationContractTable, EngineTaskTable } from "../src/engine/engine.sql"
import { acceptTaskRootIngressInTransaction } from "../src/engine/task-root-fact-store"
import { latestSettledTaskStopWaveInTransaction } from "../src/engine/task-stop-fence"
import { listActiveMissionTaskIDsPageInTransaction, listMissionTasks, requireTask } from "../src/engine/store"
import { closeMissionExecutionOperation, currentMissionExecutionClosure, MissionExecutionClosureTestHooks } from "../src/mission/execution-closure"
import { RuntimeExecutionSettlement } from "../src/runtime/execution-settlement"
import { ensureMissionSession } from "../src/mission/session"
import { Instance } from "../src/project/instance"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { EngineService, TaskCreationCommitTestHooks } from "../src/task-api"
import { MissionTaskCreationClosureError, TaskCreatorAuthorityError } from "../src/task-api/task-creator"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"
import { Session } from "../src/session"
import { PanelTool, recoverPanelCreationToolPart } from "../src/tool/panel"
import type { Message } from "../src/session/message"
import { Tool } from "../src/tool/tool"
import { Identifier } from "../src/id/id"
import { MissionClosingEffectsTestHooks } from "../src/mission/execution-close-effects"
import { ProtocolStore } from "../src/protocol/store"
import { Database, eq } from "../src/storage/db"
import { buildPanelCreationFact, panelCreationTargetID } from "../src/engine/panel-creation-fact"
import { createRightSidebarConversationSession } from "../src/chat/session"
import { AttachmentStore } from "../src/storage/attachment-store"
import { IntentBundle } from "../src/intent/bundle"
import { renderUserRequestSection } from "../src/intent/request-prompt"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function missionFixture(label: string) {
  const mission = await ensureMissionSession({
    missionID: `mission-${label}`,
    defaultCwd: Instance.directory,
    productPillar: "work",
    heldExpertSquadIDs: ["base"],
  })
  const opened = await openMissionThroughRealWake({
    missionID: mission.missionID,
    sessionID: mission.id,
    source: "mission.dispatch",
    requestID: `${label}:dispatch`,
  })
  if (opened.state !== "opened") throw new Error(`Mission ${mission.missionID} did not open`)
  return {
    mission,
  }
}

function panelTaskInput(label: string, explicitRuntime = true) {
  return {
    action: "create_task" as const,
    request_id: `${label}:task`,
    title: `Mission child ${label}`,
    request: `Create the Mission child for ${label}`,
    promptProfile: "base",
    ...(explicitRuntime ? { model: "firmware/gpt-5" } : {}),
  }
}

async function executeMissionPanelCreateTask(
  mission: Awaited<ReturnType<typeof ensureMissionSession>>,
  label: string,
  explicitRuntime = true,
  source?: { author: string; extra: Record<string, unknown> },
  content?: {
    userText: string
    taskRequest: string
    attachment?: AttachmentStore.Reference
    creatorAuthor?: "mission" | "work"
  },
) {
  const now = Date.now()
  const params = panelTaskInput(label, explicitRuntime)
  if (content) params.request = content.taskRequest
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: mission.id,
    role: "user",
    author: source?.author ?? "user",
    time: { created: now },
    agent: "mission",
    model: { providerID: "test", modelID: "mission-task-fence" },
    ...(source ? { extra: source.extra } : {}),
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: mission.id,
    messageID: user.id,
    type: "text",
    text: content?.userText ?? params.request,
  })
  if (content?.attachment) {
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID: mission.id,
      messageID: user.id,
      type: "file",
      url: content.attachment.url,
      mime: content.attachment.mime,
      filename: content.attachment.filename,
      presentation: "attachment-index",
    })
  }
  const assistantNow = Date.now() + 1
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: mission.id,
    role: "assistant",
    author: content?.creatorAuthor ?? "mission",
    parentID: user.id,
    time: { created: assistantNow },
    agent: "mission",
    providerID: "test",
    modelID: "mission-task-fence",
    path: { cwd: Instance.directory, root: Instance.project.worktree },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  const callID = `panel-create-${label}`
  const { action: _action, ...toolInput } = params
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: mission.id,
    messageID: assistant.id,
    type: "tool",
    callID,
    tool: "panel_create_task",
    state: {
      status: "running",
      input: toolInput,
      time: { start: assistantNow },
    },
  })
  const panel = await PanelTool.init({ agentID: "mission" })
  return panel.execute(
    params,
    {
      sessionID: mission.id,
      messageID: assistant.id,
      callID,
      agent: "mission",
      abort: new AbortController().signal,
      messages: [],
      executionSurface: Tool.executionSurface(["panel_create_task"], []),
      extra: { surface: "panel" },
      metadata() {},
    },
  )
}

function barrier() {
  let arrive!: () => void
  let release!: () => void
  return {
    arrived: new Promise<void>((resolve) => (arrive = resolve)),
    released: new Promise<void>((resolve) => (release = resolve)),
    arrive,
    release,
  }
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

async function seedMissionChild(
  mission: Awaited<ReturnType<typeof ensureMissionSession>>,
  label: string,
  terminal: boolean,
): Promise<string> {
  const root = await Session.create({ kind: "root", title: `Mission bounded child ${label}` })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: mission.projectID,
        session_id: root.id,
        source: "mission",
        product_pillar: "work",
        title: `Mission bounded child ${label}`,
        request: `Settle Mission bounded child ${label}`,
        metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
        time_created: now,
      })
      .run()
    if (terminal) return
    acceptTaskRootIngressInTransaction(db, {
      taskID,
      executionEpoch: 1,
      source: "task",
      sourceID: taskID,
      semanticTurnLimit: 10,
      activationLimit: 20,
      now,
    })
  })
  return taskID
}

describe("Mission Task creation exact opened occurrence", () => {
  test("returns a creator-authority error for a foreign assistant claiming Mission creation", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("foreign-creator")
        await expect(executeMissionPanelCreateTask(mission, "foreign-creator", true, undefined, {
          userText: "Implement the requested game.",
          taskRequest: "Build the game described in the supplied requirements.",
          creatorAuthor: "work",
        })).rejects.toMatchObject({
          name: TaskCreatorAuthorityError.name,
          data: { message: "Mission Task creation requires a real Mission-authored assistant Tool occurrence." },
        })
      },
    })
  }, 120_000)

  test.each([
    { label: "wording", taskRequest: "我需要你参考PRD，帮我完整如实地实现游戏" },
    {
      label: "structured-assignment",
      taskRequest: "目标：根据所附 PRD 完整实现游戏。\n\n先梳理规则、数值和交互，再实现并验证可运行结果；如有未完成项，如实说明。",
    },
  ])("persists and replays a Mission-authored $label request with its original attachment", async ({ label, taskRequest }) => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture(`authored-${label}`)
        const userText = "我需要你参考PRD，帮我完整如实的实现游戏"
        const attachment = await AttachmentStore.write(
          Instance.project.id,
          Buffer.from("# PRD\nImplement the declared game rules and keyboard interaction."),
          "text/markdown",
          "game-prd.md",
        )
        const result = await executeMissionPanelCreateTask(mission, `authored-${label}`, true, undefined, {
          userText,
          taskRequest,
          attachment,
        })
        const taskID = JSON.parse(result.output).task_id as string
        await Database.awaitEffectIdle(10_000)
        const committed = requireTask(taskID)
        expect(committed).toMatchObject({
          request: taskRequest,
          attachments: [{ url: attachment.url, sha: attachment.sha, filename: "game-prd.md" }],
          metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
        })
        const transcript = await Session.messages({ sessionID: mission.id })
        const owner = transcript.flatMap((message) => message.parts
          .filter((part): part is Message.ToolPart => part.type === "tool" && part.callID === `panel-create-authored-${label}`)
          .map((part) => ({ messageID: message.info.id, parentID: message.info.role === "assistant" ? message.info.parentID : undefined, part }))).at(0)
        if (!owner) throw new Error("Mission-authored request has no persisted Tool occurrence")
        const original = transcript.find((message) => message.info.id === owner.parentID)
        expect(original?.info).toMatchObject({ role: "user", author: "user" })
        expect(original?.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual([userText])
        expect(original?.parts.filter((part) => part.type === "file")).toMatchObject([
          { url: attachment.url, presentation: "attachment-index" },
        ])
        expect(owner.part.state.input).toMatchObject({ request: taskRequest })
        const bundle = await Bun.file(await IntentBundle.ensure(taskID)).text()
        expect(bundle).toContain(`# Task request\n\n${taskRequest}\n`)
        expect(bundle).toContain(attachment.url)
        const prompt = renderUserRequestSection({ heading: "# Task", request: committed.request })
        expect(prompt).toContain("A Mission-created Task request is the coordinator-authored assignment")
        expect(prompt.endsWith(taskRequest)).toBe(true)
        expect(await recoverPanelCreationToolPart({
          sessionID: mission.id,
          messageID: owner.messageID,
          agent: "mission",
          part: owner.part,
        })).toEqual(result)
        expect(listMissionTasks({ projectID: mission.projectID, missionID: mission.missionID, sessionID: mission.id })
          .map((task) => ({ id: task.id, request: task.request }))).toEqual([{ id: taskID, request: taskRequest }])
      },
    })
  }, 120_000)

  test("creates through the immutable Work-to-Mission caller occurrence", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const label = "work-caller-authority"
        const request = panelTaskInput(label).request
        const work = await createRightSidebarConversationSession("work")
        const now = Date.now()
        const caller = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: work.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "work",
          model: { providerID: "test", modelID: "mission-task-fence" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: work.id,
          messageID: caller.id,
          type: "text",
          text: request,
        })
        const callerAssistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: work.id,
          role: "assistant",
          author: "work",
          parentID: caller.id,
          time: { created: Date.now() + 1 },
          agent: "work",
          providerID: "test",
          modelID: "mission-task-fence",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const wakePartID = Identifier.ascending("part")
        const wakeCallID = `wake-${label}`
        const wakeInput = { title: "Caller authority", request }
        await Session.updatePart({
          id: wakePartID,
          sessionID: work.id,
          messageID: callerAssistant.id,
          type: "tool",
          callID: wakeCallID,
          tool: "panel_wake_mission",
          state: { status: "running", input: wakeInput, time: { start: Date.now() + 1 } },
        })
        const missionID = panelCreationTargetID("wake_mission", wakePartID)
        const mission = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
          creationMetadata: {
            panelCreation: buildPanelCreationFact({
              operation: "wake_mission",
              toolPartID: wakePartID,
              toolCallID: wakeCallID,
              messageID: callerAssistant.id,
              callerUserMessageID: caller.id,
              params: wakeInput,
            }),
          },
        })
        const opened = await openMissionThroughRealWake({
          missionID,
          sessionID: mission.id,
          source: "mission.wake",
          requestID: wakePartID,
        })
        if (opened.state !== "opened") throw new Error(`Mission ${missionID} did not open`)
        const result = await executeMissionPanelCreateTask(mission, label, true, {
          author: "work",
          extra: { wake_reason: { source: "mission.operator", requestID: wakePartID } },
        })
        const taskID = JSON.parse(result.output).task_id as string
        await Database.awaitEffectIdle(10_000)
        expect(requireTask(taskID).request).toBe(request)
      },
    })
  })

  test("replays a committed panel.create_task target from the exact persisted Tool occurrence", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("tool-replay")
        const first = await executeMissionPanelCreateTask(mission, "tool-replay")
        const taskID = JSON.parse(first.output).task_id as string
        await Database.awaitEffectIdle(10_000)
        const transcript = await Session.messages({ sessionID: mission.id })
        const owner = transcript
          .flatMap((message) =>
            message.parts
              .filter(
                (part): part is Message.ToolPart =>
                  part.type === "tool" && part.callID === "panel-create-tool-replay",
              )
              .map((part) => ({ messageID: message.info.id, part })),
          )
          .at(0)
        if (!owner) throw new Error("Persisted panel.create_task Tool occurrence was not found")
        const replay = await recoverPanelCreationToolPart({
          sessionID: mission.id,
          messageID: owner.messageID,
          agent: "mission",
          part: owner.part,
        })
        expect(replay).toEqual(first)
        await EngineService.cancelTask(taskID, {
          origin: {
            actor: "user",
            source: "task.cancel",
            surface: "api",
            requestID: "test-panel-create-retention-settle",
            reason: "Settle task idle before retention delete",
          },
        })
        expect(await EngineService.deleteTask(taskID, { projectID: Instance.project.id })).toBe(true)
        const unavailable = await recoverPanelCreationToolPart({
          sessionID: mission.id,
          messageID: owner.messageID,
          agent: "mission",
          part: owner.part,
        })
        expect(JSON.parse(unavailable!.output)).toEqual({
          kind: "accepted_target_unavailable",
          operation: "create_task",
          target_id: taskID,
          message: `The accepted create_task target ${taskID} is no longer available.`,
        })
      },
    })
  }, 120_000)

  test("keeps inherited Mission runtime values out of the immutable caller request", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("inherited-caller-semantics")
        const result = await executeMissionPanelCreateTask(mission, "inherited-caller-semantics", false)
        const taskID = JSON.parse(result.output).task_id as string
        const contract = Database.use((db) =>
          db
            .select({ contract: EngineTaskCreationContractTable.contract })
            .from(EngineTaskCreationContractTable)
            .where(eq(EngineTaskCreationContractTable.task_id, taskID))
            .get()?.contract as { request: { input: Record<string, unknown> }; resolved: Record<string, unknown> },
        )
        expect({
          caller: {
            model: contract.request.input.explicit_model,
            profile: contract.request.input.explicit_prompt_profile,
            source: contract.request.input.explicit_source,
            productPillar: contract.request.input.explicit_product_pillar,
          },
          resolved: {
            model: contract.resolved.effective_model,
            profile: contract.resolved.prompt_profile_id,
            source: contract.resolved.source,
            productPillar: contract.resolved.product_pillar,
          },
        }).toEqual({
          caller: { model: null, profile: "base", source: null, productPillar: null },
          resolved: {
            model: expect.any(String),
            profile: "base",
            source: "mission",
            productPillar: "work",
          },
        })
      },
    })
  }, 120_000)

  test("commits the Mission child first, then the durable close cancels that stable child and closes", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("task-first")
        const commit = barrier()
        using _persist = TaskCreationCommitTestHooks.installBeforePersist(async () => {
          commit.arrive()
          await commit.released
        })

        const creating = executeMissionPanelCreateTask(mission, "task-first")
        await commit.arrived
        commit.release()
        const result = await creating
        const taskID = JSON.parse(result.output).task_id as string
        const committed = requireTask(taskID)
        expect({
          missionChildren: listMissionTasks({
            projectID: mission.projectID,
            missionID: mission.missionID,
            sessionID: mission.id,
          }).map((task) => task.id),
          taskStatus: committed.activity_status,
          closureState: currentMissionExecutionClosure(mission.id)?.state,
        }).toEqual({
          missionChildren: [taskID],
          taskStatus: "running",
          closureState: "opened",
        })

        const closed = await closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID: "task-first:close",
          provenance: {
            kind: "request",
            surface: "api",
            reason: "Close after the exact Mission child commit",
          },
          signal: AbortSignal.timeout(20_000),
        })

        expect({
          closureState: closed.state,
          childStatus: requireTask(taskID).activity_status,
          childStopped: Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID)?.settledEventID)),
        }).toEqual({
          closureState: "closed",
          childStatus: "inactive",
          childStopped: true,
        })
      },
    })
  }, 120_000)

  test("a cancelled Mission close leaves the unstarted child for the original closing occurrence to resume", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("interrupted-child")
        const taskID = await seedMissionChild(mission, "awaiting-takeover", false)
        const requestID = "interrupted-child:close"
        const controller = new AbortController()
        const owners: Array<{ operationID: string; child: string }> = []
        using _owner = MissionExecutionClosureTestHooks.installAfterCloseLeaseAcquired(async closing => {
          using settlement = RuntimeExecutionSettlement.acquireSettlementGate()
          await settlement.waitForIdle(["task_cancellation"], 30_000)
          owners.push({ operationID: closing.operationID, child: requireTask(taskID).activity_status })
        })
        using _handoff = MissionClosingEffectsTestHooks.installBeforeChildTaskCancellation(() => {
          controller.abort(new Error("closing owner disconnected"))
        })
        await expect(closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID,
          provenance: { kind: "request", surface: "api", reason: "Stop the exact pending child" },
          signal: controller.signal,
        })).rejects.toMatchObject({ name: "TaskCancellationIncompleteError", data: { handle: "mission.abort" } })

        await waitUntil(() => currentMissionExecutionClosure(mission.id)?.state === "closed", "Mission close takeover")
        const resumed = currentMissionExecutionClosure(mission.id)
        expect(resumed).toMatchObject({ state: "closed", operationID: owners[0]!.operationID, requestID })
        expect(owners).toEqual([
          { operationID: resumed!.operationID, child: "running" },
          { operationID: resumed!.operationID, child: "running" },
        ])
        expect(requireTask(taskID).activity_status).toBe("inactive")
        expect(Database.use(db => latestSettledTaskStopWaveInTransaction(db, taskID))).toMatchObject({
          requestEventID: expect.any(String), settledEventID: expect.any(String),
        })
      },
    })
  })

  test("cancels active Mission children in fixed batches across a large terminal history", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("bounded-child-cancellation")
        const terminalTaskIDs: string[] = []
        for (let index = 0; index < 70; index += 1) {
          terminalTaskIDs.push(await seedMissionChild(mission, `terminal-${index}`, true))
        }
        const activeTaskIDs: string[] = []
        for (let index = 0; index < 9; index += 1) {
          activeTaskIDs.push(await seedMissionChild(mission, `active-${index}`, false))
        }

        const firstPage = Database.use(db => listActiveMissionTaskIDsPageInTransaction(db, {
          projectID: mission.projectID, missionID: mission.missionID, sessionID: mission.id, limit: 4,
        }))
        const firstIDs = [...terminalTaskIDs, ...activeTaskIDs].sort().slice(0, 4)
        expect(firstPage).toEqual({ taskIDs: firstIDs.filter(id => activeTaskIDs.includes(id)), next: firstIDs[3] })

        let activeCancellations = 0
        let maximumActiveCancellations = 0
        const releases: Array<() => void> = []
        using _capacity = MissionClosingEffectsTestHooks.installBeforeChildTaskCancellation(async () => {
          activeCancellations += 1
          maximumActiveCancellations = Math.max(maximumActiveCancellations, activeCancellations)
          await new Promise<void>((resolve) => releases.push(resolve))
          activeCancellations -= 1
        })

        const closing = closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID: "bounded-child-cancellation:close",
          provenance: {
            kind: "request",
            surface: "api",
            reason: "Close through fixed Mission child cancellation batches",
          },
          signal: AbortSignal.timeout(30_000),
        })
        const observedBatchSizes: number[] = []
        for (const expectedSize of [4, 4, 1]) {
          await waitUntil(() => releases.length >= expectedSize, `Mission child cancellation batch ${observedBatchSizes.length + 1}`)
          observedBatchSizes.push(releases.length)
          const currentBatch = releases.splice(0)
          for (const release of currentBatch) release()
        }
        const closed = await closing

        expect({
          closureState: closed.state,
          observedBatchSizes,
          maximumActiveCancellations,
          activeOutcomes: activeTaskIDs.map((taskID) => ({
            activity: requireTask(taskID).activity_status,
            stopped: Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID)?.settledEventID)),
          })),
          terminalOutcomes: terminalTaskIDs.map((taskID) => ({
            activity: requireTask(taskID).activity_status,
            stopped: Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID)?.settledEventID)),
          })),
          childCount: listMissionTasks({
            projectID: mission.projectID,
            missionID: mission.missionID,
            sessionID: mission.id,
          }).length,
        }).toEqual({
          closureState: "closed",
          observedBatchSizes: [4, 4, 1],
          maximumActiveCancellations: 4,
          activeOutcomes: Array.from({ length: 9 }, () => ({ activity: "inactive", stopped: true })),
          terminalOutcomes: Array.from({ length: 70 }, () => ({ activity: "inactive", stopped: false })),
          childCount: 79,
        })
      },
    })
  }, 120_000)

  test("returns a typed closure result when closing commits before the stale opened Task insert", async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const { mission } = await missionFixture("close-first")
        const commit = barrier()
        using _persist = TaskCreationCommitTestHooks.installBeforePersist(async () => {
          commit.arrive()
          await commit.released
        })
        const creating = executeMissionPanelCreateTask(mission, "close-first")
        await commit.arrived
        const closed = await closeMissionExecutionOperation({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.abort",
          requestID: "close-first:close",
          provenance: {
            kind: "request",
            surface: "api",
            reason: "Close before the stale Mission Task insertion",
          },
          signal: AbortSignal.timeout(20_000),
        })

        let result: { kind: "typed_closure"; state: string; eventID: string } | undefined
        try {
          commit.release()
          await creating
        } catch (error) {
          if (!MissionTaskCreationClosureError.isInstance(error)) throw error
          const data = error.toObject().data
          result = {
            kind: "typed_closure",
            state: data.currentState,
            eventID: data.currentClosureEventID!,
          }
        }

        expect({
          closedState: closed.state,
          result,
          missionChildren: listMissionTasks({
            projectID: mission.projectID,
            missionID: mission.missionID,
            sessionID: mission.id,
          }).map((task) => task.id),
        }).toEqual({
          closedState: "closed",
          result: {
            kind: "typed_closure",
            state: "closed",
            eventID: closed.eventID,
          },
          missionChildren: [],
        })
      },
    })
  }, 120_000)
})
