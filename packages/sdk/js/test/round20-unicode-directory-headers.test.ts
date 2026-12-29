import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client.js"

type RecordedRequest = {
  method: string
  pathname: string
  directoryQuery: string | null
  directoryHeader: string | null
  extraHeader: string | null
}

describe("Round 20 EG-04: Unicode x-opencorvus-directory across all JS SDK header input forms", () => {
  const unicodeDir = "C:\\workspaces\\甲 🦉\\project"
  const secondUnicodeDir = "C:\\workspaces\\乙 🦊\\override"
  const asciiDir = "C:\\workspaces\\plain\\project"
  let server: ReturnType<typeof Bun.serve>
  let baseUrl = ""
  const recorded: RecordedRequest[] = []

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        recorded.push({
          method: req.method,
          pathname: url.pathname,
          directoryQuery: url.searchParams.get("directory"),
          directoryHeader: req.headers.get("x-opencorvus-directory"),
          extraHeader: req.headers.get("x-trace-tag"),
        })
        if (url.pathname === "/global/health") {
          return Response.json({ healthy: true, version: "test" })
        }
        return Response.json([])
      },
    })
    baseUrl = `http://127.0.0.1:${server.port}`
  })

  afterAll(async () => {
    await server.stop(true)
  })

  test("promotes Unicode x-opencorvus-directory from typed params, per-call object headers, per-call tuple headers, and client default headers", async () => {
    recorded.length = 0
    const client = createOpenCorvusClient({ baseUrl })

    // 1. Typed params.x-opencorvus-directory (or params.headers) via session.list
    const res1 = await client.session.list(
      { "x-opencorvus-directory": unicodeDir },
      { throwOnError: true },
    )
    expect(res1.data).toEqual([])
    expect(recorded[0]).toEqual({
      method: "GET",
      pathname: "/session",
      directoryQuery: unicodeDir,
      directoryHeader: null,
      extraHeader: null,
    })

    // 2. Per-call options.headers as plain record
    const res2 = await client.session.list(
      {},
      {
        throwOnError: true,
        headers: {
          "X-OpenCorvus-Directory": unicodeDir,
          "x-trace-tag": "record-form",
        },
      },
    )
    expect(res2.data).toEqual([])
    expect(recorded[1]).toEqual({
      method: "GET",
      pathname: "/session",
      directoryQuery: unicodeDir,
      directoryHeader: null,
      extraHeader: "record-form",
    })

    // 3. Per-call options.headers as tuple array
    const res3 = await client.session.list(
      {},
      {
        throwOnError: true,
        headers: [
          ["x-opencorvus-directory", unicodeDir],
          ["x-trace-tag", "tuple-form"],
        ],
      },
    )
    expect(res3.data).toEqual([])
    expect(recorded[2]).toEqual({
      method: "GET",
      pathname: "/session",
      directoryQuery: unicodeDir,
      directoryHeader: null,
      extraHeader: "tuple-form",
    })

    // 4. Client default headers in createOpenCorvusClient({ headers })
    const defaultHeaderClient = createOpenCorvusClient({
      baseUrl,
      headers: {
        "x-opencorvus-directory": unicodeDir,
        "x-trace-tag": "client-default",
      },
    })
    const res4 = await defaultHeaderClient.session.list({}, { throwOnError: true })
    expect(res4.data).toEqual([])
    expect(recorded[3]).toEqual({
      method: "GET",
      pathname: "/session",
      directoryQuery: unicodeDir,
      directoryHeader: null,
      extraHeader: "client-default",
    })
  })

  test("preserves explicit query precedence, null deletion, ASCII override, later Unicode override, and global-route non-pollution", async () => {
    recorded.length = 0
    const client = createOpenCorvusClient({
      baseUrl,
      headers: { "x-opencorvus-directory": unicodeDir },
    })

    // Explicit query parameter takes precedence over Unicode default header
    await client.session.list({ directory: asciiDir }, { throwOnError: true })
    expect(recorded[0]).toMatchObject({
      pathname: "/session",
      directoryQuery: asciiDir,
      directoryHeader: null,
    })

    // Later ASCII header overrides earlier Unicode default header cleanly
    await client.session.list({}, { throwOnError: true, headers: { "x-opencorvus-directory": asciiDir } })
    expect(recorded[1]).toMatchObject({
      pathname: "/session",
      directoryQuery: null,
      directoryHeader: asciiDir,
    })

    // Later Unicode header overrides earlier Unicode default header cleanly
    await client.session.list({}, { throwOnError: true, headers: { "x-opencorvus-directory": secondUnicodeDir } })
    expect(recorded[2]).toMatchObject({
      pathname: "/session",
      directoryQuery: secondUnicodeDir,
      directoryHeader: null,
    })

    // Explicit null clears inherited Unicode header so fallback client directory applies
    const fallbackClient = createOpenCorvusClient({
      baseUrl,
      directory: asciiDir,
      headers: { "x-opencorvus-directory": unicodeDir },
    })
    await fallbackClient.session.list({}, { throwOnError: true, headers: { "x-opencorvus-directory": null } })
    expect(recorded[3]).toMatchObject({
      pathname: "/session",
      directoryQuery: asciiDir,
      directoryHeader: null,
    })

    // Global route does NOT fail Fetch Headers construction and does NOT receive ?directory=
    await client.global.health({ throwOnError: true })
    expect(recorded[4]).toMatchObject({
      pathname: "/global/health",
      directoryQuery: null,
      directoryHeader: null,
    })
  })

  test("rejects lone UTF-16 surrogates in Unicode x-opencorvus-directory with well-formed Unicode validation error", async () => {
    const client = createOpenCorvusClient({ baseUrl })
    let caught: unknown
    try {
      await client.session.list(
        {},
        {
          throwOnError: true,
          headers: { "x-opencorvus-directory": "C:\\bad\\\ud800\\dir" },
        },
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    const err = caught as Error & { code?: string; cause?: Error }
    expect(err.name).toBe("TextDecodingError")
    expect(err.code).toBe("INVALID_TEXT_ENCODING")
    expect(err.cause?.message).toMatch(/unpaired UTF-16 surrogate/i)
  })
})
