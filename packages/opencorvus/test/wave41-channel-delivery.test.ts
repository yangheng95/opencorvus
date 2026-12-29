import { AttachmentStore } from "@/storage/attachment-store"
import { afterEach, expect, test } from "bun:test"
import { ChannelRuntime, DeliveryRejectedError, type ChannelAdapter } from "@opencorvus-ai/channel-runtime"
import { ChannelIngress } from "@/channel/ingress"
import { ChannelDeliveryRejectionTable, ChannelDeliveryTable } from "@/channel/channel.sql"
import { enqueueParts } from "@/channel/ingress/outbound"
import { operateDelivery, conversationRoot } from "@/channel/ingress/delivery"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Database, sql } from "@/storage/db"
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
const destination = { platform: "discord" as const, channel: "100000000000000001", thread: "200000000000000001" }
const rows = () => Database.use((db) => db.select().from(ChannelDeliveryTable).orderBy(ChannelDeliveryTable.id).all())
const rejections = () => Database.use((db) => db.select().from(ChannelDeliveryRejectionTable)
  .orderBy(ChannelDeliveryRejectionTable.delivery_id, ChannelDeliveryRejectionTable.attempt).all())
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
            reply_to: destination.thread,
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
      return { receipt: "receipt-" + sends.length, providerID: "30000000000000000" + sends.length }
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
        expect(Database.use((db) => conversationRoot(db, "discord", destination.channel, "300000000000000003"))).toBe(destination.thread)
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
    expect(sends).toEqual([
      `${destination.channel}/${destination.thread}/No `,
      `${destination.channel}/${destination.thread}/aaa`,
      `${destination.channel}/${destination.thread}/bbb`,
      `${destination.channel}/${destination.thread}/end`,
    ])
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const nested = { ...request, thread: "300000000000000003", request_id: "reply-user", reply_to: "400000000000000001" }
        await ChannelIngress.message(nested)
        await ChannelIngress.message(nested)
        expect(rows().at(-1)).toMatchObject({ thread: destination.thread, reply_to: "400000000000000001", status: "pending" })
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
      const first = rows()[0]!
      const attempt = operateDelivery({ platform: "discord", command: { kind: "begin", id: first.id } }).attempt!
      expect(operateDelivery({
        platform: "discord", command: { kind: "rejected", id: first.id, attempt, evidence: "unreachable" },
      }).status).toBe("pending")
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
      expect(operateDelivery({ platform: "discord", command: { kind: "begin", id: first.id } }).status).toBe("conflict")
      expect(rejections()).toMatchObject([{ delivery_id: first.id, attempt, evidence: "unreachable" }])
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
        media: { kind: "binary", async send() { return { receipt: "image" } } },
        async startThread() {
          return "thread"
        },
        async sendMessage(_channel, _thread, text) {
          sent.push(text)
          return { receipt: "accepted" }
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
        const assistantID = Identifier.ascending("message")
        const now = Date.now()
        const info = {
          id: assistantID, sessionID: session.id, role: "assistant" as const, author: "coding", agent: "coding",
          parentID: id, providerID: "local", modelID: "demo", path: { cwd: dir.path, root: dir.path },
          time: { created: now, completed: now + 1 }, cost: 0, finish: "stop",
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        }
        const parts = ["full", "answer"].map(text => ({
          type: "text" as const, id: Identifier.ascending("part"), messageID: assistantID, sessionID: session.id, text,
        }))
        await Session.persistMessage({ info, parts })
        const completed = { type: "message.updated", properties: { info } }
        await consumer.handleEvent(completed)
        await consumer.handleEvent({ type: "message.part.updated", properties: { part: { ...parts[0], text: "stale" } } })
        await consumer.handleEvent(completed)
        expect(sent).toEqual(["> first\nsecond", "full\nanswer"])
        const mirror = { kind: "mirror" as const, channel: "channel", sessionID: session.id, messageID: assistantID }
        expect(operateDelivery({ platform: "slack", command: { ...mirror, thread: "other" } }).status).toBe("queued")
        expect(rows().map(row => [row.thread, row.result_id, row.status])).toEqual([
          ["thread", id, "confirmed"], ["thread", assistantID, "confirmed"], ["other", assistantID, "pending"],
        ])
      } finally {
        unsubscribe()
        await runtime.stop()
        await backend.stop(true)
      }
    },
  })
}, 90000)

