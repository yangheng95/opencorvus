import { expect, test } from "bun:test"
import { DeliveryRejectedError } from "../src/adapter"
import { DingTalkAdapter } from "../src/adapters/dingtalk"

async function startMockDingTalkReceiver(
  handler: (body: Record<string, unknown>) => Response,
) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const payload = (await req.json()) as Record<string, unknown>
      return handler(payload)
    },
  })
  const adapter = new DingTalkAdapter({
    appKey: "round10-key",
    callbackToken: "round10-token",
    encodingAesKey: "a".repeat(43),
    defaultWebhook: server.url.href,
  })
  return {
    adapter,
    async [Symbol.asyncDispose]() {
      await server.stop(true)
    },
  }
}

test("AH-05 DingTalkAdapter confirms only explicit errcode: 0 JSON acknowledgements", async () => {
  await using fixture = await startMockDingTalkReceiver(() =>
    new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json", "x-request-id": "ding-ok-1" },
    }),
  )
  const receipt = await fixture.adapter.sendMessage("AH0", "", "ANSWER-2")
  expect(receipt).toEqual({ receipt: "ding-ok-1" })
})

test.each([
  ["empty body", ""],
  ["empty JSON object", "{}"],
  ["explicit ok: false failure", JSON.stringify({ ok: false, error: "sample failure" })],
  ["non-zero errcode", JSON.stringify({ errcode: 900, errmsg: "rejected" })],
  ["non-JSON plain text", "ok"],
])("AH-05 DingTalkAdapter rejects %s on HTTP 200 with DeliveryRejectedError", async (_label, body) => {
  await using fixture = await startMockDingTalkReceiver(() =>
    new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  )
  await expect(fixture.adapter.sendMessage("AH1", "", "ANSWER-4")).rejects.toBeInstanceOf(DeliveryRejectedError)
})
