import { AttachmentStore } from "@/storage/attachment-store"
import { afterEach, expect, test } from "bun:test"
import { ChannelRuntime, DeliveryRejectedError, type ChannelAdapter } from "@opencorvus-ai/channel-runtime"
import { ChannelIngress } from "@/channel/ingress"
import { ChannelDeliveryTable } from "@/channel/channel.sql"
import { enqueueParts } from "@/channel/ingress/outbound"
import { operateDelivery, conversationRoot } from "@/channel/ingress/delivery"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { copyFixtureGit } from "./fixture/fixture"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { persistEstablishedTask, settleEstablishedTaskIdle } from "./fixture/engine-task"
import { settleIdleTaskInTransaction } from "@/engine/task-idle-settlement"
import { insertEngineInteractionRequest } from "@/engine/interaction-request"
import { EngineService } from "@/task-api"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})
const destination = { platform: "discord" as const, channel: "room", thread: "root" }
const rows = () => Database.use((db) => db.select().from(ChannelDeliveryTable).orderBy(ChannelDeliveryTable.id).all())
async function project() {
  const directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "committed")
  return directory
}

test("committed ingress, partial sends, provider replies and restart share the real channel route", async () => {
  await using dir = await project()
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1cAAAAASUVORK5CYII=",
    "base64",
  )
  const request = { ...destination, text: "hello", request_id: "inbound", allow_create: false }
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      await ChannelIngress.message(request)
      await ChannelIngress.message(request)
      expect(rows().map((row) => row.status)).toEqual(["pending"])
      const image = await AttachmentStore.write(Instance.project.id, png, "image/png", "capture.png")
      Database.immediateTransaction((db) =>
        enqueueParts(
          db,
          {
            ...destination,
            project_id: Instance.project.id,
            project_generation: Instance.projectGeneration,
            occurrence: "settlement",
            result_id: "disposition",
            reply_to: "root",
          },
          "a".repeat(2000) + "b".repeat(2000) + "end",
          [{ kind: "image", url: image.url, mime: "image/png", filename: "capture.png" }],
        ),
      )
    },
  })
  const app = Server.App()
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (new URL(req.url).pathname === "/global/event")
        return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } })
      return app.fetch(req)
    },
  })
  const sends: string[] = []
  let reject = true
  let rejectMedia = true
  const media: Buffer[] = []
  const adapter: ChannelAdapter = {
    platform: "discord",
    async start() {},
    async stop() {},
    onMessage() {},
    media: {
      kind: "binary",
      async send(_channel, _thread, buffer) {
        if (rejectMedia) throw new DeliveryRejectedError("media rejected")
        media.push(buffer)
        return { receipt: "media-confirmed" }
      },
    },
    async sendMessage(channel, thread, text) {
      if (reject && text.startsWith("b")) throw new DeliveryRejectedError("rate limited")
      sends.push(channel + "/" + thread + "/" + text.slice(0, 3))
      return { receipt: "receipt-" + sends.length, providerID: "reply-" + sends.length }
    },
  }
  const run = async () => {
    const runtime = new ChannelRuntime({ directory: dir.path, baseUrl: server.url.origin }).register(adapter)
    try {
      await runtime.start()
      await (runtime as unknown as { handleEvent(e: unknown): Promise<void> }).handleEvent({
        type: "task.settled",
        properties: {},
      })
    } finally {
      await runtime.stop()
    }
  }
  try {
    await run()
    expect(rows().map((row) => [row.ordinal, row.status, row.receipt])).toEqual([
      [0, "confirmed", "receipt-1"],
      [0, "confirmed", "receipt-2"],
      [1, "pending", null],
      [2, "pending", null],
      [3, "pending", null],
    ])
    await Instance.disposeAll()
    await Database.awaitEffectIdle(10000)
    Database.close()
    reject = false
    await run()
    expect(rows().at(-1)).toMatchObject({ ordinal: 3, status: "pending", part: { kind: "image" } })
    rejectMedia = false
    await run()
    expect(media).toEqual([png])
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        await ChannelIngress.message(request)
        expect(Database.use((db) => conversationRoot(db, "discord", "room", "reply-3"))).toBe("root")
        expect(rows().map((row) => row.receipt)).toEqual([
          "receipt-1",
          "receipt-2",
          "receipt-3",
          "receipt-4",
          "media-confirmed",
        ])
      },
    })
    await run()
    expect(sends).toEqual(["room/root/No ", "room/root/aaa", "room/root/bbb", "room/root/end"])
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const nested = { ...request, thread: "reply-3", request_id: "reply-user", reply_to: "reply-user" }
        await ChannelIngress.message(nested)
        await ChannelIngress.message(nested)
        expect(rows().at(-1)).toMatchObject({ thread: "root", reply_to: "reply-user", status: "pending" })
      },
    })
  } finally {
    await server.stop(true)
  }
}, 120000)

