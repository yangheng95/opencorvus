import { describe, expect, test } from "bun:test"
import { patchTransportTemplate } from "../script/build.js"

async function patchedClient() {
  const base = new URL("../node_modules/@hey-api/openapi-ts/dist/clients/", import.meta.url)
  const template = await Bun.file(new URL("fetch/client.ts", base)).text()
  const patched = patchTransportTemplate("fetch", template)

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

  return mod.createClient
}

describe("SDK request body serialization", () => {
  test("uses the actual wire type for raw data and the default serializer for JSON", async () => {
    const createClient = await patchedClient()
    const requests: Request[] = []
    const transport = Object.assign(async (input: RequestInfo | URL) => {
      if (!(input instanceof Request)) throw new TypeError("Expected Request")
      requests.push(input)
      return new Response(null, { status: 204 })
    }, { preconnect: fetch.preconnect })
    const client = createClient({ baseUrl: "http://localhost", fetch: transport, throwOnError: true })
    async function send(body: unknown, contentType?: string) {
      await client.post({ url: "/upload", body, headers: contentType ? { "Content-Type": contentType } : {} })
      return requests.shift()!
    }
    const form = new FormData()
    form.set("field", "value")
    const multipart = await send(form)
    expect(multipart.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=.+/)
    expect((await multipart.formData()).get("field")).toBe("value")
    const encoded = await send(new URLSearchParams({ field: "a b" }))
    expect(encoded.headers.get("content-type")).toMatch(/^application\/x-www-form-urlencoded/i)
    expect(await encoded.text()).toBe("field=a+b")
    const blob = await send(new Blob(["ABC"], { type: "text/plain" }))
    expect(blob.headers.get("content-type")?.split(";")[0]).toBe("text/plain")
    expect(await blob.text()).toBe("ABC")
    const empty = await send(new Blob([]))
    expect([empty.headers.get("content-type"), (await empty.arrayBuffer()).byteLength]).toEqual([null, 0])
    const bytes = await send(new Uint8Array([0, 65, 66, 67]).subarray(1))
    expect([bytes.headers.get("content-type"), ...new Uint8Array(await bytes.arrayBuffer())]).toEqual([null, 65, 66, 67])
    const explicit = await send(new Uint8Array([65]), "application/octet-stream")
    expect(explicit.headers.get("content-type")).toBe("application/octet-stream")
    expect(await explicit.text()).toBe("A")
    const json = await send({ ok: true })
    expect(json.headers.get("content-type")).toBe("application/json")
    expect(await json.json()).toEqual({ ok: true })
    for (const type of ['text/plain; name="file.json"', "application/json-seq"]) {
      expect(await (await send("alpha", type)).text()).toBe("alpha")
    }
    for (const type of ["application/json; charset=utf-8", "application/vnd.api+JSON"]) {
      expect(await (await send("alpha", type)).text()).toBe('"alpha"')
    }
    client.setConfig({ headers: { "content-type": "application/json" } })
    const typed = await send(new Blob(["{}"], { type: "text/plain" }))
    expect(typed.headers.get("content-type")).toBe("application/json")
    expect(await typed.text()).toBe("{}")
  })

  test("honors client and request serializers in order", async () => {
    const client = (await patchedClient())({
      baseUrl: "http://localhost",
      headers: { "Content-Type": "text/plain" },
      bodySerializer: () => "configured-wire",
      fetch: Object.assign(async (request: RequestInfo | URL) => Response.json(await (request as Request).text()),
        { preconnect: fetch.preconnect }),
    })
    const options = { url: "/upload", body: new Blob(["content"]), throwOnError: true } as const
    expect((await client.post(options)).data).toBe("configured-wire")
    expect((await client.post({ ...options, body: "alpha" })).data).toBe("configured-wire")
    expect((await client.post({ ...options, body: "raw", bodySerializer: null })).data).toBe("raw")
    expect((await client.post({ ...options, bodySerializer: () => "request-wire" })).data).toBe("request-wire")
  })

  test("streams ordered bytes to an HTTP receiver and forwards cancellation", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) { return Response.json([...new Uint8Array(await request.arrayBuffer())]) },
    })
    try {
      const client = (await patchedClient())({ baseUrl: server.url.origin, throwOnError: true })
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]))
          controller.enqueue(new Uint8Array([3, 4]))
          controller.close()
        },
      })
      expect((await client.post({ url: "/upload", body })).data).toEqual([1, 2, 3, 4])
      const abort = new AbortController()
      abort.abort()
      await expect(client.post({ url: "/upload", body: new ReadableStream(), signal: abort.signal }))
        .rejects.toMatchObject({ name: "AbortError" })
    } finally {
      await server.stop(true)
    }
  })
})
