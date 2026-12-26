import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { ChannelAttachment } from "../src/channel/attachment"
import { attach } from "../src/cli/cmd/attach"
import { runRequest } from "../src/cli/cmd/run-client"
import { probeTarget } from "../src/cli/execution/diagnostics"
import { exportSession } from "../src/cli/execution/export"
import type { Target } from "../src/cli/execution/target"
import { Identifier } from "../src/id/id"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"

function remote(baseUrl: string, directory = "/work/中文 project"): Target {
  const sdk = createOpenCorvusClient({ baseUrl, directory, headers: { authorization: "Bearer test-transport" } })
  return { remote: true, sdk, directory, at: (dir) => remote(baseUrl, dir) }
}

function runCli(args: string[], home?: string) {
  const env = currentTestChildEnvironment({ NO_COLOR: "1" })
  if (home) env.OPENCORVUS_HOME = home
  return Bun.spawnSync([process.execPath, "src/index.ts", ...args], {
    cwd: path.resolve(import.meta.dir, ".."),
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  })
}

for (const args of [
  ["session", "list", "--format", "json", "--unknown-round19-option"],
  ["auth", "scan", "--json", "--unknown-round19-option"],
  ["mcp", "scan", "--json", "--unknown-round19-option"],
  ["db", "--json"],
  ["db", "SELECT 1", "--json", "--unknown-round19-option"],
  ["db", "SELECT 1", "--format=json", "--unknown-round19-option"],
]) {
  test(args.join(" ") + " produces a machine-readable error envelope", () => {
    const result = runCli(args)
    expect(result.exitCode, result.stderr.toString()).toBe(1)
    const event = JSON.parse(result.stdout.toString())
    expect(event.type).toBe("error")
    expect(event.timestamp).toBeGreaterThan(0)
    expect(event.error.name).toMatch(/\S/)
    expect(event.error.data.message).toMatch(args.length === 2 ? /\S/ : /unknown-round19-option/)
  }, 35_000)
}

test("database inspection and repair retain recovery evidence in their JSON errors", () => {
  const root = mkdtempSync(path.join(currentTestChildEnvironment().OPENCORVUS_TEST_PROCESS_ROOT!, "db-error-"))
  mkdirSync(path.join(root, "data"))
  const databasePath = path.join(root, "data", "opencorvus.db")
  writeFileSync(databasePath, "invalid SQLite database contents")
  for (const action of ["doctor", "repair"]) {
    const result = runCli(["db", action, "--json"], root)
    expect(result.exitCode, result.stderr.toString()).toBe(1)
    const event = JSON.parse(result.stdout.toString())
    expect(event.type).toBe("error")
    expect(event.error.data.path).toBe(databasePath)
    expect(event.error.data.message).toMatch(/\S/)
    expect(event.error.data.errorCode).toBe("SQLITE_NOTADB")
    if (action === "doctor") expect(event.error.data.status).toBe("integrity_error")
  }
}, 65_000)

test("attached and run clients correlate the server's status and request identifier", async () => {
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => Response.json({ name: "Conflict", data: { message: "Project changed" } }, {
      status: 409, headers: { "x-opencorvus-request-id": "req-19" },
    }),
  })
  const session = attach({ url: server.url.origin, dir: "/work" })
  await expect(session.result("global.health", session.client.global.health())).rejects.toMatchObject({
    name: "CliAttachError", data: { status: 409, requestID: "req-19", detail: "Project changed" },
  })
  await expect(runRequest("global.health", session.client.global.health())).rejects.toMatchObject({
    name: "Conflict", data: { statusCode: 409, requestID: "req-19", message: "Project changed" },
  })
})

test("a connected provider uses exact catalog membership independently of API key metadata", async () => {
  let model = "openai/team/model"
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      switch (new URL(req.url).pathname) {
        case "/provider":
          return Response.json({
            all: [
              { id: "openai", models: { "team/model": {} }, apiKeyConfigured: false },
              { id: "offline", models: { "team/model": {} }, apiKeyConfigured: true },
            ],
            connected: ["openai"], issues: [],
          })
        case "/config": return Response.json({ model })
        case "/global/health": return Response.json({ healthy: true })
        case "/vcs": case "/mcp": return Response.json({})
        default: return Response.json([])
      }
    },
  })
  const target = remote(server.url.origin)
  expect(await probeTarget(target)).toMatchObject({
    model, runnable: true, providers: [{ id: "openai", models: 1, apiKeyConfigured: false }],
  })
  for (model of ["openai/team", "offline/team/model"]) {
    expect(await probeTarget(target)).toMatchObject({ model, runnable: false })
  }
})

test("remote export verifies original attachment bytes and uses the stored media type and name", async () => {
  const sessionID = Identifier.ascending("session")
  const projectID = "project"
  const bytes = Buffer.from("<svg></svg>")
  const sha = createHash("sha256").update(bytes).digest("hex")
  const url = `/attachment/${projectID}/${sha}.svg`
  const reference = { url, mime: "image/svg+xml", sha, size: bytes.length, filename: "original.svg" }
  const requests: unknown[] = []
  let content = bytes
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const location = new URL(req.url)
      const route = location.pathname
      if (route === "/prefix/session/" + sessionID) return Response.json({ projectID, id: sessionID })
      if (route === "/prefix/session/" + sessionID + "/message")
        return Response.json([{ info: { sessionID }, parts: [{ type: "file", url, mime: reference.mime, filename: "alias" }] }])
      requests.push([route, req.headers.get("authorization")])
      if (route === "/prefix" + url + "/reference") return Response.json(reference)
      if (route === "/prefix" + url) return new Response(content, { headers: { "content-type": "application/octet-stream" } })
      return new Response("Unknown route", { status: 404 })
    },
  })
  const target = remote(server.url.origin + "/prefix")
  const snapshot = JSON.parse(await exportSession(target, sessionID, "json"))
  expect(snapshot.attachments).toEqual([{ ...reference, base64: bytes.toString("base64") }])
  expect(requests).toEqual([
    ["/prefix" + url + "/reference", "Bearer test-transport"],
    ["/prefix" + url, "Bearer test-transport"],
  ])
  content = Buffer.alloc(bytes.length)
  await expect(exportSession(target, sessionID, "json")).rejects.toThrow("Exported attachment bytes failed integrity check")
})

test("canonical padded and unpadded channel payloads round-trip through storage", async () => {
  const previous = process.env.OPENCORVUS_PUBLIC_URL
  process.env.OPENCORVUS_PUBLIC_URL = "https://channel.example.com"
  try {
    for (const data of ["AQI=", "AQI"]) {
      const input = ChannelAttachment.Input.parse({ filename: "sample.bin", mime: "application/octet-stream", data })
      const receipt = await ChannelAttachment.create(input)
      const stored = await ChannelAttachment.get(receipt.id)
      expect(stored?.bytes).toEqual(Buffer.from([1, 2]))
    }
    expect(() => ChannelAttachment.Input.parse({ filename: "file", mime: "text/plain", data: "AR==" }))
      .toThrow("invalid base64 payload")
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_PUBLIC_URL
    else process.env.OPENCORVUS_PUBLIC_URL = previous
  }
})
