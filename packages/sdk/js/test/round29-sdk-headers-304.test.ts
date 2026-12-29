import { describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client"
import { mergeHeaders } from "../src/gen/client/utils.gen"
import { patchGeneratedSdkHeaders, patchTransportTemplate } from "../script/build"

describe("Round 29 DN-01 & DN-04: JS SDK Headers/Tuple Merging and 304 Not Modified", () => {
  test("DN-01: mergeHeaders preserves Headers instances, [string, string][] tuple arrays, and plain records", () => {
    const fromHeaders = mergeHeaders(
      { "Content-Type": "application/json" },
      new Headers({ "x-opencorvus-directory": "/workspace/project-b", "x-custom": "from-headers" }),
    )
    expect(fromHeaders.get("content-type")).toBe("application/json")
    expect(fromHeaders.get("x-opencorvus-directory")).toBe("/workspace/project-b")
    expect(fromHeaders.get("x-custom")).toBe("from-headers")

    const fromTuples = mergeHeaders(
      { "Content-Type": "application/json" },
      [
        ["x-opencorvus-directory", "/workspace/project-b"],
        ["x-multi", "first"],
        ["x-multi", "second"],
      ],
    )
    expect(fromTuples.get("content-type")).toBe("application/json")
    expect(fromTuples.get("x-opencorvus-directory")).toBe("/workspace/project-b")
    expect(fromTuples.get("x-multi")).toBe("first, second")
    expect(fromTuples.get("0")).toBeNull()
  })

  test("DN-01: POST/PATCH and GET SDK operations preserve Headers and tuple arrays and suppress default ?directory override", async () => {
    const captured: Array<{ method: string; url: string; headerDir: string | null; zeroHeader: string | null; contentType: string | null }> = []
    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/workspace/project-a",
      fetch: async (input) => {
        const req = input instanceof Request ? input : new Request(input)
        captured.push({
          method: req.method,
          url: req.url,
          headerDir: req.headers.get("x-opencorvus-directory"),
          zeroHeader: req.headers.get("0"),
          contentType: req.headers.get("content-type"),
        })
        return new Response(JSON.stringify({ id: "note_1", content: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })

    // 1. POST write with Headers instance targeting Project B
    await client.quicknote.create(
      { createQuickNoteRequest: { content: "DN-01 via Headers" } },
      { headers: new Headers({ "x-opencorvus-directory": "/workspace/project-b" }) },
    )
    expect(captured.length).toBe(1)
    expect(new URL(captured[0]!.url).searchParams.get("directory")).toBeNull()
    expect(captured[0]!.headerDir).toBe("/workspace/project-b")
    expect(captured[0]!.contentType).toBe("application/json")
    expect(captured[0]!.zeroHeader).toBeNull()

    // 2. POST write with tuple array targeting Project B
    await client.quicknote.create(
      { createQuickNoteRequest: { content: "DN-01 via Tuples" } },
      { headers: [["x-opencorvus-directory", "/workspace/project-b"]] },
    )
    expect(captured.length).toBe(2)
    expect(new URL(captured[1]!.url).searchParams.get("directory")).toBeNull()
    expect(captured[1]!.headerDir).toBe("/workspace/project-b")
    expect(captured[1]!.contentType).toBe("application/json")
    expect(captured[1]!.zeroHeader).toBeNull()

    // 3. GET read with tuple array targeting Project B
    await client.project.current(undefined, {
      headers: [["x-opencorvus-directory", "/workspace/project-b"]],
    })
    expect(captured.length).toBe(3)
    expect(new URL(captured[2]!.url).searchParams.get("directory")).toBeNull()
    expect(captured[2]!.headerDir).toBe("/workspace/project-b")
    expect(captured[2]!.zeroHeader).toBeNull()
  })

  test("DN-04: Declared 304 Not Modified responses on attachment.get and task.board return typed bodyless unchanged results without untyped {} errors", async () => {
    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/workspace/project-a",
      fetch: async () =>
        new Response(null, {
          status: 304,
          headers: { etag: '"etag-dn04"' },
        }),
    })

    // 1. throwOnError: false (default) on task.board -> data: undefined, error: undefined, status 304
    const boardRes = await client.task.board({ taskID: "tsk_dn04" })
    expect(boardRes.response.status).toBe(304)
    expect(boardRes.response.headers.get("etag")).toBe('"etag-dn04"')
    expect(boardRes.data).toBeUndefined()
    expect(boardRes.error).toBeUndefined()

    // 2. throwOnError: true on attachment.get -> resolves cleanly with status 304, never throws {}
    const attRes = await client.attachment.get(
      { projectID: "prj_dn04", name: "file.txt" },
      { throwOnError: true },
    )
    expect(attRes.response.status).toBe(304)
    expect(attRes.data).toBeUndefined()

    // 3. responseStyle: "data" on task.board -> resolves undefined
    const dataOnly = await client.task.board(
      { taskID: "tsk_dn04" },
      { responseStyle: "data", throwOnError: true },
    )
    expect(dataOnly).toBeUndefined()
  })

  test("Generator helpers patchTransportTemplate and patchGeneratedSdkHeaders preserve invariants", () => {
    const sampleSdk = [
      'import { buildClientParams, type Client } from "./client/index.js"',
      'const call = (options?: any, params?: any) => ({',
      '  headers: {',
      '    "Content-Type": "application/json",',
      '    ...options?.headers,',
      '    ...params.headers,',
      '  },',
      '})',
    ].join("\n")
    const patched = patchGeneratedSdkHeaders(sampleSdk)
    expect(patched).toContain("buildClientParams, mergeHeaders,")
    expect(patched).toContain('mergeHeaders({ "Content-Type": "application/json" }, options?.headers, params.headers)')

    const sampleRequestTypes = `Pick<ServerSentEventsOptions<TData>, "onRequest" | "sseMaxRetryAttempts"> { security?: ReadonlyArray<Auth>; url: Url }`
    const patchedTypes = patchTransportTemplate("requestTypes", sampleRequestTypes)
    expect(patchedTypes).toContain("allowNotModified?: boolean;")
  })
})
