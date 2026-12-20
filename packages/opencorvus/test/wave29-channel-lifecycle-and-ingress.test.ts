import { afterEach, expect, spyOn, test } from "bun:test"
import { randomUUID, createHmac } from "node:crypto"
import path from "node:path"
import fs from "node:fs/promises"
import { ChannelRuntime, LineAdapter } from "@opencorvus-ai/channel-runtime"
import { ChannelAttachment } from "@/channel/attachment"
import { ChannelIngress, ChannelIngressConflict } from "@/channel/ingress"
import { ChannelSupervisor } from "@/channel/supervisor"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { setServerUrl } from "@/server/runtime-url"
import { Server } from "@/server/server"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("a real LINE callback observes the committed occurrence while the effect is blocked", async () => {
  await using project = await memoryProject()
  const pending = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  using hook = ChannelIngress.TestHooks.replaceBeforeEffect(async () => {
    entered.resolve()
    await pending.promise
    throw new Error("Interrupted after acceptance")
  })
  const app = Server.App()
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/global/event")
        return new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } })
      const response = await app.fetch(request)
      if (request.method === "POST") finished.resolve()
      return response
    },
  })
  const runtime = new ChannelRuntime({ baseUrl: backend.url.origin, directory: project.path })
  const secret = "local-test"
  let url!: URL
  const line = new LineAdapter({
    token: "local",
    secret,
    host: "127.0.0.1",
    port: 0,
    serve(options) {
      const listener = Bun.serve(options)
      url = new URL("/line", listener.url)
      return listener
    },
  })
  runtime.register(line)
  const requestID = randomUUID()
  const text = "durable input ".repeat(360)
  const body = JSON.stringify({
    events: [
      { type: "message", source: { userId: "sender", roomId: "room" }, message: { id: requestID, type: "text", text } },
    ],
  })
  try {
    await runtime.start()
    const post = fetch(url, {
      method: "POST",
      headers: { "x-line-signature": createHmac("sha256", secret).update(body).digest("base64") },
      body,
      signal: AbortSignal.timeout(18000),
    })
    await Promise.race([
      entered.promise,
      post.then(async (response) => {
        throw new Error("Premature callback response " + response.status)
      }),
    ])
    expect((await post).status).toBe(200)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const evidence = ChannelIngress.inspect({ platform: "line", requestID })
        expect(evidence).toMatchObject({
          owner: "current",
          effect: "control",
          outcomeRecorded: false,
          requestID,
          projectID: Instance.project.id,
        })
        expect(evidence.body.nextByteOffset).toBe(4096)
        const replay = await app.request("/channel/message", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-directory": project.path },
          body: JSON.stringify({
            platform: "line",
            channel: "room",
            thread: requestID,
            text: text.trim(),
            user_id: "sender",
            request_id: requestID,
            source: "line",
            allow_create: true,
          }),
        })
        expect(replay.status).toBe(409)
        expect(ChannelIngressConflict.parse(await replay.json())).toMatchObject({
          name: "ChannelIngressProcessingError",
          data: { code: "CHANNEL_INGRESS_PROCESSING", diagnostic: { requestID } },
        })
      },
    })
    pending.resolve()
    await finished.promise
  } finally {
    pending.resolve()
    await runtime.stop()
    await backend.stop(true)
  }
}, 60000)

test("unrelated project changes preserve a live listener and two projects reconcile independently", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject("another channel project")
  await using events = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } }),
  })
  setServerUrl(events.url)
  const config = {
    channel: { line: { enabled: true, token: "local", secret: "local", webhookHost: "127.0.0.1", webhookPort: "0" } },
  }
  const sync = (directory: string, input: Record<string, unknown>) =>
    Instance.provide({ directory, fn: () => ChannelSupervisor.sync(input) })
  const one = await sync(first.path, config)
  expect(one).toMatchObject({ channels: ["line"], status: "running" })
  expect(await sync(first.path, { ...config, unrelated: { revised: true } })).toEqual(one)
  expect(await sync(second.path, config)).toMatchObject({ channels: ["line"], status: "running" })
  expect(await sync(first.path, {})).toMatchObject({ status: "disabled" })
  expect(await Instance.provide({ directory: second.path, fn: () => ChannelSupervisor.status() })).toMatchObject({
    channels: ["line"],
    status: "running",
  })
  await sync(second.path, {})
}, 60000)

