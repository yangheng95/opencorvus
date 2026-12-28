import { expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client.js"
import { DEFAULT_SERVER_URL } from "../src/defaults.js"

const health = { healthy: true, version: "owned", paths: { database: "/data/test.db", data: "/data", home: "/home" } }
const directory = "C:\\owned project\\中文"

function environment(options: { retryEventOnce?: boolean } = {}) {
  const requests: Array<{ authorization: string | null; url: string; method: string; body: Uint8Array; mime: string | null }> = []
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      requests.push({ authorization: request.headers.get("authorization"), url: request.url, method: request.method, body: new Uint8Array(await request.arrayBuffer()), mime: request.headers.get("content-type") })
      if (url.pathname.endsWith("/event")) {
        if (options.retryEventOnce && requests.length === 1) return new Response("Owned temporary event failure", { status: 503 })
        return new Response('data: {"type":"server.connected","properties":{}}\n\n', { headers: { "Content-Type": "text/event-stream" } })
      }
      if (url.pathname.endsWith("/global/health")) return Response.json(health)
      if (request.method === "POST") return Response.json({ projectID: "owned-project", url: "/attachment/owned-project/original.bin", mime: "application/octet-stream", size: 4 })
      return Response.json({ id: "owned-project", worktree: url.searchParams.get("directory") })
    },
  })
  return { requests, origin: server.url.origin, [Symbol.dispose]() { server.stop(true) } }
}

test("parameterless client sends health and scoped requests to the default server", async () => {
  const client = createOpenCorvusClient()
  const urls: string[] = []
  const transport = (async (request: Request) => {
    urls.push(request.url)
    return Response.json(health)
  }) as typeof fetch
  expect((await client.global.health({ fetch: transport })).data).toEqual(health)
  await client.project.current({ directory }, { fetch: transport })
  expect(urls).toEqual([
    DEFAULT_SERVER_URL + "/global/health",
    DEFAULT_SERVER_URL + "/project/current?directory=" + encodeURIComponent(directory),
  ])
})

test("client sends the UTF-8 Basic credentials on the HTTP request", async () => {
  using env = environment()
  const sdk = createOpenCorvusClient({ baseUrl: env.origin, username: "样例", password: "é🌏" })
  await sdk.global.health()
  expect(env.requests[0]?.authorization).toBe("Basic 5qC35L6LOsOp8J+Mjw==")
})

test("SSE reconnect applies the same logical project directory to the next request", async () => {
  using env = environment({ retryEventOnce: true })
  const baseUrl = env.origin + "/global/selected"
  const sdk = createOpenCorvusClient({ baseUrl, directory })
  const stream = await sdk.event.subscribe(undefined, { sseMaxRetryAttempts: 2, sseDefaultRetryDelay: 1 })
  const events = []
  for await (const event of stream.stream) events.push(event)
  expect(events).toEqual([{ type: "server.connected", properties: {} }])
  expect(env.requests.map(row => row.url)).toEqual([scopedUrl(baseUrl, "/event"), scopedUrl(baseUrl, "/event")])
})

function scopedUrl(base: string, route: string, selected = directory) {
  const url = new URL(base + route)
  url.searchParams.set("directory", selected)
  return url.href
}

test("gateway channel messages bind one platform path and preserve the original body", async () => {
  using env = environment()
  const sdk = createOpenCorvusClient({ baseUrl: env.origin, directory })
  const body = { channel: "general", thread: "thread1", text: "hello", request_id: "message1" }
  await sdk.gateway.channel.message({ platform: "slack", ...body })
  const [request] = env.requests
  expect(request).toMatchObject({ method: "POST", url: scopedUrl(env.origin, "/gateway/channel/slack/message") })
  expect(JSON.parse(new TextDecoder().decode(request!.body))).toEqual(body)
})

for (const prefix of ["", "/api/opencorvus", "/global/opencorvus"]) {
  test(`logical project and global endpoints retain their actual scope at ${prefix || "/"}`, async () => {
    using env = environment()
    const baseUrl = env.origin + prefix
    const sdk = createOpenCorvusClient({ baseUrl, directory })
    expect((await sdk.project.current()).data).toMatchObject({ id: "owned-project", worktree: directory })
    expect((await sdk.global.health()).data).toEqual(health)
    expect(env.requests.map(row => ({ url: row.url, method: row.method }))).toEqual([
      { url: scopedUrl(baseUrl, "/project/current"), method: "GET" },
      { url: baseUrl + "/global/health", method: "GET" },
    ])
  })
}

