import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client.js"
import { createClient } from "../src/gen/client/client.gen.js"
import { getUnicodeDirectoryHeader, mergeHeaders } from "../src/gen/client/utils.gen.js"
import { patchTransportTemplate } from "../script/build.js"

describe("Round 22 EU-08: JS SDK blank directory query, Basic Auth Unicode header preservation, and 204 empty responses", () => {
  const unicodeDir = "C:\\workspaces\\sdk-项目-🚀\\demo"
  let server: ReturnType<typeof Bun.serve>
  let baseUrl = ""
  const recorded: Array<{ pathname: string; directoryQuery: string | null; directoryHeader: string | null }> = []

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        recorded.push({
          pathname: url.pathname,
          directoryQuery: url.searchParams.get("directory"),
          directoryHeader: req.headers.get("x-opencorvus-directory"),
        })
        if (url.pathname === "/empty-204") {
          return new Response(null, { status: 204 })
        }
        if (url.pathname === "/empty-204-json") {
          return new Response(null, { status: 204, headers: { "content-type": "application/json" } })
        }
        return Response.json([])
      },
    })
    baseUrl = `http://127.0.0.1:${server.port}`
  })

  afterAll(async () => {
    await server.stop(true)
  })

  test("promotes Unicode x-opencorvus-directory when explicit directory query is empty or whitespace-only", async () => {
    recorded.length = 0
    const client = createOpenCorvusClient({
      baseUrl,
      headers: { "x-opencorvus-directory": unicodeDir },
    })

    const resEmpty = await client.session.list({ directory: "" }, { throwOnError: true })
    expect(resEmpty.data).toEqual([])
    expect(recorded[0]).toEqual({
      pathname: "/session",
      directoryQuery: unicodeDir,
      directoryHeader: null,
    })

    const resWhitespace = await client.session.list({ directory: "   " }, { throwOnError: true })
    expect(resWhitespace.data).toEqual([])
    expect(recorded[1]).toEqual({
      pathname: "/session",
      directoryQuery: unicodeDir,
      directoryHeader: null,
    })
  })

  test("mergeHeaders preserves Unicode x-opencorvus-directory WeakMap metadata when adding Authorization", () => {
    const initial = mergeHeaders({
      "x-opencorvus-directory": unicodeDir,
      "x-custom": "keep",
    })
    expect(getUnicodeDirectoryHeader(initial)).toBe(unicodeDir)

    const withAuth = mergeHeaders(initial)
    withAuth.delete("authorization")
    withAuth.set("authorization", "Basic dGVzdDp0b2tlbg==")
    expect(getUnicodeDirectoryHeader(withAuth)).toBe(unicodeDir)
    expect(withAuth.get("x-custom")).toBe("keep")
    expect(withAuth.get("authorization")).toBe("Basic dGVzdDp0b2tlbg==")
  })

  test("returns undefined for 204 No Content without Content-Type under default parseAs: auto", async () => {
    const raw = createClient({ baseUrl })

    const autoFields = await raw.get({ url: "/empty-204" })
    expect(autoFields.response.status).toBe(204)
    expect(autoFields.data).toBeUndefined()
    expect(autoFields.error).toBeUndefined()

    const autoDataOnly = await raw.get({ url: "/empty-204", responseStyle: "data", throwOnError: true })
    expect(autoDataOnly).toBeUndefined()

    const explicitText = await raw.get({ url: "/empty-204", parseAs: "text", throwOnError: true })
    expect(explicitText.data).toBe("")

    const jsonHeader204 = await raw.get({ url: "/empty-204-json", throwOnError: true })
    expect(jsonHeader204.data).toEqual({})
  })

  test("patchTransportTemplate('fetch', ...) embeds the 204 Content-Type-less empty-body rule cleanly", async () => {
    const base = new URL("../node_modules/@hey-api/openapi-ts/dist/clients/", import.meta.url)
    const template = await Bun.file(new URL("fetch/client.ts", base)).text()
    const patched = patchTransportTemplate("fetch", template)
    expect(patched).toContain(
      'if (response.status === 204 && opts.parseAs === "auto" && !response.headers.get("Content-Type"))',
    )
  })
})
