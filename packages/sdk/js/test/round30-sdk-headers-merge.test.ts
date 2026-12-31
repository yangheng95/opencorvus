import { describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client"
import { patchGeneratedSdkHeaders } from "../script/build"

describe("Round 30 DR-03: JS SDK Header Merging Across All HTTP Verbs", () => {
  test("DR-03: GET operations with typed x-opencorvus-directory preserve options.headers (Headers, tuples, and plain records) including If-None-Match 304", async () => {
    const captured: Array<{
      method: string
      url: string
      directory: string | null
      ifNoneMatch: string | null
      custom: string | null
    }> = []

    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/workspace/default-dir",
      fetch: async (input) => {
        const req = input instanceof Request ? input : new Request(input)
        captured.push({
          method: req.method,
          url: req.url,
          directory: req.headers.get("x-opencorvus-directory"),
          ifNoneMatch: req.headers.get("if-none-match"),
          custom: req.headers.get("x-trace-id"),
        })
        if (req.headers.get("if-none-match") === '"v1"') {
          return new Response(null, { status: 304, headers: { etag: '"v1"' } })
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })

    // 1. Headers instance + typed x-opencorvus-directory -> preserves If-None-Match -> 304, typed param wins for directory
    const resHeaders = await client.attachment.get(
      { projectID: "prj_dr03", name: "report.txt", "x-opencorvus-directory": "/workspace/project-a" },
      {
        headers: new Headers({
          "If-None-Match": '"v1"',
          "x-trace-id": "hdr-1",
          "x-opencorvus-directory": "/workspace/overridden",
        }),
      },
    )
    expect(resHeaders.response.status).toBe(304)
    expect(captured[0]).toEqual({
      method: "GET",
      url: "http://127.0.0.1:4096/attachment/prj_dr03/report.txt",
      directory: "/workspace/project-a",
      ifNoneMatch: '"v1"',
      custom: "hdr-1",
    })

    // 2. Tuple array + typed x-opencorvus-directory -> preserves If-None-Match -> 304
    const resTuples = await client.attachment.get(
      { projectID: "prj_dr03", name: "report.txt", "x-opencorvus-directory": "/workspace/project-a" },
      {
        headers: [
          ["If-None-Match", '"v1"'],
          ["x-trace-id", "tuple-2"],
        ],
      },
    )
    expect(resTuples.response.status).toBe(304)
    expect(captured[1]).toEqual({
      method: "GET",
      url: "http://127.0.0.1:4096/attachment/prj_dr03/report.txt",
      directory: "/workspace/project-a",
      ifNoneMatch: '"v1"',
      custom: "tuple-2",
    })

    // 3. Plain record + typed x-opencorvus-directory on GET /agent -> preserves custom headers
    await client.app.agents(
      { "x-opencorvus-directory": "/workspace/project-a" },
      { headers: { "x-trace-id": "record-3" } },
    )
    expect(captured[2]).toEqual({
      method: "GET",
      url: "http://127.0.0.1:4096/agent",
      directory: "/workspace/project-a",
      ifNoneMatch: null,
      custom: "record-3",
    })
  })

  test("DR-03: DELETE operations with typed x-opencorvus-directory preserve options.headers", async () => {
    const captured: Array<{
      method: string
      directory: string | null
      custom: string | null
    }> = []

    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/workspace/default-dir",
      fetch: async (input) => {
        const req = input instanceof Request ? input : new Request(input)
        captured.push({
          method: req.method,
          directory: req.headers.get("x-opencorvus-directory"),
          custom: req.headers.get("x-trace-id"),
        })
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })

    await client.session.delete(
      { sessionID: "ses_dr03", "x-opencorvus-directory": "/workspace/project-b" },
      { headers: new Headers({ "x-trace-id": "del-1" }) },
    )
    expect(captured[0]).toEqual({
      method: "DELETE",
      directory: "/workspace/project-b",
      custom: "del-1",
    })
  })

  test("DR-03: patchGeneratedSdkHeaders patches both Content-Type and bare-params operations", () => {
    const sampleSdk = [
      'import { buildClientParams, type Client } from "./client/index.js"',
      'const postCall = (options?: any, params?: any) => client.post({',
      '  url: "/log",',
      '  ...options,',
      '  ...params,',
      '  headers: {',
      '    "Content-Type": "application/json",',
      '    ...options?.headers,',
      '    ...params.headers,',
      '  },',
      '})',
      'const getCall = (options?: any, params?: any) => client.get({',
      '  url: "/agent",',
      '  ...options,',
      '  ...params,',
      '})',
    ].join("\n")

    const patched = patchGeneratedSdkHeaders(sampleSdk)
    expect(patched).toContain("buildClientParams, mergeHeaders,")
    expect(patched).toContain('headers: mergeHeaders({ "Content-Type": "application/json" }, options?.headers, params.headers)')
    expect(patched).toContain("headers: mergeHeaders(options?.headers, params.headers),")
  })
})
