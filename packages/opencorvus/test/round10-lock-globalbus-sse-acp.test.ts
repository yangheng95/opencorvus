import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { ACP } from "@/acp/agent"
import { GlobalBus } from "@/bus/global"
import { streamGlobalSSE } from "@/server/sse"
import { Lock } from "@/util/lock"

describe("Round 10 Lock.read double-dispose mutual exclusion contract", () => {
  test("disposing a read handle twice keeps reader count exact until sibling readers release", async () => {
    const key = `round10-lock-${crypto.randomUUID()}`
    const read1 = await Lock.read(key)
    const read2 = await Lock.read(key)

    const order: string[] = []
    const writerPending = Lock.reserveWrite(key).acquired.then((lease) => {
      order.push("writer")
      return lease
    })

    // Disposing read1 twice must only decrement readers once; read2 still holds the lock.
    read1[Symbol.dispose]()
    read1[Symbol.dispose]()
    await Promise.resolve()

    // Once read2 releases, the queued writer acquires immediately.
    order.push("last reader release")
    read2[Symbol.dispose]()
    const writerLease = await writerPending
    writerLease[Symbol.dispose]()

    // Subsequent reader acquires cleanly with no corrupted lock state.
    const read3 = await Lock.read(key, () => order.push("next reader"))
    read3[Symbol.dispose]()
    expect(order).toEqual(["last reader release", "writer", "next reader"])
  })
})

describe("Round 10 GlobalBus single-source-of-truth listener delivery", () => {
  test("delivers events across 15+ listeners and clears cleanly on off()", async () => {
    const received: number[] = []
    const listeners = Array.from({ length: 15 }, (_, index) => {
      const fn = (event: { directory?: string; payload: { type?: string } }) => {
        if (event.payload?.type === "round10.fanout") received.push(index)
      }
      GlobalBus.on("event", fn)
      return fn
    })

    try {
      const hadListeners = await GlobalBus.emit("event", {
        directory: "/tmp/round10",
        payload: { type: "round10.fanout", properties: {} },
      })
      expect(hadListeners).toBe(true)
      expect(received).toEqual(Array.from({ length: 15 }, (_, index) => index))
    } finally {
      for (const fn of listeners) GlobalBus.off("event", fn)
    }

    received.length = 0
    const successor = (event: { payload: { type: string } }) => {
      if (event.payload.type === "round10.fanout") received.push(15)
    }
    GlobalBus.on("event", successor)
    try {
      await GlobalBus.emit("event", {
        directory: "/tmp/round10",
        payload: { type: "round10.fanout", properties: {} },
      })
      expect(received).toEqual([15])
    } finally {
      GlobalBus.off("event", successor)
    }
  })
})

describe("Round 10 server SSE onAbort idempotency contract", () => {
  test("invokes stream.onAbort listener exactly once when request signal is pre-aborted before stream.abort()", async () => {
    let abortCalls = 0
    const handlerFinished = Promise.withResolvers<void>()
    const app = new Hono().get("/events", (c) =>
      streamGlobalSSE(c, async (stream) => {
        stream.onAbort(() => {
          abortCalls += 1
        })
        stream.abort()
        await Bun.sleep(10)
        handlerFinished.resolve()
      }),
    )

    const controller = new AbortController()
    controller.abort(new Error("client disconnected"))
    const response = await app.fetch(new Request("http://localhost/events", { signal: controller.signal }))
    await response.body?.cancel?.().catch(() => undefined)
    await handlerFinished.promise
    await Bun.sleep(10)

    expect(abortCalls).toBe(1)
  })
})

describe("Round 10 ACP.Agent event subscription reconnect and shutdown contract", () => {
  test("recovers after a transient global.event failure and exits cleanly when connection signal aborts", async () => {
    const connectionAbort = new AbortController()
    let eventAttempts = 0
    let streamReturned = false
    const secondStreamDelivered = Promise.withResolvers<void>()
    const directory = process.cwd()
    const sessionID = "session-round10"
    const permissionReads: string[] = []
    const hydratedSessions: string[] = []
    const updates: unknown[] = []

    const fakeConnection = {
      signal: connectionAbort.signal,
      sessionUpdate: async (update: unknown) => { updates.push(update) },
      requestPermission: async () => ({ outcome: { outcome: "cancelled" as const } }),
    }
    const fakeSdk = {
      session: {
        conversation: async (input: { sessionID: string; directory: string }) => {
          permissionReads.push(input.directory)
          hydratedSessions.push(input.sessionID)
          return { data: { pendingPermissions: [] } }
        },
      },
      global: {
        event: async (options?: { signal?: AbortSignal }) => {
          eventAttempts += 1
          if (eventAttempts === 1) {
            throw new Error("transient sse disconnect")
          }
          const stream = (async function* () {
            try {
              yield { payload: { type: "server.connected", properties: {} } }
              yield {
                payload: {
                  type: "message.part.delta",
                  properties: { sessionID, messageID: "message-round10", partType: "text", delta: "resumed" },
                },
              }
              secondStreamDelivered.resolve()
              await new Promise<void>((resolve) => {
                options?.signal?.addEventListener("abort", () => resolve(), { once: true })
              })
            } finally {
              streamReturned = true
            }
          })()
          return { stream }
        },
      },
    }

    class ReconnectingAgent extends ACP.Agent {
      restoreSession() {
        this.sessionManager.restore(sessionID, {
          id: sessionID, cwd: directory, mcpServers: [], createdAt: new Date(), modeId: "work",
        })
      }
    }
    type Connection = Pick<ConstructorParameters<typeof ACP.Agent>[0], "signal" | "sessionUpdate" | "requestPermission">
    const Agent = ReconnectingAgent as unknown as new (
      connection: Connection, config: { sdk: typeof fakeSdk },
    ) => ReconnectingAgent
    const agent = new Agent(fakeConnection, { sdk: fakeSdk })
    agent.restoreSession()
    try {
      await secondStreamDelivered.promise
      expect(permissionReads).toEqual([directory, directory])
      expect(hydratedSessions).toEqual([sessionID, sessionID])
      expect(updates).toEqual([{
        sessionId: sessionID,
        update: { sessionUpdate: "agent_message_chunk", messageId: "message-round10", content: { type: "text", text: "resumed" } },
      }])
    } finally {
      connectionAbort.abort(new Error("acp client closed"))
      await agent.close()
    }
    expect(streamReturned).toBe(true)
    expect(eventAttempts).toBe(2)
  })
})
