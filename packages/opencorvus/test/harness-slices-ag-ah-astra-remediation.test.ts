import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { tmpdir } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Server } from "../src/server/server"
import { generateOpenApi } from "../src/server/openapi"
import { AppRoutes, resetAppRouteFactoriesForOpenApi } from "../src/server/routes/app"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Question } from "../src/question"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Filesystem } from "../src/util/filesystem"
import { Config } from "../src/config/config"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../src/id/id"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { requireTask } from "../src/engine/store"
import { selectedWorkflowBinding } from "../src/engine/workflow-binding"
import { createDispatchLineageOrigin } from "../src/engine/dispatch-lineage"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { WorkerTurnDescriptor } from "../src/agent/worker-turn-descriptor"
import { taskRequestSHA256 } from "../src/orchestrator/dispatch-turn-projection"
import { EngineProtocol } from "../src/engine/protocol"
import { Event } from "../src/engine/model"
import { executionLifecycleOrderKey } from "../src/session/status"
import { reconcileTerminalAgentLifecycleDelivery, TestHooks as TaskControlTestHooks } from "../src/engine/task-root-ingress-delivery"
import { ProtocolStore } from "../src/protocol/store"
import { EngineArtifactTable } from "../src/engine/engine.sql"

setDefaultTimeout(30_000)

function removeProjectRowsForPaths(directories: readonly string[]) {
  const targets = new Set(directories.map((dir) => Filesystem.normalizeForCompare(Filesystem.resolve(dir))))
  Database.transaction((db) => {
    for (const row of db.select().from(ProjectTable).all()) {
      const matchesWorktree = targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)))
      const matchesSandbox = (row.sandboxes ?? []).some((sandbox) =>
        targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(sandbox))),
      )
      if (matchesWorktree || matchesSandbox) {
        db.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
      }
    }
  })
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function seedDispatchedWorker(projectPath: string, options?: { emitStopBeforeAbort?: boolean }) {
  const config = Config.Info.parse({ prompt_profile: { active: "base" } })
  const scheduler = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory: projectPath, config })
  const worker = await PromptProfileResolver.resolveWorkerCapability({
    projectDirectory: projectPath,
    config,
    packageRevision: scheduler.packageRevision,
    agentID: "base-developer",
  })
  const taskID = Identifier.ascending("task")
  const root = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "AH-03 stop vs failure",
    metadata: { configOverlay: { prompt_profile: { active: scheduler.packageRevision.id } } },
  })
  const now = Date.now()
  persistTask({
    taskID,
    rootSession: root,
    now,
    title: "AH-03 stop vs failure",
    request: "Verify operator cancellation never emits infrastructure failure",
    productPillar: "code",
    source: "test",
    priority: "normal",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision: scheduler.packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: scheduler.packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  const task = requireTask(taskID)
  const child = await Session.create({
    kind: worker.identity.sessionKind,
    parentID: root.id,
    title: "Detached worker",
  })
  const dispatchID = Identifier.ascending("artifact")
  const orchestratorMessageID = Identifier.ascending("message")
  const workflowBinding = selectedWorkflowBinding({
    projection: { packageRevision: scheduler.packageRevision, virtualWorkflows: scheduler.virtualWorkflows },
    workflowID: null,
  })
  const lineage = recordTestDispatchLineage(
    {
      origin: createDispatchLineageOrigin({
        dispatchID,
        taskID,
        orchestratorSessionID: task.session_id!,
        orchestratorMessageID,
        toolPartID: Identifier.ascending("part"),
        toolCallID: Identifier.ascending("call"),
        targetAgentID: worker.identity.agentID,
        projectedWorkerIdentity: worker.identity,
        workScope: { kind: "task" },
        workflowBinding,
        workflowNodeID: null,
        adapterInput: {},
      }),
      childSessionID: child.id,
    },
    { joinLiveness: true },
  )
  const inputMessage = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: child.id,
    role: "user",
    author: "orchestrator",
    agent: worker.identity.agentID,
    model: { providerID: "test", modelID: "test-model" },
    time: { created: now + 1 },
  })
  const controlText = `Execute dispatch ${dispatchID}`
  const controlPart = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: child.id,
    messageID: inputMessage.id,
    type: "text",
    text: controlText,
  })
  WorkerTurnDescriptor.create({
    sessionID: child.id,
    payload: {
      identity: worker.identity,
      expertSquadID: scheduler.packageRevision.id,
      packageRevision: scheduler.packageRevision,
      model: { selection: "explicit", providerID: "test", modelID: "test-model" },
      prompt: { systemMode: "complete", systemSha256: "c".repeat(64) },
      tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
      output: { format: "text", resultMode: "reply" },
      lifecycle: { taskID, workScope: { kind: "task" } },
      messageAuthority: {
        user_message_id: inputMessage.id,
        control_text_parts: [{ part_id: controlPart.id, text_sha256: taskRequestSHA256(controlText) }],
      },
      dispatchTurn: {
        kind: "initial",
        current_dispatch_id: dispatchID,
        workflow_binding: workflowBinding,
        workflow_node_id: null,
        workflow_occurrence_id: dispatchID,
        delivery_slice_revision_ids: [],
        evidence_locators: [],
        task_authority: {
          task_id: taskID,
          root_session_id: root.id,
          request_sha256: taskRequestSHA256(task.request),
          initial_control_text_parts: [],
        },
      },
    },
  })
  if (options?.emitStopBeforeAbort) {
    const requestEvent = await EngineProtocol.emit(
      Event.TaskStopRequested,
      {
        taskID,
        actor: "user",
        surface: "overlay.composer_stop",
        stopped_through_epoch: 1,
        stopped_through_sequence: 100,
        summary: "Stop requested: Operator stopped the active task from the composer",
        reason: "Operator stopped the active task from the composer",
      },
      { sessionID: root.id, source: "task.cancel" },
    )
    await EngineProtocol.emit(
      Event.TaskStopSettled,
      {
        taskID,
        stopped_through_epoch: 1,
        stopped_through_sequence: 100,
        summary: "Task stopped",
        reason: "Operator stopped the active task from the composer",
      },
      { sessionID: root.id, source: "task.cancel", causationID: requestEvent.id },
    )
  }
  await ProtocolStore.appendEvent({
    kind: "event",
    type: "agent.execution.lifecycle",
    aggregate: "task",
    aggregate_id: taskID,
    task_id: null,
    session_id: child.id,
    source: "slices-ag-ah-test",
    order_key: executionLifecycleOrderKey(child.id, inputMessage.id),
    payload: {
      inputMessageID: inputMessage.id,
      status: {
        type: "terminal",
        reason: "aborted",
        error: "Operator stopped the active task from the composer",
      },
    },
  })
  await Database.awaitEffectIdle(30_000)
  return { taskID, root, child, dispatchID, lineage }
}

