import { describe, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { LineAdapter } from "../src/adapters/line"
import type { IncomingMessage } from "../src/adapter"
import type { Serve } from "../src/adapters/http"

function createServeStub() {
  let handler: ((req: Request) => Response | Promise<Response>) | undefined
  const serve: Serve = (options) => {
    handler = options.fetch
    return {
      hostname: options.hostname,
      port: options.port || 8080,
      async stop() {},
    }
  }
  return {
    serve,
    route: () => {
      if (!handler) throw new Error("serve handler not started")
      return handler
    },
  }
}

function signedLineRequest(payload: unknown, secret: string): Request {
  const raw = JSON.stringify(payload)
  const signature = createHmac("sha256", secret).update(raw).digest("base64")
  return new Request("http://127.0.0.1:8080/line", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-line-signature": signature,
    },
    body: raw,
  })
}

describe("Round 9 LINE webhook atomic batch validation contract (AE-10)", () => {
  test("rejects an entire webhook batch with 400 JSON before admitting any earlier valid event when a later event has malformed field types", async () => {
    const s = createServeStub()
    const secret = "round9_line_secret"
    const adapter = new LineAdapter({ token: "line_tok", secret, serve: s.serve })
    const admitted: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      admitted.push(msg)
    })
    await adapter.start()

    const badBatchResponse = await s.route()(
      signedLineRequest(
        {
          events: [
            {
              type: "message",
              source: { userId: "u-valid" },
              message: { id: "mid-valid", type: "text", text: "first valid message" },
            },
            {
              type: "message",
              source: { userId: "u-bad" },
              message: { id: "mid-bad", type: "text", text: 12345 },
            },
          ],
        },
        secret,
      ),
    )

    expect(badBatchResponse.status).toBe(400)
    const body = (await badBatchResponse.json()) as { error?: string }
    expect(body.error).toContain("must be a string")
    expect(admitted).toHaveLength(0)

    const validResponse = await s.route()(
      signedLineRequest(
        {
          events: [
            {
              type: "message",
              source: { userId: "u-good" },
              message: { id: "mid-good", type: "text", text: "second clean message" },
            },
          ],
        },
        secret,
      ),
    )
    expect(validResponse.status).toBe(200)
    expect(admitted).toHaveLength(1)
    expect(admitted[0]).toMatchObject({
      channel: "u-good",
      thread: "mid-good",
      text: "second clean message",
    })

    await adapter.stop()
  })
})
