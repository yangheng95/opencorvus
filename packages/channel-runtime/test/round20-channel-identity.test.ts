import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { subscribeEvents } from "../src/event-subscription"
import { canonicalDirectory, SharedSession } from "../src/shared-session"

test("server path syntax determines case, roots and separators on every client", () => {
  expect(canonicalDirectory("/srv/MyApp/./src/../")).toBe("/srv/MyApp")
  expect(canonicalDirectory("/srv/myapp")).toBe("/srv/myapp")
  expect(canonicalDirectory("/")).toBe("/")
  expect(canonicalDirectory("C:/Work/MyApp/../Project/")).toBe("c:\\work\\project")
  expect(canonicalDirectory("C:\\")).toBe("c:\\")
  expect(canonicalDirectory("\\\\Host\\Team\\MyApp\\")).toBe("\\\\host\\team\\myapp")
})

test("attached projects persist server identity in local storage and reopen independently", async () => {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "channel-identity-"))
  const signal = new AbortController().signal
  const baseUrl = "https://channels.example.org/service"
  try {
    const options = { dataDirectory, baseUrl, directory: "/srv/MyApp" }
    const shared = new SharedSession(options, signal)
    await shared.load()
    await shared.publish("original")
    const other = new SharedSession({ ...options, directory: "/srv/myapp" }, signal)
    await other.load()
    await other.publish("other")
    expect(await new SharedSession({ ...options, directory: "/srv/MyApp/" }, signal).load()).toBe("original")
    expect(await new SharedSession({ ...options, directory: "/srv/myapp" }, signal).load()).toBe("other")

    const sharedFile = path.join(dataDirectory, "explicit.json")
    await new SharedSession({ ...options, sharedFile }, signal).publish("explicit")
    expect(JSON.parse(await readFile(sharedFile, "utf8"))).toMatchObject({
      project: "/srv/MyApp",
      server: baseUrl,
      session_id: "explicit",
      version: 2,
    })

    const local = new SharedSession({ directory: dataDirectory, dataDirectory }, signal)
    await local.load()
    await local.publish("local")
    expect(
      JSON.parse(await readFile(path.join(dataDirectory, ".opencorvus", "shared-session.json"), "utf8")),
    ).toMatchObject({
      session_id: "local",
      version: 2,
    })
  } finally {
    await rm(dataDirectory, { recursive: true, force: true })
  }
})

for (const [directory, other, matching] of [
  ["/srv/MyApp", "/srv/myapp", "/srv/MyApp/./"],
  ["D:\\Team\\Repo", "D:\\Team\\Repo2", "d:/team/REPO/"],
] as const) {
  test(`global event stream delivers the matching project for ${directory}`, async () => {
    const frames = [other, matching].map(
      (project) =>
        `data: ${JSON.stringify({ directory: project, payload: { type: "server.connected", properties: { project } } })}\n\n`,
    )
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(frames.join(""), { headers: { "Content-Type": "text/event-stream" } }),
    })
    const controller = new AbortController()
    const delivered: unknown[] = []
    try {
      const client = createOpenCorvusClient({ baseUrl: server.url.origin, directory })
      await subscribeEvents(
        client,
        directory,
        AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
        async (event) => {
          delivered.push(event)
          controller.abort()
        },
        async () => {
          delivered.push("connected")
        },
      )
      expect(delivered).toEqual(["connected", { type: "server.connected", properties: { project: matching } }])
    } finally {
      controller.abort()
      await server.stop(true)
    }
  })
}

test("Windows share identity is anchored for standard and extended network paths", () => {
  for (const share of ["\\\\Host\\Team", "\\\\?\\UNC\\Host\\Team"]) {
    expect(canonicalDirectory(share + "\\..\\App")).toBe(share.toLowerCase() + "\\app")
    expect(canonicalDirectory(share + "/x/../../App/")).toBe(share.toLowerCase() + "\\app")
  }
})
