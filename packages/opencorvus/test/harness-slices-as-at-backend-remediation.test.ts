import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { BuildAgent } from "@/build/agent"
import { buildTerminalFactObservationID } from "@/build/terminal-fact-publication"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { buildObservationCleanupRowsForTask } from "@/engine/build-observation-cleanup"
import { taskCancellationAuthorityExecutionErrorInTransaction } from "@/engine/cancellation-projection"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { listMailbox } from "@/engine/mailbox"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { File } from "@/file"
import { readProjectDirectoryTree } from "@/file/project-directory-tree"
import { Identifier } from "@/id/id"
import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import {
  awaitTaskMessageProtocolBridgeIdle,
  ensureTaskMessageProtocolBridge,
} from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { ProtocolStore } from "@/protocol/store"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { QuickNoteRoutes } from "@/quicknote/routes"
import { MAX_CONTENT_LENGTH, QuickNoteContent } from "@/quicknote/text-processor"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionEvents, sessionErrorNotify } from "@/session/events"
import { Message } from "@/session/message"
import {
  ExecutionCancellationError,
  createExecutionCancellationOrigin,
  isOperatorInitiatedCancellation,
} from "@/session/prompt/cancellation"
import { SessionProcessor } from "@/session/processor"
import { sessionLifecycleOrderKey } from "@/session/status"
import { Database, eq } from "@/storage/db"
import { compileBoard } from "@/workbench/board"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { withPreparedProcessorStep } from "./fixture/prepared-stream"

const modelRef = { providerID: "test", modelID: "as-at-contract" }
const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "base",
  version: "2026.08.06.1",
  packageDigest: "a".repeat(64),
}