test("restart inspects the exact ambiguous attempts and settles them with evidence before admitting successors", async () => {
  await using dir = await project()
  const claims = await Instance.provide({
    directory: dir.path,
    fn: async () => {
      for (const thread of ["confirmed", "rejected", "unknown"]) {
        Database.immediateTransaction(db => enqueueParts(db, {
          ...destination, thread, reply_to: thread, project_id: Instance.project.id,
          project_generation: Instance.projectGeneration, occurrence: "restart", result_id: "result",
        }, "x".repeat(2001)))
      }
      const page = operateDelivery({ platform: "discord", command: { kind: "pending", after: 0 } })
      return page.parts.map(({ id }) => ({
        id, attempt: operateDelivery({ platform: "discord", command: { kind: "begin", id } }).attempt!,
      }))
    },
  })
  await Instance.disposeAll()
  await Database.awaitEffectIdle(10000)
  Database.close()
  const app = Server.App()
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/global/event")
        return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } })
      return app.fetch(req)
    },
  })
  const sent: string[] = []
  const runtime = new ChannelRuntime({ directory: dir.path, baseUrl: server.url.origin }).register({
    platform: "discord", async start() {}, async stop() {}, onMessage() {},
    media: { kind: "binary", async send() { return { receipt: "image" } } },
    async sendMessage(_channel, thread, text) {
      sent.push(thread + "/" + text.length)
      return { receipt: "delivered-" + sent.length }
    },
  })
  try {
    await runtime.start()
    const inspected = await runtime.inspectAmbiguous("discord")
    expect(inspected.parts.map(({id,attempt}) => ({id,attempt}))).toEqual(claims)
    expect((await runtime.resolveAmbiguous("discord", {
      kind: "confirmed", ...claims[0]!, attempt: "stale", receipt: "earlier",
    })).status).toBe("conflict")
    expect((await runtime.resolveAmbiguous("discord", {
      kind: "confirmed", ...claims[0]!, receipt: "provider-confirmed",
    })).status).toBe("confirmed")
    expect((await runtime.resolveAmbiguous("discord", {
      kind: "rejected", ...claims[1]!, evidence: "provider-rejected",
    })).status).toBe("pending")
    expect(rejections()).toMatchObject([{
      delivery_id: claims[1]!.id, attempt: claims[1]!.attempt, evidence: "provider-rejected",
    }])
    expect(sent).toEqual(["confirmed/1", "rejected/2000", "rejected/1"])
    expect((await runtime.inspectAmbiguous("discord")).parts).toMatchObject([{ ...claims[2], thread: "unknown" }])
  } finally {
    await runtime.stop()
    await server.stop(true)
  }
}, 90000)

test("rejection receipts survive repeated attempts, confirmation and reopening with their original owner", async () => {
  await using dir = await project()
  const history = await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const owner = { project_id: Instance.project.id, project_generation: Instance.projectGeneration, platform: destination.platform }
      Database.immediateTransaction((db) => enqueueParts(db, {
        ...destination, ...owner, occurrence: "retry", result_id: "result", reply_to: "root",
      }, "Retry this part"))
      const id = rows()[0]!.id
      const begin = () => operateDelivery({ platform: "discord", command: { kind: "begin", id } }).attempt!
      const reject = (attempt: string, evidence: string) => operateDelivery({
        platform: "discord", command: { kind: "rejected", id, attempt, evidence },
      })
      const first = begin()
      const retired = Database.immediateTransaction((db) => {
        const part = db.select().from(ChannelDeliveryTable).get()!
        return db.insert(ChannelDeliveryTable).values({
          ...part, id: undefined, project_generation: crypto.randomUUID(), attempt: "retired-attempt",
        }).returning().get()
      })
      expect(operateDelivery({
        platform: "discord", command: { kind: "rejected", id: retired.id, attempt: "retired-attempt", evidence: "stale" },
      }).status).toBe("conflict")
      expect(rows()[1]).toEqual(retired)
      // Exercise the writer directly to force a database constraint failure after the guarded update.
      expect(() => reject(first, " ")).toThrow(/channel_delivery_rejection_evidence/)
      expect(rows()[0]).toMatchObject({ id, status: "ambiguous", attempt: first })
      expect(reject(first, "rate limited").status).toBe("pending")
      const second = begin()
      expect(reject(first, "stale").status).toBe("conflict")
      expect(operateDelivery({
        platform: "slack", command: { kind: "rejected", id, attempt: second, evidence: "other platform" },
      }).status).toBe("conflict")
      expect(rows()[0]).toMatchObject({ id, status: "ambiguous", attempt: second })
      expect(reject(second, "quota exceeded").status).toBe("pending")
      const confirmed = begin()
      expect(operateDelivery({
        platform: "discord", command: { kind: "confirmed", id, attempt: confirmed, receipt: "accepted" },
      }).status).toBe("confirmed")
      const receipts = rejections()
      expect(receipts).toHaveLength(2)
      expect(receipts).toEqual(expect.arrayContaining([
        expect.objectContaining({ ...owner, delivery_id: id, attempt: first, evidence: "rate limited" }),
        expect.objectContaining({ ...owner, delivery_id: id, attempt: second, evidence: "quota exceeded" }),
      ]))
      return receipts
    },
  })
  await Instance.disposeAll()
  await Database.awaitEffectIdle(10000)
  Database.close()
  expect(rows()[0]).toMatchObject({ status: "confirmed", receipt: "accepted" })
  for (const mutation of [
    sql`UPDATE channel_delivery_rejection SET evidence='changed'`,
    sql`DELETE FROM channel_delivery_rejection`,
    sql`INSERT OR REPLACE INTO channel_delivery_rejection SELECT * FROM channel_delivery_rejection`,
  ]) {
    let failure: unknown
    try {
      Database.immediateTransaction((db) => db.run(mutation))
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({ cause: { message: "channel_delivery_rejection: immutable receipt" } })
  }
  expect(rejections()).toEqual(history)
}, 90000)