test("a per-request service address receives the factory's project directory", async () => {
  using env = environment()
  const sdk = createOpenCorvusClient({ baseUrl: env.origin + "/api", directory })
  const baseUrl = env.origin + "/global/selected"
  expect((await sdk.project.current(undefined, { baseUrl })).data?.worktree).toBe(directory)
  expect(env.requests.map(row => row.url)).toEqual([scopedUrl(baseUrl, "/project/current")])
})

test("a per-request fetch carries the same logical project scope", async () => {
  using env = environment()
  const selections: string[] = []
  const sdk = createOpenCorvusClient({ baseUrl: env.origin, directory })
  const selectedFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    selections.push("selected-request-fetch")
    return fetch(input, init)
  }) as typeof fetch
  expect((await sdk.project.current(undefined, { fetch: selectedFetch })).data?.worktree).toBe(directory)
  expect(selections).toEqual(["selected-request-fetch"])
  expect(env.requests.map(row => row.url)).toEqual([scopedUrl(env.origin, "/project/current")])
})

test("an explicitly selected directory overrides the factory default", async () => {
  using env = environment()
  const sdk = createOpenCorvusClient({ baseUrl: env.origin + "/global/selected", directory })
  const selected = "D:\\another selected project"
  expect((await sdk.project.current({ directory: selected })).data?.worktree).toBe(selected)
  const observed = new URL(env.requests[0]!.url)
  expect({ origin: observed.origin, path: observed.pathname, directory: observed.searchParams.get("directory") })
    .toEqual({ origin: env.origin, path: "/global/selected/project/current", directory: selected })
})

test("scoped uploads deliver their actual binary body and declared content type", async () => {
  using env = environment()
  const baseUrl = env.origin + "/global/selected"
  const sdk = createOpenCorvusClient({ baseUrl, directory })
  const bytes = new Uint8Array([0, 255, 13, 10])
  expect((await sdk.attachment.create({ filename: "original.bin", body: new Blob([bytes]) },
    { headers: { "Content-Type": "application/octet-stream" }, throwOnError: true })).data)
    .toMatchObject({ projectID: "owned-project", size: bytes.length })
  const url = new URL(scopedUrl(baseUrl, "/attachment"))
  url.searchParams.set("filename", "original.bin")
  const observed = new URL(env.requests[0]!.url)
  expect({ pathname: observed.pathname, query: Object.fromEntries(observed.searchParams) })
    .toEqual({ pathname: url.pathname, query: Object.fromEntries(url.searchParams) })
  expect(env.requests[0]).toMatchObject({ method: "POST", body: bytes, mime: "application/octet-stream" })
})

for (const customFetch of [false, true]) {
  test(`SSE project events carry the logical directory with ${customFetch ? "request" : "configured"} fetch`, async () => {
    using env = environment()
    const baseUrl = env.origin + "/global/selected"
    const sdk = createOpenCorvusClient({ baseUrl, directory })
    const stream = await sdk.event.subscribe(undefined, { sseMaxRetryAttempts: 1, ...(customFetch ? { fetch } : {}) })
    for await (const event of stream.stream) {
      expect(event).toEqual({ type: "server.connected", properties: {} })
      break
    }
    expect(env.requests.map(row => row.url)).toEqual([scopedUrl(baseUrl, "/event")])
  })
}

test("implicit project directory preserves Unicode and validates only when injected", async () => {
  using env = environment()
  const exact = "  C:/目录/🌍\u00a0"
  await createOpenCorvusClient({ baseUrl: env.origin, directory: exact }).project.current()
  const client = createOpenCorvusClient({ baseUrl: env.origin, directory: "\ud800" })
  await client.project.current({ directory })
  expect(env.requests.map(({ url }) => new URL(url).searchParams.get("directory"))).toEqual([exact, directory])
  await expect(client.project.current(undefined, { throwOnError: true })).rejects.toMatchObject({ code: "INVALID_TEXT_ENCODING" })
})
