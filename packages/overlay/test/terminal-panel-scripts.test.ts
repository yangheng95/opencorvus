import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority } from "../src/services/api"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { loadProjectPackageScripts } from "../src/components/terminal/panel"

afterEach(() => {
  __setHostTransportForTest(undefined)
})

function stubHost(reply: (input: TransportRequest) => { body: unknown; status?: number }) {
  const requests: Array<{ method: string; path: string; directory?: string }> = []
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(input: TransportRequest) {
      requests.push({
        method: input.method,
        path: input.path,
        directory: typeof input.query?.directory === "string" ? input.query.directory : undefined,
      })
      const { body, status = 200 } = reply(input)
      return { status, headers: {}, ok: status < 400, body: body as T }
    },
    openStream() {
      throw new Error("Unexpected stream")
    },
    async native() {
      throw new Error("Unexpected native command")
    },
  } satisfies HostTransport)
  return requests
}

test("loadProjectPackageScripts returns undefined after HTTP 200 file/stat when root package.json is absent", async () => {
  const requests = stubHost(() => ({ body: [] }))
  const result = await loadProjectPackageScripts("/workspace/python-app", captureApiAuthority(), new AbortController().signal)
  expect(result).toBeUndefined()
  expect(requests).toEqual([{ method: "POST", path: "file/stat", directory: "/workspace/python-app" }])
})

test("loadProjectPackageScripts reads and parses scripts when file/stat confirms a root package.json file", async () => {
  const requests = stubHost((request) => {
    if (request.path === "file/stat") {
      return {
        body: [
          {
            absolute: "/workspace/ts-app/package.json",
            entryIdentity: "id-1",
            entryKind: "file",
            ignored: false,
            name: "package.json",
            path: "package.json",
            type: "file",
          },
        ],
      }
    }
    return {
      body: {
        type: "text",
        content: JSON.stringify({
          packageManager: "bun@1.4.3",
          scripts: { lint: "biome check", test: "bun test" },
        }),
      },
    }
  })
  const result = await loadProjectPackageScripts("/workspace/ts-app", captureApiAuthority(), new AbortController().signal)
  expect(result).toEqual({
    runner: "bun",
    scripts: [
      { name: "test", command: "bun test" },
      { name: "lint", command: "biome check" },
    ],
  })
  expect(requests).toEqual([
    { method: "POST", path: "file/stat", directory: "/workspace/ts-app" },
    { method: "GET", path: "file/content", directory: "/workspace/ts-app" },
  ])
})
