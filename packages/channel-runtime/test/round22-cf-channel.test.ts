import { expect, test } from "bun:test"
import { channelServiceBase, resolveChannel } from "@opencorvus-ai/channel-config"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { TelegramAdapter } from "../src/adapters/telegram"
import { Delivery } from "../src/delivery"

const mattermost = (url: string) => new MattermostAdapter({ url, token: "bot", webhookToken: "hook" })

test.each([
  "https://user:pass@chat.example/api",
  "https://chat.example/api?q=1",
  "https://chat.example/api#top",
  "https://chat.example/api?",
  "https://chat.example/api#",
])("rejects invalid service base %s", (url) => {
  for (const [id, key] of [
    ["matrix", "homeserver"],
    ["signal", "service"],
    ["mattermost", "url"],
  ] as const) {
    expect(resolveChannel(id, { [key]: url }, {}).diagnostic).toMatchObject({
      code: "invalid_configuration",
      channel: id,
    })
  }
  expect(() => mattermost(url)).toThrow("Mattermost url must be a valid http:// or https:// URL")
})

test("service paths and complete DingTalk webhook queries retain their identity", () => {
  expect(channelServiceBase("https://chat.example/proxy/a%20b///")).toBe("https://chat.example/proxy/a%20b")
  const defaultWebhook = "https://chat.example/send?access_token=demo&tenant=one"
  expect(resolveChannel("dingtalk", { defaultWebhook }, {})).toMatchObject({
    values: { defaultWebhook },
    diagnostic: undefined,
  })
})

test("Mattermost preparation precedes the ambiguous claim and retries with a verified file identity", async () => {
  const events: unknown[] = []
  const reports: string[] = []
  const part = { kind: "image", mime: "image/png", filename: "test.png", url: "/attachment/project/test.png" }
  let status = "pending"
  let uploads = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === part.url) return new Response("pixels")
      if (path === "/proxy/api/v4/files") {
        events.push(["upload", status])
        uploads++
        if (uploads === 1) return new Response("private".repeat(10_000), { status: 503 })
        return Response.json({ file_infos: [{ id: uploads === 2 ? " " : "file-3" }] })
      }
      if (path === "/proxy/api/v4/posts") {
        events.push(["post", status, await request.json()])
        return Response.json({ id: "post-3" })
      }
      if (path !== "/channel/delivery") return new Response(null, { status: 404 })
      const { command } = await request.json()
      if (command.kind === "pending") {
        const parts =
          status === "pending" && command.after === 0 ? [{ id: 1, part, channel: "room", reply_to: "root" }] : []
        return Response.json({ status: "page", parts })
      }
      if (command.kind === "begin") {
        status = "ambiguous"
        events.push(["begin", command.id])
        return Response.json({ status: "claimed", attempt: "attempt-3" })
      }
      status = command.kind
      events.push(command)
      return Response.json({ status })
    },
  })
  const client = createOpenCorvusClient({ baseUrl: server.url.origin })
  const delivery = new Delivery(client, new AbortController().signal, (report) => reports.push(report))
  const adapter = mattermost(server.url.origin + "/proxy/")
  await delivery.reconcile(adapter)
  expect([status, reports[0]]).toEqual(["pending", "Channel mattermost delivery 1: Mattermost upload failed: 503"])
  await delivery.reconcile(adapter)
  expect([status, reports[1]]).toEqual(["pending", "Channel mattermost delivery 1: Error"])
  await delivery.reconcile(adapter)
  expect(events).toEqual([
    ["upload", "pending"],
    ["upload", "pending"],
    ["upload", "pending"],
    ["begin", 1],
    ["post", "ambiguous", { channel_id: "room", root_id: "root", file_ids: ["file-3"] }],
    { kind: "confirmed", id: 1, attempt: "attempt-3", receipt: "post-3", providerID: "post-3" },
  ])
})

test("Telegram rejects malformed destinations during text and media preparation", async () => {
  const adapter = new TelegramAdapter({ token: "123:demo" })
  const error = "Invalid Telegram chat id: invalid"
  await expect(adapter.prepareSend("invalid", "1", "text")).rejects.toThrow(error)
  await expect(adapter.media.prepare("invalid", "1", Buffer.from("pixels"), "test.png")).rejects.toThrow(error)
})
