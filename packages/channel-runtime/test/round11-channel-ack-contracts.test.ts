import { afterEach, describe, expect, test } from "bun:test"
import { DeliveryRejectedError, providerError } from "../src/adapter"
import { Delivery } from "../src/delivery"
import { LineAdapter } from "../src/adapters/line"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { WhatsappAdapter } from "../src/adapters/whatsapp"
import { SignalAdapter } from "../src/adapters/signal"

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function mockFetch(fn: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = fn as typeof fetch
}

describe("Round 11 channel adapter acknowledgement and diagnostic contracts", () => {
  test("AL-03: LineAdapter accepts valid sentMessages or x-line-request-id and rejects error/empty/HTML HTTP 200 bodies", async () => {
    const adapter = new LineAdapter({ token: "line-token" })

    mockFetch(() =>
      new Response(JSON.stringify({ sentMessages: [{ id: "line-msg-1", quoteToken: "qt-1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    const sent = await adapter.sendMessage("U1234", "100", "hello")
    expect(sent).toEqual({ receipt: "line-msg-1", providerID: "line-msg-1" })

    mockFetch(() =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json", "x-line-request-id": "req-line-99" },
      }),
    )
    const reqAck = await adapter.sendMessage("U1234", "100", "hello")
    expect(reqAck).toEqual({ receipt: "req-line-99" })

    for (const badResponse of [
      () => new Response(JSON.stringify({ message: "rejected", details: [{ message: "invalid recipient" }] }), { status: 200 }),
      () => new Response("", { status: 200 }),
      () => new Response("<html>provider offline</html>", { status: 200 }),
    ]) {
      mockFetch(badResponse)
      let caught: unknown
      try {
        await adapter.sendMessage("U1234", "100", "hello")
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(DeliveryRejectedError)
    }
  })

  test("AL-04: MattermostAdapter accepts valid post payload and rejects HTTP 200 app_error envelopes", async () => {
    const adapter = new MattermostAdapter({
      url: "http://127.0.0.1:18005",
      token: "mm-token",
      webhookToken: "mm-hook",
    })

    mockFetch(() =>
      new Response(JSON.stringify({ id: "post-42", channel_id: "ch-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    const ok = await adapter.sendMessage("ch-1", "root-1", "hello")
    expect(ok).toEqual({ receipt: "post-42", providerID: "post-42" })

    mockFetch(() =>
      new Response(
        JSON.stringify({
          id: "api.post.create_post.permissions.app_error",
          message: "denied",
          status_code: 403,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    )
    let caught: unknown
    try {
      await adapter.sendMessage("ch-1", "root-1", "hello")
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(DeliveryRejectedError)
  })

  test("AL-15: WhatsappAdapter and SignalAdapter reject HTTP 200 bodies containing explicit error alongside ID/timestamp", async () => {
    const whatsapp = new WhatsappAdapter({
      token: "wa-token",
      numberId: "123456",
      appSecret: "wa-secret",
      verifyToken: "wa-verify",
    })
    mockFetch(() =>
      new Response(JSON.stringify({ messages: [{ id: "wamid.ok1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    expect(await whatsapp.sendMessage("15551234", "t1", "ok")).toEqual({
      receipt: "wamid.ok1",
      providerID: "wamid.ok1",
    })

    mockFetch(() =>
      new Response(JSON.stringify({ error: { code: 4, message: "rate limit" }, messages: [{ id: "wamid.bad" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    let waError: unknown
    try {
      await whatsapp.sendMessage("15551234", "t1", "mixed")
    } catch (err) {
      waError = err
    }
    expect(waError).toBeInstanceOf(DeliveryRejectedError)

    const signal = new SignalAdapter({ service: "http://127.0.0.1:18005", account: "+15550001" })
    mockFetch(() =>
      new Response(JSON.stringify({ timestamp: 1700000123 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    expect(await signal.sendMessage("+15550002", "100", "ok")).toEqual({
      receipt: "1700000123",
      providerID: "1700000123",
    })

    mockFetch(() =>
      new Response(JSON.stringify({ error: "invalid recipient", timestamp: 1700000456 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    let sigError: unknown
    try {
      await signal.sendMessage("+15550002", "100", "mixed")
    } catch (err) {
      sigError = err
    }
    expect(sigError).toBeInstanceOf(DeliveryRejectedError)
  })

  test("AL-12: Delivery forwards full rejection diagnostic detail in rejected command evidence", async () => {
    const commands: Array<{ kind: string; evidence?: string }> = []
    let served = false
    const fakeClient = {
      channel: {
        delivery: async ({ command }: { platform: string; command: { kind: string; evidence?: string } }) => {
          commands.push(command)
          if (command.kind === "pending") {
            if (served) return { data: { status: "page", parts: [] } }
            served = true
            return {
              data: {
                status: "page",
                parts: [
                  {
                    id: 7,
                    channel: "U1",
                    reply_to: "T1",
                    part: { kind: "text", text: "hello" },
                  },
                ],
              },
            }
          }
          if (command.kind === "begin") return { data: { status: "claimed", attempt: "att-1", parts: [] } }
          return { data: { status: "pending", parts: [] } }
        },
      },
    } as never
    const delivery = new Delivery(fakeClient, new AbortController().signal, () => undefined)
    const adapter = {
      platform: "line",
      media: undefined as never,
      onMessage: () => undefined,
      start: async () => undefined,
      stop: async () => undefined,
      startThread: async () => "T1",
      sendMessage: async () => {
        throw providerError("Feishu send", 200, 230001, true)
      },
    }

    await delivery.reconcile(adapter)
    const rejected = commands.find((cmd) => cmd.kind === "rejected")
    expect(rejected?.kind).toBe("rejected")
    expect(rejected?.evidence).toBe("Feishu send failed: 230001 invalid message_id")
  })
})
