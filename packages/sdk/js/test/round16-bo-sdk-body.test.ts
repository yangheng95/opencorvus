import { describe, expect, test } from "bun:test"
import { patchTransportTemplate } from "../script/build.js"

describe("Round 16 SDK fetch transport body serialization (BO-01)", () => {
  test("patched fetch client preserves raw bytes for text/plain, Uint8Array, and Blob while still serializing JSON", async () => {
    const base = new URL("../node_modules/@hey-api/openapi-ts/dist/clients/", import.meta.url)
    const template = await Bun.file(new URL("fetch/client.ts", base)).text()
    const patched = patchTransportTemplate("fetch", template)
    expect(patched).toContain("isBinaryOrFormBody")
    expect(patched).toContain("isNonJsonTextBody")

    const utilsUrl = new URL("../src/gen/client/utils.gen.js", import.meta.url).href
    const coreUtilsUrl = new URL("../src/gen/core/utils.gen.js", import.meta.url).href
    const sseUrl = new URL("../src/gen/core/serverSentEvents.gen.js", import.meta.url).href
    const rewritten = patched
      .replaceAll("'../core/serverSentEvents'", JSON.stringify(sseUrl))
      .replaceAll("'../core/utils'", JSON.stringify(coreUtilsUrl))
      .replaceAll("'./utils'", JSON.stringify(utilsUrl))
      .replaceAll('"../core/serverSentEvents"', JSON.stringify(sseUrl))
      .replaceAll('"../core/utils"', JSON.stringify(coreUtilsUrl))
      .replaceAll('"./utils"', JSON.stringify(utilsUrl))
    const code = new Bun.Transpiler({ loader: "ts" }).transformSync(rewritten)
    const mod: { createClient: typeof import("../src/gen/client/client.gen.js").createClient } = await import(
      "data:text/javascript;base64," + Buffer.from(code).toString("base64")
    )

    const recorded: Array<{ contentType: string | null; bytes: number[] }> = []
    const transport: typeof fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const req = input as Request
        const clone = req.clone()
        const buf = new Uint8Array(await clone.arrayBuffer())
        recorded.push({ contentType: req.headers.get("Content-Type"), bytes: Array.from(buf) })
        return new Response(JSON.stringify({ ticket: "00000000-0000-4000-8000-000000000001" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      },
      { preconnect: fetch.preconnect },
    )

    const client = mod.createClient({ baseUrl: "http://127.0.0.1:18343", fetch: transport })

    await client.post({
      url: "/global/transport/stream",
      body: "hello",
      headers: { "Content-Type": "text/plain" },
    })
    await client.post({
      url: "/global/transport/stream",
      body: new Uint8Array([65, 66, 67]),
      headers: { "Content-Type": "application/octet-stream" },
    })
    await client.post({
      url: "/global/transport/stream",
      body: new Blob(["ABC"], { type: "application/octet-stream" }),
      headers: { "Content-Type": "application/octet-stream" },
    })
    await client.post({
      url: "/global/transport/stream",
      body: { ok: true },
      headers: { "Content-Type": "application/json" },
    })

    expect(recorded).toEqual([
      { contentType: "text/plain", bytes: [104, 101, 108, 108, 111] },
      { contentType: "application/octet-stream", bytes: [65, 66, 67] },
      { contentType: "application/octet-stream", bytes: [65, 66, 67] },
      {
        contentType: "application/json",
        bytes: Array.from(new TextEncoder().encode('{"ok":true}')),
      },
    ])
  })
})