test("a pending interaction and idle settlement retain the task creation binding before adapter readiness", async () => {
  await using dir = await project()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      EngineService.init()
      const taskID = Identifier.ascending("task")
      const now = Date.now()
      const root = Session.prepareRootNext({ kind: "root", directory: dir.path, title: "Channel task" })
      const revision = {
        scope: "built_in" as const,
        projectID: null,
        namespace: "builtin",
        id: "channel-delivery",
        version: "1.0.0",
        packageDigest: "a".repeat(64),
      }
      persistEstablishedTask({
        taskID,
        rootSession: root,
        now,
        title: "Channel task",
        request: "Channel request",
        source: "test",
        productPillar: "work",
        priority: "normal",
        metadata: {},
        channelBinding: destination,
        projectID: Instance.project.id,
        packageRevision: revision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: dir.path,
          packageRevisionSHA256: revision.packageDigest,
          timeCreated: now,
        }),
      })
      const interaction = Database.immediateTransaction((db) =>
        insertEngineInteractionRequest(db, {
          taskID,
          sessionID: root.id,
          externalID: "external",
          requestType: "question",
          title: "Review",
          body: "Confirm unknown result",
          payload: {
            activity_reconciliation: {
              ingress_id: "ingress",
              request_id: "request",
              assistant_message_id: "assistant",
            },
          },
          eventSource: "task-control.activity-reconciliation",
          eventSummary: "Review",
        }),
      )
      expect(rows()[0]).toMatchObject({ ...destination, occurrence: interaction, status: "pending" })
      const answer = await ChannelIngress.message({
        ...destination,
        request_id: "answer",
        text: "acknowledge_unknown",
        user_id: "operator",
      })
      expect(answer).toMatchObject({ kind: "interaction", interaction_id: interaction, message: "Answer recorded." })
      const [settlement] = settleEstablishedTaskIdle(taskID)
      if (!settlement) throw new Error("Missing Task creation disposition")
      Database.immediateTransaction((db) => settleIdleTaskInTransaction(db, { taskID, ...settlement, now: Date.now() }))
      expect(rows().at(-1)).toMatchObject({
        ...destination,
        occurrence: settlement.ingressID,
        result_id: settlement.dispositionID,
        status: "pending",
      })
      const first = rows()[0]!
      expect(operateDelivery({ platform: "discord", command: { kind: "begin", id: first.id } }).status).toBe("conflict")
      const id = rows()[0]!.id
      const claim = operateDelivery({ platform: "discord", command: { kind: "begin", id } })
      expect(claim.status).toBe("claimed")
      expect(operateDelivery({ platform: "discord", command: { kind: "begin", id } }).status).toBe("conflict")
      expect(rows()[0]).toMatchObject({ status: "ambiguous", attempt: claim.attempt })
    },
  })
}, 90000)

test("a shared mirror reads the committed user bundle on the writer's first message event", async () => {
  await using dir = await project()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Shared" })
      const id = Identifier.ascending("message")
      const published = Promise.withResolvers<unknown>()
      const unsubscribe = Bus.subscribe(Message.Event.Updated, (e) => {
        if (e.properties.info.id === id) published.resolve(e)
      })
      const app = Server.App()
      const backend = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req) {
          if (new URL(req.url).pathname === "/global/event")
            return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } })
          return app.fetch(req)
        },
      })
      const file = dir.path + "/shared.json"
      await Bun.write(file, JSON.stringify({ session_id: session.id }))
      const sent: string[] = []
      const runtime = new ChannelRuntime({
        directory: dir.path,
        baseUrl: backend.url.origin,
        sharedMode: true,
        sharedFile: file,
        mirrorChannel: "channel",
      })
      runtime.register({
        platform: "slack",
        async start() {},
        async stop() {},
        onMessage() {},
        media: { kind: "binary", async send() {} },
        async startThread() {
          return "thread"
        },
        async sendMessage(_channel, _thread, text) {
          sent.push(text)
        },
      })
      try {
        await runtime.start()
        await Session.persistMessage({
          info: {
            id,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "control",
            model: { providerID: "local", modelID: "demo" },
            time: { created: Date.now() },
          },
          parts: ["first", "second"].map((text) => ({
            id: Identifier.ascending("part"),
            type: "text" as const,
            messageID: id,
            sessionID: session.id,
            text,
          })),
        })
        const event = await published.promise
        const consumer = runtime as unknown as { handleEvent(e: unknown): Promise<void> }
        await consumer.handleEvent(event)
        await consumer.handleEvent(event)
        expect(sent).toEqual(["> first\nsecond"])
      } finally {
        unsubscribe()
        await runtime.stop()
        await backend.stop(true)
      }
    },
  })
}, 90000)