function testProviderModel(): ProviderType.Model {
  return {
    id: modelRef.modelID,
    providerID: modelRef.providerID,
    name: "AS-AT Contract Model",
    api: { id: modelRef.modelID, npm: "@ai-sdk/anthropic", url: "https://as-at.test.invalid" },
    status: "active",
    headers: {},
    options: {},
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 100_000, input: 90_000, output: 4_096 },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    release_date: "2026-12-27",
  } as ProviderType.Model
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Slices AS-AT backend positive contracts (AS-01 to AS-06)", () => {
  test("AS-01: cancelling a Build worker settles observation cleanup without publishing a collect-git-workspace infrastructure failure", async () => {
    await using project = await memoryProject("as01-build-cancel")
    const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testProviderModel())
    const controller = new AbortController()
    const cancellation = new ExecutionCancellationError({
      source: "session_prompt",
      message: "AS operator stop",
      origin: createExecutionCancellationOrigin({
        actor: "user",
        source: "task.cancel",
        surface: "api",
        requestID: "req_as01_stop",
        reason: "AS operator stop",
      }),
    })
    const processorSpy = spyOn(
      SessionProcessor as {
        create(
          input: Parameters<typeof SessionProcessor.create>[0],
        ): Pick<SessionProcessor.Info, "message" | "process" | "partFromToolCall">
      },
      "create",
    ).mockImplementation((input) => {
      const assistant = input.assistantMessage
      return {
        message: assistant,
        partFromToolCall: () => undefined,
        process: withPreparedProcessorStep(async () => {
          controller.abort(cancellation)
          throw cancellation
        }),
      }
    })
    try {
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          await Config.updateProjectPatch({
            prompt_profile: { active: "base" },
            model: `${modelRef.providerID}/${modelRef.modelID}`,
            provider: {
              [modelRef.providerID]: {
                npm: testProviderModel().api.npm,
                api: testProviderModel().api.url,
                options: { apiKey: "owned-as-at-test-participant" },
                models: {
                  [modelRef.modelID]: {
                    name: testProviderModel().name,
                    limit: testProviderModel().limit,
                  },
                },
              },
            },
          })
          const effectiveConfig = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
            prompt_profile: { active: "base" },
            model: `${modelRef.providerID}/${modelRef.modelID}`,
          })
          const resolvedPackageRevision = await PromptProfileResolver.resolveActivePackageRevision({
            projectDirectory: Instance.project.worktree,
            config: effectiveConfig,
          })
          const skillProjection = await PromptProfileResolver.resolveSkillProjection({
            projectDirectory: Instance.project.worktree,
            config: effectiveConfig,
            packageRevision: resolvedPackageRevision,
          })
          const projectedAgent = skillProjection.projectedAgents.find(
            (candidate) => candidate.identity.agentID === "base-developer",
          )!
          const workflow = selectedWorkflowBinding({
            projection: { packageRevision: resolvedPackageRevision, virtualWorkflows: projectedAgent.virtualWorkflows },
            workflowID: "planner-parallel-delivery",
          })
          const taskID = Identifier.ascending("task")
          const root = Session.prepareRootNext({
            kind: "root",
            directory: Instance.directory,
            title: "AS-01 Build Cancel",
            metadata: { configOverlay: { prompt_profile: { active: resolvedPackageRevision.id } } },
          })
          const now = Date.now()
          const taskRequest = "Verify build cancel cleanup"
          persistEstablishedTask({
            taskID,
            rootSession: root,
            now,
            title: "AS-01 Build Cancel",
            request: taskRequest,
            productPillar: "code",
            source: "test",
            priority: "normal",
            metadata: {},
            projectID: Instance.project.id,
            packageRevision: resolvedPackageRevision,
            executionCapsuleBinding: await prepareTaskProcessBinding({
              mode: "native",
              taskID,
              projectID: Instance.project.id,
              rootDirectory: Instance.directory,
              packageRevisionSHA256: resolvedPackageRevision.packageDigest,
              timeCreated: now,
            }),
          })
          const dispatchID = Identifier.ascending("artifact")
          const buildSessionID = Identifier.deterministic("session", `as01-build-cancel\0${dispatchID}`)
          const dispatchTurn = {
            kind: "initial" as const,
            current_dispatch_id: dispatchID,
            workflow_binding: workflow,
            workflow_node_id: projectedAgent.identity.agentID,
            workflow_occurrence_id: dispatchID,
            delivery_slice_revision_ids: [],
            evidence_locators: [],
            task_authority: {
              task_id: taskID,
              root_session_id: root.id,
              request_sha256: taskRequestSHA256(taskRequest),
              initial_control_text_parts: [],
            },
          }
          recordTestDispatchLineage({
            origin: createDispatchLineageOrigin({
              dispatchID,
              taskID,
              orchestratorSessionID: root.id,
              orchestratorMessageID: Identifier.ascending("message"),
              toolPartID: Identifier.ascending("part"),
              toolCallID: Identifier.ascending("call"),
              targetAgentID: projectedAgent.identity.agentID,
              projectedWorkerIdentity: projectedAgent.identity,
              workScope: { kind: "task" },
              workflowBinding: workflow,
              workflowNodeID: projectedAgent.identity.agentID,
              adapterInput: { goal_ids: [], reason: "Verify build cancel cleanup" },
            }),
            childSessionID: buildSessionID,
          })
          const observationID = buildTerminalFactObservationID({ taskID, dispatchID })

          const caught = await BuildAgent.run({
            agentID: "base-developer",
            packageRevision: resolvedPackageRevision,
            newSessionID: buildSessionID,
            dispatchTurn,
            taskID,
            workScope: { kind: "task" },
            message: { text: "implement fixture", attachmentRefs: [] },
            parentSessionID: root.id,
            workDir: project.path,
            signal: controller.signal,
          }).catch((error) => error)

          expect(caught).toBeInstanceOf(ExecutionCancellationError)
          expect((caught as ExecutionCancellationError).origin.reason).toBe("AS operator stop")

          const infraArtifacts = Database.use((db) =>
            db
              .select({ id: EngineArtifactTable.id, kind: EngineArtifactTable.kind })
              .from(EngineArtifactTable)
              .where(eq(EngineArtifactTable.task_id, taskID))
              .all(),
          ).filter((row) => row.kind === "task-infrastructure-error")
          const infraEvents = ProtocolStore.listTaskEvents(taskID).filter(
            (event) => event.type === "task.infrastructure.failed",
          )
          const cleanupRows = buildObservationCleanupRowsForTask(taskID)

          expect(infraArtifacts).toEqual([])
          expect(infraEvents).toEqual([])
          expect(cleanupRows).toEqual([
            expect.objectContaining({
              observation_id: observationID,
              status: "complete",
              attempts: 1,
              last_error: null,
            }),
          ])
        },
      })
    } finally {
      processorSpy.mockRestore()
      providerSpy.mockRestore()
    }
  }, 30_000)

  test("AS-02: all File mutation responses and file.edited events emit canonical forward-slash workspace paths", async () => {
    await using project = await memoryProject("as02-file-wire-paths")
    await fs.mkdir(path.join(project.path, "citrus"), { recursive: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const editedPaths: string[] = []
        let notifyWaiter: (() => void) | undefined
        const waitForEdited = async (expectedCount: number) => {
          while (editedPaths.length < expectedCount) {
            await new Promise<void>((resolve) => {
              notifyWaiter = resolve
            })
          }
        }
        const unsubscribe = Bus.subscribe(File.Event.Edited, ({ properties }) => {
          editedPaths.push(properties.file)
          notifyWaiter?.()
          notifyWaiter = undefined
        })
        try {
          const uploaded = await File.upload({
            targetDir: "citrus",
            files: [{ name: "signal.txt", contentBase64: Buffer.from("ASd").toString("base64") }],
          })
          expect(uploaded).toEqual([{ name: "signal.txt", path: "citrus/signal.txt", bytes: 3 }])
          await waitForEdited(1)

          const loaded = await File.read("citrus\\signal.txt")
          const saved = await File.writeText("citrus\\signal.txt", "AS2", loaded.revision!)
          expect(saved.content).toBe("AS2")
          await waitForEdited(2)

          const created = await File.create({
            path: "citrus\\🍊.txt",
            type: "file",
            content: "orange",
          })
          expect(created.path).toBe("citrus/🍊.txt")
          await waitForEdited(3)

          const copied = await File.copy({
            expectedEntryKind: created.entryKind,
            expectedEntryIdentity: created.entryIdentity,
            path: "citrus\\🍊.txt",
            newPath: "citrus\\复印.txt",
          })
          expect({ sourcePath: copied.sourcePath, path: copied.path }).toEqual({
            sourcePath: "citrus/🍊.txt",
            path: "citrus/复印.txt",
          })
          await waitForEdited(4)

          const moved = await File.move({
            path: "citrus\\复印.txt",
            newPath: "citrus\\移动.txt",
            expectedEntryIdentity: copied.node.entryIdentity,
            expectedEntryKind: copied.node.entryKind,
          })
          expect({ previousPath: moved.previousPath, path: moved.path }).toEqual({
            previousPath: "citrus/复印.txt",
            path: "citrus/移动.txt",
          })
          await waitForEdited(6)

          const removed = await File.remove({
            path: "citrus\\移动.txt",
            expectedEntryIdentity: moved.node.entryIdentity,
            expectedEntryKind: moved.node.entryKind,
          })
          expect(removed).toEqual({ path: "citrus/移动.txt" })
          await waitForEdited(7)

          expect(editedPaths).toEqual([
            "citrus/signal.txt",
            "citrus/signal.txt",
            "citrus/🍊.txt",
            "citrus/复印.txt",
            "citrus/复印.txt",
            "citrus/移动.txt",
            "citrus/移动.txt",
          ])
        } finally {
          unsubscribe()
        }
      },
    })
  }, 30_000)

  test("AS-03: POST /task preflight returns the same structured validation issues as POST /global/tasks before directory preparation", async () => {
    await using project = await memoryProject("as03-preflight")
    const nonGitMissing = path.join(project.path, "never-created-dir")
    const payload = JSON.stringify({ productPillar: "work", promptProfile: "base", request: " " })
    const app = Server.App()

    const [projectRes, globalRes] = await Promise.all([
      app.request(`/task?directory=${encodeURIComponent(nonGitMissing)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      }),
      app.request("/global/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      }),
    ])

    expect(projectRes.status).toBe(400)
    expect(globalRes.status).toBe(400)
    const projectJson = await projectRes.json()
    const globalJson = await globalRes.json()

    expect(projectJson).toEqual(globalJson)
    expect(projectJson).toEqual({
      data: { message: "Request validation failed" },
      error: [
        {
          code: "custom",
          path: ["request"],
          message: "Task request must be non-empty unless attachments are provided",
        },
      ],
      success: false,
    })
    const statAfter = await fs.stat(nonGitMissing).catch(() => null)
    expect(statAfter).toBeNull()
  }, 30_000)

  test("AS-04: operator cancellations classify as tier 3, retain technical diagnostics, and project user reason across board and mailbox", async () => {
    await using project = await memoryProject("as04-operator-cancel")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "AS-04 Cancel Projection",
          metadata: { configOverlay: { prompt_profile: { active: "base" } } },
        })
        const now = Date.now()
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "AS-04 Cancel Projection",
          request: "Check operator cancellation tier and summary",
          productPillar: "code",
          source: "test",
          priority: "normal",
          metadata: {},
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
        ensureTaskMessageProtocolBridge()

        const stopRequest = Database.immediateTransaction(() =>
          EngineProtocol.emitInTransaction(
            Event.TaskStopRequested,
            {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 1,
              actor: "user",
              surface: "api",
              reason: "AS stop rootStop",
              summary: "AS stop rootStop",
            },
            { source: "task.cancel", target: "task", correlationID: "req_as04_root_stop" },
          ),
        )

        const fenceCancellation = Database.use((db) =>
          taskCancellationAuthorityExecutionErrorInTransaction(db, taskID, "Task-root activation act_test123"),
        )!
        expect(fenceCancellation).toBeInstanceOf(ExecutionCancellationError)
        expect(fenceCancellation.message).toBe("AS stop rootStop")
        expect(fenceCancellation.diagnostic).toBe(
          `Task-root activation act_test123 is inapplicable under Task ${taskID} stop ${stopRequest.id}`,
        )
        expect(isOperatorInitiatedCancellation(fenceCancellation.origin)).toBe(true)

        const abortedError = Message.fromError(fenceCancellation, { providerID: "test" })
        expect(abortedError).toMatchObject({
          name: "MessageAbortedError",
          data: {
            message: "AS stop rootStop",
            diagnostic: `Task-root activation act_test123 is inapplicable under Task ${taskID} stop ${stopRequest.id}`,
            cancellation: {
              actor: "user",
              source: "task.cancel",
              reason: "AS stop rootStop",
              causationEventID: stopRequest.id,
            },
          },
        })
        expect(sessionErrorNotify(abortedError)).toEqual({ tier: 3 })

        const genuineError = Message.fromError(new Error("Upstream gateway 503"), { providerID: "test" })
        expect(sessionErrorNotify(genuineError)).toEqual({ tier: 1 })
        expect(BusEvent.resolveNotify(SessionEvents.Error.type, { error: abortedError })).toEqual({ tier: 3 })
        expect(BusEvent.resolveNotify(SessionEvents.Error.type, { error: genuineError })).toEqual({ tier: 1 })

        await Bus.publish(SessionEvents.Error, {
          sessionID: root.id,
          orderKey: sessionLifecycleOrderKey(root.id),
          error: abortedError,
        })
        await Bus.publish(SessionEvents.Error, {
          sessionID: root.id,
          orderKey: sessionLifecycleOrderKey(root.id),
          error: genuineError,
        })
        await awaitTaskMessageProtocolBridgeIdle()

        const mailbox = listMailbox({ view: "active" })
        expect(mailbox.items.map((item) => ({ eventType: item.eventType, attention: item.attention, body: item.body }))).toEqual([
          { eventType: "session.error", attention: true, body: "Error: Upstream gateway 503" },
        ])

        const board = compileBoard({ taskID })
        const cancelIncident = board.processIncidents.find(
          (item) => item.source === "session_stream" && item.errorName === "MessageAbortedError",
        )
        expect(cancelIncident).toMatchObject({
          errorName: "MessageAbortedError",
          message: "AS stop rootStop",
        })
      },
    })
  }, 30_000)

  test("AS-05: readProjectDirectoryTree and debug rg tree reject negative and fractional limits while preserving zero semantics", async () => {
    await using project = await memoryProject("as05-tree-limit")
    await fs.mkdir(path.join(project.path, "citrus"), { recursive: true })
    await fs.mkdir(path.join(project.path, "orange"), { recursive: true })

    expect(await readProjectDirectoryTree({ cwd: project.path, limit: 0 })).toBe("[2 truncated]")
    expect(await readProjectDirectoryTree({ cwd: project.path, limit: 1 })).toBe("citrus\n[1 truncated]")
    await expect(readProjectDirectoryTree({ cwd: project.path, limit: -1 })).rejects.toThrow(
      "Directory tree limit must be a non-negative integer, got -1",
    )
    await expect(readProjectDirectoryTree({ cwd: project.path, limit: 1.5 })).rejects.toThrow(
      "Directory tree limit must be a non-negative integer, got 1.5",
    )

    const cliEntry = path.resolve(import.meta.dir, "../src/index.ts")
    const runTree = (limit: string) =>
      Bun.spawnSync({
        cmd: [process.execPath, "run", cliEntry, "debug", "rg", "tree", "--limit", limit],
        cwd: project.path,
        stdout: "pipe",
        stderr: "pipe",
      })
    const neg = runTree("-1")
    const frac = runTree("1.5")
    expect(neg.exitCode).toBe(1)
    expect(neg.stderr.toString()).toContain("Invalid --limit value: -1 (must be a non-negative integer)")
    expect(frac.exitCode).toBe(1)
    expect(frac.stderr.toString()).toContain("Invalid --limit value: 1.5 (must be a non-negative integer)")
  }, 30_000)

  test("AS-06: QuickNoteContent keeps OpenAPI pattern and reports exactly one issue for empty, blank, surrogate, or oversize content", async () => {
    const schema = z.toJSONSchema(QuickNoteContent) as { pattern?: string; maxLength?: number }
    expect(schema.pattern).toBe("\\S")
    expect(schema.maxLength).toBe(MAX_CONTENT_LENGTH)

    const app = QuickNoteRoutes()
    for (const content of ["", "   \n\t ", "\u3000  "]) {
      const response = await app.request("/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content }),
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({
        data: { message: "Request validation failed" },
        error: [
          {
            code: "invalid_format",
            path: ["content"],
            message: "Content must contain non-whitespace text",
          },
        ],
        success: false,
      })
    }

    const oversize = await app.request("/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "🍐".repeat(MAX_CONTENT_LENGTH + 1) }),
    })
    expect(oversize.status).toBe(400)
    expect(await oversize.json()).toEqual({
      data: { message: "Request validation failed" },
      error: [
        {
          code: "custom",
          path: ["content"],
          message: `Content must be at most ${MAX_CONTENT_LENGTH} Unicode code points`,
        },
      ],
      success: false,
    })

    const surrogate = QuickNoteContent.safeParse("broken \uDC00 note")
    expect(surrogate.success).toBe(false)
    if (!surrogate.success) {
      expect(surrogate.error.issues).toEqual([
        expect.objectContaining({
          code: "custom",
          message: "Content must be well-formed Unicode",
        }),
      ])
    }
  }, 30_000)
})