test("attachment reconciliation retires expired and abandoned entries and preserves a live publication", async () => {
  const previous = process.env.OPENCORVUS_PUBLIC_URL
  process.env.OPENCORVUS_PUBLIC_URL = "http://localhost"
  const dir = path.join(Global.Path.data, "channel-attachments")
  const owner = currentRuntimeProcessOccurrence()
  const stage = () => "." + Identifier.ascending("attachment") + ".staging-" + randomUUID()
  const old = stage()
  const live = stage() + "." + owner.pid + "." + Buffer.from(owner.processInstanceID).toString("base64url")
  const abandoned = stage() + "." + owner.pid + "." + Buffer.from("replaced-process").toString("base64url")
  const expired = Identifier.ascending("attachment")
  try {
    for (const name of [old, live, abandoned, expired]) await fs.mkdir(path.join(dir, name), { recursive: true })
    await fs.utimes(path.join(dir, old), new Date(0), new Date(0))
    await fs.writeFile(
      path.join(dir, expired, "metadata.json"),
      JSON.stringify({ filename: "old", mime: "text/plain", file: expired + ".txt", expires_at: 1 }),
    )
    const created = await ChannelAttachment.create({ filename: "new.txt", mime: "text/plain", data: "YQ==" })
    expect((await fs.readdir(dir)).sort()).toEqual([created.id, live].sort())
    expect((await ChannelAttachment.get(created.id))?.bytes.toString()).toBe("a")
    const oldIDs = Array.from({ length: 48 }, () => Identifier.ascending("attachment"))
    for (const id of oldIDs) await fs.mkdir(path.join(dir, id))
    await ChannelAttachment.create({ filename: "second.txt", mime: "text/plain", data: "Yg==" })
    const remaining = (await fs.readdir(dir)).filter((name) => oldIDs.includes(name))
    expect(remaining.length).toBeGreaterThanOrEqual(32)
    expect(remaining.length).toBeLessThanOrEqual(34)
    for (let n = 0; n < 4; n++)
      await ChannelAttachment.create({ filename: "next.txt", mime: "text/plain", data: "Yw==" })
    expect((await fs.readdir(dir)).filter((name) => name.startsWith("att_"))).toHaveLength(6)
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_PUBLIC_URL
    else process.env.OPENCORVUS_PUBLIC_URL = previous
  }
}, 60000)

test("failed listener shutdown projects cleanup until same-plan reconciliation reopens the port", async () => {
  await using project = await memoryProject()
  await using events = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } }),
  })
  setServerUrl(events.url)
  const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") })
  const port = reserve.port!
  await reserve.stop(true)
  const config = {
    channel: {
      line: { enabled: true, token: "local", secret: "local", webhookHost: "127.0.0.1", webhookPort: String(port) },
    },
  }
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await ChannelSupervisor.sync(config)
      const stopping = spyOn(LineAdapter.prototype, "stop").mockRejectedValueOnce(new Error("close interrupted"))
      try {
        await expect(ChannelSupervisor.sync({})).rejects.toThrow("failed to release")
        expect(await ChannelSupervisor.status()).toMatchObject({
          status: "error",
          running: false,
          channels: [],
          detail: expect.stringContaining("cleanup pending"),
        })
      } finally {
        stopping.mockRestore()
      }
      expect(await ChannelSupervisor.sync(config)).toMatchObject({ status: "running", channels: ["line"] })
      expect(await (await fetch("http://127.0.0.1:" + port + "/line")).text()).toBe("ok")
      await ChannelSupervisor.sync({})
    },
  })
}, 60000)
