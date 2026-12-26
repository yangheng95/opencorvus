import { describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { Context } from "../src/util/context"
import { testNetworkProxy } from "../src/util/network-proxy-test"

describe("Round 17: util/context falsy value preservation contract", () => {
  test("preserves falsy provided values (0, empty string, false, null) and throws NotFound only when unset", () => {
    const numCtx = Context.create<number>("round17-number")
    const strCtx = Context.create<string>("round17-string")
    const boolCtx = Context.create<boolean>("round17-boolean")
    const nullCtx = Context.create<null>("round17-null")

    expect(() => numCtx.use()).toThrow(Context.NotFound)
    expect(numCtx.tryUse()).toBeUndefined()

    const observed = numCtx.provide(0, () =>
      strCtx.provide("", () =>
        boolCtx.provide(false, () =>
          nullCtx.provide(null, () => ({
            num: numCtx.use(),
            str: strCtx.use(),
            bool: boolCtx.use(),
            nil: nullCtx.use(),
            withoutThrows: numCtx.without(() => {
              try {
                numCtx.use()
                return "unexpected-success"
              } catch (error) {
                return error instanceof Context.NotFound ? error.name : String(error)
              }
            }),
          })),
        ),
      ),
    )

    expect(observed).toEqual({
      num: 0,
      str: "",
      bool: false,
      nil: null,
      withoutThrows: "round17-number",
    })
  })
})

describe("Round 17: id/id task timestamp rollover overflow contract", () => {
  test("rejects 48-bit timestamp overflow after sequence rollover without corrupting output", () => {
    const idModulePath = path.resolve(import.meta.dir, "../src/id/id.ts")
    const script = `
      import { Identifier } from ${JSON.stringify(idModulePath)};
      const MAX_48BIT = 281474976710655;
      const results = {};
      for (const [label, descending] of [["descending", true], ["ascending", false]]) {
        let last = "";
        for (let i = 0; i < 3844; i++) {
          last = Identifier.create("task", descending, MAX_48BIT);
        }
        let overflowMessage = "";
        try {
          Identifier.create("task", descending, MAX_48BIT);
        } catch (err) {
          overflowMessage = err instanceof Error ? err.message : String(err);
        }
        results[label] = {
          lastValid: Identifier.isCanonical("task", last) && !last.includes("undefined"),
          overflowMessage,
        };
      }
      console.log(JSON.stringify(results));
    `
    const run = Bun.spawnSync([process.execPath, "-e", script], {
      stdout: "pipe",
      stderr: "pipe",
    })

    expect(run.exitCode).toBe(0)
    const parsed = JSON.parse(run.stdout.toString("utf8").trim()) as Record<
      string,
      { lastValid: boolean; overflowMessage: string }
    >
    expect(parsed).toEqual({
      descending: {
        lastValid: true,
        overflowMessage: "Task ID timestamp exceeds the 48-bit field: 281474976710656",
      },
      ascending: {
        lastValid: true,
        overflowMessage: "Task ID timestamp exceeds the 48-bit field: 281474976710656",
      },
    })
  })
})

describe("Round 17: util/network-proxy-test error and response-body cleanup contract", () => {
  test("returns structured error for blank and malformed proxy URLs without throwing", async () => {
    const blank = await testNetworkProxy({ url: "   " })
    const malformed = await testNetworkProxy({ url: "not a valid proxy url" })

    expect(blank).toMatchObject({
      ok: false,
      status: "error",
      durationMs: 0,
      message: "network.proxy.url is required to test the proxy.",
    })
    expect(malformed.ok).toBe(false)
    expect(malformed.status).toBe("error")
    expect(malformed.message.length).toBeGreaterThan(0)
  })

  test("cancels response body streams cleanly on both success and non-success responses", async () => {
    let cancelCount = 0
    const makeStreamResponse = (status: number, statusText: string) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("payload"))
          },
          cancel() {
            cancelCount += 1
          },
        }),
        { status, statusText },
      )

    let call = 0
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => {
      call += 1
      return call === 1 ? makeStreamResponse(200, "OK") : makeStreamResponse(502, "Bad Gateway")
    }, { preconnect: globalThis.fetch.preconnect }))

    try {
      const okResult = await testNetworkProxy({ url: "http://127.0.0.1:8080" })
      const errResult = await testNetworkProxy({ url: "http://127.0.0.1:8080" })

      expect(okResult).toMatchObject({
        ok: true,
        status: "connected",
        statusCode: 200,
        message: "Proxy is reachable.",
      })
      expect(errResult).toMatchObject({
        ok: false,
        status: "error",
        statusCode: 502,
        message: "Bad Gateway",
      })
      expect(cancelCount).toBe(2)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
