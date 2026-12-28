import { controlledProviderDefinition, registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { afterEach, describe, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import { sql } from "drizzle-orm"
import { BusPublicationOutboxTable } from "../src/bus/bus.sql"
import { EngineTaskRootIngressTable, EngineTaskTable } from "../src/engine/engine.sql"
import { TaskAccepted, TaskMessageResult } from "../src/engine/model-task"
import { rewindTask, taskRewindCursor } from "../src/engine/rewind"
import { requireTask } from "../src/engine/store"
import { taskRootIngressDispositionInTransaction } from "../src/engine/task-root-ingress-disposition"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Config } from "../src/config/config"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { ProtocolStore } from "../src/protocol/store"
import { Session } from "../src/session"
import { Server } from "../src/server/server"
import { Database, and, eq } from "../src/storage/db"
import { EngineService } from "../src/task-api"
import { TestHooks as TaskControlTestHooks } from "../src/engine/task-root-ingress-delivery"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { AttachmentStore } from "../src/storage/attachment-store"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { request } from "./fixture/openapi"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Task operator message acceptance is one transaction", () => {
  test("Task creation and follow-up accept upload receipts and replay the original identities without reopening bytes", async () => {
    await using project = await memoryProject("receipt-owner")
    await using other = await memoryProject("other-owner")
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    const upload = async (directory: string, filename: string, body: string) => {
      const response = await Server.App().request("/attachment?filename=" + filename, {
        method: "POST", headers: { "x-opencorvus-directory": directory, "content-type": "text/plain" }, body,
      })
      expect(response.status).toBe(200)
      return await response.json() as AttachmentStore.Reference
    }
    const original = await upload(project.path, "original.txt", "Task input")
    const empty = await upload(project.path, "empty.txt", "")
    const foreign = await upload(other.path, "original.txt", "Task input")
    expect(empty.size).toBe(0)
    const minimal = ({ url, mime, filename }: AttachmentStore.Reference) => ({ url, mime, filename })
    const post = (route: string, body: object) => request(project.path, "POST", route, body)
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const create = {
          requestID: "receipt-create", request: "Read this", productPillar: "code", model: "firmware/gpt-5", promptProfile: "base",
        }
        const created = await post("/task", { ...create, attachments: [original] })
        expect(created.status).toBe(202)
        const { task_id: taskID } = TaskAccepted.parse(created.body)
        const canonical = (receipt: AttachmentStore.Reference) => ({
          ...receipt, intent: "task_input" as const, source: "user-upload" as const,
        })
        expect(requireTask(taskID).attachments).toEqual([canonical(original)])

        const route = "/task/" + taskID + "/message"
        const followUp = { requestID: "receipt-message", text: "Compare with this", source: "api" }
        const send = (attachment: object) => post(route, { ...followUp, attachments: [attachment] })
        for (const [field, value] of [["sha", "0".repeat(64)], ["size", 0]] as const) {
          const message = "Attachment receipt " + field + " does not match the stored attachment."
          expect(await send({ ...minimal(original), [field]: value })).toEqual({
            status: 400, body: { success: false, data: { message }, error: [{ message }] },
          })
        }
        for (const invalid of [{ extra: "unrelated" }, { sha: "x".repeat(64) }, { size: -1 }, { size: 0.5 }]) {
          expect(await send({ ...original, ...invalid })).toMatchObject({
            status: 400, body: { success: false, data: { message: "Request validation failed" } },
          })
        }
        expect(await send(foreign)).toMatchObject({
          status: 403, body: { name: "AttachmentProjectBoundaryError", data: { url: foreign.url, expectedProjectID: Instance.project.id } },
        })
        expect(await send({ ...original, mime: "text/markdown" })).toMatchObject({
          status: 409, body: { name: "AttachmentMediaTypeConflictError", data: { publishedMime: original.mime, requestedMime: "text/markdown" } },
        })

        const accepted = await send(empty)
        expect(accepted.status).toBe(202)
        const note = TaskMessageResult.parse(accepted.body)
        expect(note.user_message!.parts.filter(part => part.type === "file")).toMatchObject([minimal(empty)])
        expect(requireTask(taskID).attachments).toEqual([canonical(original), canonical(empty)])
        for (const receipt of [original, empty]) {
          const { projectID, name } = AttachmentStore.nameFromUrl(receipt.url)!
          await writeFile(AttachmentStore.resolveAbsolute(projectID, name)!, "damaged")
        }
        for (const attachment of [minimal(original), original]) {
          expect(await post("/task", { ...create, attachments: [attachment] })).toEqual(created)
        }
        for (const attachment of [minimal(empty), empty]) {
          expect(await send(attachment)).toMatchObject({
            status: 202,
            body: { wake_status: "accepted", ingress_id: note.ingress_id, user_message: { info: { id: note.user_message!.info.id } } },
          })
        }
      },
    })
  })

  test("creation and concurrent follow-up retain every canonical URL with its own display name", async () => {
    await using project = await memoryProject("task-resource-identity")
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const bytes = Buffer.from("common text")
        const publish = (mime: string, filename: string) => AttachmentStore.write(Instance.project.id, bytes, mime, filename)
        const plain = await publish("text/plain", "published.txt")
        const markdown = await publish("text/markdown", "document.md")
        const files = [
          { url: plain.url, mime: plain.mime, filename: "note.txt" },
          { url: markdown.url, mime: markdown.mime, filename: "note.md" },
        ]
        const create = {
          request: "Read both formats", productPillar: "code" as const, model: "firmware/gpt-5", promptProfile: "base",
        }
        const initial = await EngineService.createTask(
          { ...create, requestID: "created-with-both", attachments: files }, { actor: "user" },
        )
        const taskID = await EngineService.createTask({ ...create, requestID: "follow-up-with-both" }, { actor: "user" })
        const input = { requestID: "same-bytes", source: "api", text: "Inspect both sources", attachments: files }
        const [first, replay] = await Promise.all([
          EngineService.handleTaskMessage(taskID, input),
          EngineService.handleTaskMessage(taskID, input),
        ])
        expect(replay.user_message.info.id).toBe(first.user_message.info.id)
        expect(first.user_message.parts.filter((part) => part.type === "file")).toMatchObject(files)
        const expected = files.map((file) => ({
          ...file, sha: plain.sha, size: bytes.length, source: "user-upload" as const, intent: "task_input" as const,
        }))
        expect(requireTask(initial).attachments).toEqual(expected)
        expect(requireTask(taskID).attachments).toEqual(expected)
        const renamed = { ...files[0]!, filename: "later.txt" }
        const next = await EngineService.handleTaskMessage(taskID, {
          ...input, requestID: "renamed-alias", attachments: [renamed],
        })
        expect(next.user_message.parts.filter((part) => part.type === "file")).toMatchObject([renamed])
        expect(requireTask(taskID).attachments).toEqual(expected)
        expect(await AttachmentStore.requireReference({ projectID: Instance.project.id, url: plain.url })).toEqual(plain)
      },
    })
  }, 120_000)

  test.each(["switch models and continue", ""])("one request commits message, overlay, attachment and reopened ingress together (text: %j)", async (text) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        // The orchestrator loop is out of scope: acceptance atomicity is the
        // contract under test, so ingress wakes run a no-op runner.
        using _ingressRunner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await Config.updateProjectPatch({
          provider: {
            firmware: controlledProviderDefinition("gpt-5", "http://127.0.0.1:9/v1"),
            "overlay-test-provider": controlledProviderDefinition("overlay-test-model", "http://127.0.0.1:9/v1"),
          },
        })
        const taskID = await EngineService.createTask(
          {
            requestID: `arc011-${Identifier.ascending("artifact")}`,
            request: "Accept operator messages atomically",
            productPillar: "code",
            model: "firmware/gpt-5",
            promptProfile: "base",
          },
          { actor: "user" },
        )
        const task = await EngineService.getTask(taskID)
        const overlayModel = async () => {
          const rootSession = await Session.get(task.sessionID!)
          const overlay = (rootSession.metadata as { configOverlay?: { model?: string } } | undefined)?.configOverlay
          return typeof overlay?.model === "string" ? overlay.model : undefined
        }
        const userMessageCount = async () =>
          (await Session.messages({ sessionID: task.sessionID! })).filter((m) => m.info.role === "user").length
        const baselineMessages = await userMessageCount()
        expect(await overlayModel()).toBe("firmware/gpt-5")

        const rewindAt = Date.now() + 10
        await rewindTask({ taskID, anchor: { kind: "cursorTime", cursorTime: rewindAt } })
        await EngineService.cancelTask(taskID, {
          origin: {
            actor: "user",
            source: "task.cancel",
            surface: "api",
            requestID: "test-task-message-atomic-acceptance-settle",
            reason: "Settle initial ingress before atomic operator message acceptance",
          },
        })
        await Database.awaitEffectIdle(5_000)
        const initialIngresses = Database.use((db) =>
          db
            .select({ id: EngineTaskRootIngressTable.id })
            .from(EngineTaskRootIngressTable)
            .where(eq(EngineTaskRootIngressTable.task_id, taskID))
            .all(),
        )
        const initialIngressDeadline = Date.now() + 5_000
        while (
          !Database.use((db) =>
            initialIngresses.every((ingress) =>
              Boolean(taskRootIngressDispositionInTransaction(db, { taskID, ingressID: ingress.id })),
            ),
          )
        ) {
          if (Date.now() >= initialIngressDeadline) {
            throw new Error(`Timed out waiting for Task ${taskID} initial ingress disposition`)
          }
          await Bun.sleep(5)
        }

        const footprint = async () => {
          const currentTask = Database.use((db) =>
            db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get(),
          )!
          return {
            overlay: await overlayModel(),
            attachments: currentTask.attachments ?? [],
            userMessages: await userMessageCount(),
            ingress: Database.use((db) =>
              db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, taskID)).all(),
            ),
            taskEvents: Database.use((db) =>
              db
                .select()
                .from(ProtocolEventTable)
                .where(and(eq(ProtocolEventTable.aggregate_type, "task"), eq(ProtocolEventTable.aggregate_id, taskID)))
                .all(),
            ),
            activityStatus: requireTask(taskID).activity_status,
            rewindCursor: taskRewindCursor(taskID),
            outbox: Database.use((db) => db.select().from(BusPublicationOutboxTable).all()),
          }
        }
        const before = await footprint()

        // The trigger fires at the last durable acceptance fact. By then the
        // Message/Parts, model overlay, attachment reference, reopened epoch,
        // rewind-clear fact, TaskMessageRecorded event and ingress policy are
        // all inside the transaction and publication effects are queued.
        Database.use((db) =>
          db.run(
            sql.raw(`
            CREATE TEMP TRIGGER arc011_fail_after_message_ingress
            AFTER INSERT ON engine_task_root_ingress
            WHEN NEW.source = 'message' AND NEW.task_id = '${taskID}'
            BEGIN
              SELECT RAISE(ABORT, 'injected acceptance commit failure');
            END
          `),
          ),
        )
        const attachment = {
          data: Buffer.from("atomic operator attachment", "utf8").toString("base64"),
          mime: "text/plain",
          filename: "atomic.txt",
        }
        const input = {
          requestID: "one-atomic-operator-request",
          source: "api",
          text,
          model: "overlay-test-provider/overlay-test-model",
          attachments: [attachment],
        }
        try {
          await expect(EngineService.handleTaskMessage(taskID, input)).rejects.toThrow("injected acceptance commit failure")
        } finally {
          Database.use((db) => db.run(sql.raw("DROP TRIGGER arc011_fail_after_message_ingress")))
        }
        await Database.awaitEffectIdle(5_000)
        expect(await footprint()).toEqual(before)

        // The retried message commits the Message, its ingress and the
        // overlay together.
        const [note, replay] = await Promise.all([
          EngineService.handleTaskMessage(taskID, input),
          EngineService.handleTaskMessage(taskID, input),
        ])
        expect({ messageID: replay.user_message.info.id, ingressID: replay.ingress_id, status: replay.wake_status })
          .toEqual({ messageID: note.user_message.info.id, ingressID: note.ingress_id, status: "accepted" })
        await expect(EngineService.handleTaskMessage(taskID, { ...input, text: "a different operator intent" }))
          .rejects.toMatchObject({ name: "TaskOperatorMessageRequestConflictError", data: { taskID, requestID: input.requestID } })
        await Database.awaitEffectIdle(5_000)
        const committed = await footprint()
        const committedMessageID = note.user_message.info.id
        expect(note.user_message.parts.map((part) => part.type)).toEqual(text ? ["text", "file"] : ["file"])
        const committedIngress = committed.ingress.find(
          (row) => row.source === "message" && row.source_id === committedMessageID,
        )
        expect({
          overlay: committed.overlay,
          userMessages: committed.userMessages,
          ingressID: committedIngress?.id,
          messageRole: note.user_message.info.role,
          messageModel: note.user_message.info.role === "user" ? note.user_message.info.model : undefined,
          attachment: committed.attachments[0] && {
            filename: committed.attachments[0].filename,
            intent: committed.attachments[0].intent,
            source: committed.attachments[0].source,
          },
          activityStatus: committed.activityStatus,
          rewindCursor: committed.rewindCursor,
          ingressEpoch: committedIngress?.execution_epoch,
        }).toEqual({
          overlay: "overlay-test-provider/overlay-test-model",
          userMessages: baselineMessages + 1,
          ingressID: note.ingress_id,
          messageRole: "user",
          messageModel: { providerID: "overlay-test-provider", modelID: "overlay-test-model" },
          attachment: { filename: "atomic.txt", intent: "task_input", source: "user-upload" },
          activityStatus: "running",
          rewindCursor: null,
          ingressEpoch: 1,
        })
      },
    })
  }, 120_000)
})
