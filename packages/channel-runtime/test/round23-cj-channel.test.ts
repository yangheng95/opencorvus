import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import type { IncomingMessage } from "../src/adapter"
import type { Serve } from "../src/adapters/http"
import { ListenerOwner } from "../src/adapters/listener-owner"
import { WhatsappAdapter } from "../src/adapters/whatsapp"

function listener() {
  let route: Parameters<Serve>[0]["fetch"]
  const serve: Serve = ({ fetch, hostname, port }) => {
    route = fetch
    return { hostname, port, async stop() {} }
  }
  return { serve, request: (request: Request) => route(request) }
}

test("WhatsApp validates the last change before admitting a signed batch in order", async () => {
  const http = listener()
  const appSecret = "batch-test"
  const adapter = new WhatsappAdapter({
    token: "test",
    appSecret,
    numberId: "123",
    verifyToken: "verify",
    serve: http.serve,
  })
  const admitted: IncomingMessage[] = []
  adapter.onMessage(async (message) => {
    admitted.push(message)
  })
  const first = { id: "one", from: "123", type: "text", text: { body: " hello " } }
  const send = (body: unknown) => {
    const last = { ...first, id: "two", context: { id: "parent" }, text: { body } }
    const entry = [first, last].map((item) => ({ changes: [{ value: { messages: [item] } }] }))
    const raw = JSON.stringify({ entry })
    const signature = createHmac("sha256", appSecret).update(raw).digest("hex")
    return http.request(
      new Request("http://localhost/whatsapp", {
        method: "POST",
        body: raw,
        headers: { "x-hub-signature-256": "sha256=" + signature },
      }),
    )
  }
  await adapter.start()
  try {
    const invalid = await send(27)
    expect([invalid.status, await invalid.json()]).toEqual([400, { error: "invalid body" }])
    expect((await send(" reply ")).status).toBe(200)
    const common = { platform: "whatsapp", channel: "123", user: "123" }
    expect(admitted).toEqual([
      { ...common, id: "one", thread: "one", replyTo: "one", text: "hello" },
      { ...common, id: "two", thread: "parent", replyTo: "two", text: "reply" },
    ])
  } finally {
    await adapter.stop()
  }
})

test("an accepted receipt survives listener replacement while the current destination wins", async () => {
  const http = listener()
  const owner = new ListenerOwner(http.serve)
  const admitted = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let destination = "pending"
  const start = (id: string, handler: () => Promise<void>) =>
    owner.start(
      {
        async fetch(_request, admit) {
          const message = { id, platform: "msteams", channel: "room", thread: id, user: "user", text: "hello" }
          const failure = await admit(message, () => {
            destination = id
          })
          return failure ?? Response.json({ accepted: id })
        },
      },
      undefined,
      handler,
    )
  start("previous", async () => {
    admitted.resolve()
    await resume.promise
  })
  const pending = http.request(new Request("http://localhost/"))
  await admitted.promise
  await owner.stop()
  start("current", async () => {})
  try {
    expect(await (await http.request(new Request("http://localhost/"))).json()).toEqual({ accepted: "current" })
    resume.resolve()
    expect(await (await pending).json()).toEqual({ accepted: "previous" })
    expect(destination).toBe("current")
  } finally {
    resume.resolve()
    await owner.stop()
  }
})