describe("Slices AG-AH Astra real-machine remediation contracts", () => {
  test("AG-01, AG-02, AG-04: OpenAPI documents PATCH /config ProviderModelNotFoundError, built-in opencorvus refresh scope, and x-opencorvus-directory header", async () => {
    const spec = await generateOpenApi({ AppRoutes, resetAppRouteFactoriesForOpenApi })
    const paths = (spec.paths ?? {}) as Record<string, Record<string, {
      summary?: string
      description?: string
      parameters?: Array<{ name?: string; in?: string; description?: string }>
      responses?: Record<string, unknown>
    }>>

    // AG-01: PATCH /config declares ProviderModelNotFoundError in 400 schema
    const configPatch400 = JSON.stringify(paths["/config"]?.patch?.responses?.["400"])
    expect(configPatch400).toContain("ProviderModelNotFoundError")

    // AG-02: Both provider model refresh routes explicitly document built-in opencorvus scope and discover-models alternative
    const projectRefresh = paths["/provider/models/refresh"]?.post
    const globalRefresh = paths["/global/providers/models/refresh"]?.post
    expect(projectRefresh?.summary).toContain("built-in opencorvus")
    expect(projectRefresh?.description).toContain("POST /provider/discover-models")
    expect(globalRefresh?.summary).toContain("built-in opencorvus")
    expect(globalRefresh?.description).toContain("POST /global/providers/discover-models")

    // AG-04: Project-scoped operations declare both ?directory= query and x-opencorvus-directory header parameters
    const configGetParams = paths["/config"]?.get?.parameters ?? []
    const queryParam = configGetParams.find((p) => p.in === "query" && p.name === "directory")
    const headerParam = configGetParams.find((p) => p.in === "header" && p.name === "x-opencorvus-directory")
    expect(queryParam).toBeDefined()
    expect(headerParam).toBeDefined()
    expect(queryParam?.description).toContain("DirectoryRequiredError")
    expect(headerParam?.description).toContain("DirectoryRequiredError")

    const sessionListHeader = (paths["/session"]?.get?.parameters ?? []).find(
      (p) => p.in === "header" && p.name === "x-opencorvus-directory",
    )
    expect(sessionListHeader?.description).toContain("DirectoryRequiredError")

    // AG-03: Question reply/reject OpenAPI contract documents 410 QuestionRequestAbandonedError and lifetime semantics
    const questionList = paths["/question"]?.get
    const questionReply = paths["/question/{requestID}/reply"]?.post
    const questionReject = paths["/question/{requestID}/reject"]?.post
    expect(questionList?.description).toContain("question.abandoned")
    expect(JSON.stringify(questionReply?.responses?.["410"])).toContain("QuestionRequestAbandonedError")
    expect(JSON.stringify(questionReject?.responses?.["410"])).toContain("QuestionRequestAbandonedError")
  })

  test("AG-03: replying or rejecting an infrastructure-abandoned question returns 410 QuestionRequestAbandonedError while unknown IDs remain 404 NotFoundError", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const requestID = await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "AG-03 abandoned question" })
          const pendingPromise = Question.ask({
            sessionID: session.id,
            expireOnDeadline: false,
            questions: [
              {
                header: "Choice",
                question: "Pick one?",
                options: [{ value: "a", label: "A", description: "Option A" }],
              },
            ],
          }).catch(() => undefined)
          let id = ""
          for (let attempt = 0; attempt < 50; attempt++) {
            const list = await Question.list()
            const found = list.find((item) => item.sessionID === session.id)
            if (found) {
              id = found.id
              break
            }
            await Bun.sleep(10)
          }
          expect(id).toBeTruthy()
          await Question.abandon({ requestID: id, error: new Error("ProcessExecutionInterruptedError") })
          await pendingPromise
          return id
        },
      })

      const app = Server.App()
      const headers = { "content-type": "application/json", "x-opencorvus-directory": dir.path }

      const replyAbandoned = await app.request(`/question/${requestID}/reply`, {
        method: "POST",
        headers,
        body: JSON.stringify({ answers: [["a"]] }),
      })
      expect(replyAbandoned.status).toBe(410)
      const replyBody = (await replyAbandoned.json()) as {
        name: string
        data: { requestID: string; origin: string; timeResolved: number }
      }
      expect(replyBody.name).toBe("QuestionRequestAbandonedError")
      expect(replyBody.data.requestID).toBe(requestID)
      expect(replyBody.data.origin).toBe("infrastructure")
      expect(replyBody.data.timeResolved).toBeGreaterThan(0)

      const rejectAbandoned = await app.request(`/question/${requestID}/reject`, {
        method: "POST",
        headers,
      })
      expect(rejectAbandoned.status).toBe(410)
      const rejectBody = (await rejectAbandoned.json()) as { name: string }
      expect(rejectBody.name).toBe("QuestionRequestAbandonedError")

      const unknownReply = await app.request("/question/que_nonexistent_ag03/reply", {
        method: "POST",
        headers,
        body: JSON.stringify({ answers: [["a"]] }),
      })
      expect(unknownReply.status).toBe(404)
      const unknownBody = (await unknownReply.json()) as { name: string }
      expect(unknownBody.name).toBe("NotFoundError")
    } finally {
      Server.resetProjectRoutesAppForTest()
      await Instance.disposeAll()
      removeProjectRowsForPaths([dir.path])
    }
  })

  test("AH-03: stopped Task worker abort settles without task.infrastructure.failed while an active Task in another Project still records genuine failure", async () => {
    await using projectA = await memoryProject("ah03-stopped")
    await using projectB = await memoryProject("ah03-active")

    const stopped = await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const seeded = await seedDispatchedWorker(projectA.path, { emitStopBeforeAbort: true })
        const delivery = await reconcileTerminalAgentLifecycleDelivery({
          taskID: seeded.taskID,
          sessionID: seeded.child.id,
          dispatchID: seeded.dispatchID,
        })
        const infraEvent = ProtocolStore.latestTaskEvent(seeded.taskID, "task.infrastructure.failed")
        const infraArtifacts = Database.use((db) =>
          db
            .select({ id: EngineArtifactTable.id, kind: EngineArtifactTable.kind })
            .from(EngineArtifactTable)
            .where(eq(EngineArtifactTable.task_id, seeded.taskID))
            .all()
            .filter((row) => row.kind === "task-infrastructure-error"),
        )
        return { delivery, infraEvent, infraArtifacts }
      },
    })

    expect(stopped.delivery).toBe("already_delivered")
    expect(stopped.infraEvent).toBeUndefined()
    expect(stopped.infraArtifacts).toEqual([])

    const activePeer = await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const seeded = await seedDispatchedWorker(projectB.path)
        const delivery = await reconcileTerminalAgentLifecycleDelivery({
          taskID: seeded.taskID,
          sessionID: seeded.child.id,
          dispatchID: seeded.dispatchID,
        })
        const infraEvent = ProtocolStore.latestTaskEvent(seeded.taskID, "task.infrastructure.failed")
        return { delivery, infraEvent }
      },
    })

    expect(activePeer.delivery).toBe("delivered")
    expect(activePeer.infraEvent?.type).toBe("task.infrastructure.failed")
  })
})
