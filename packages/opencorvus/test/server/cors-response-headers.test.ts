import { afterEach, describe, expect, test } from "bun:test"
import {
  STREAM_SOCKET_METHOD_HEADER,
  STREAM_SOCKET_PATH,
  STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TARGET_HEADER,
  STREAM_SOCKET_TICKET_PREFIX,
} from "@opencorvus-ai/transport-protocol"
import { Server } from "../../src/server/server"
import { configureCorsOrigins } from "../../src/server/cors"
import fs from "node:fs/promises"
import path from "node:path"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { publicUnknownErrorMessage } from "../../src/server/error-handler"
import { Log } from "../../src/util/log"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  configureCorsOrigins()
  Server.resetProjectRoutesAppForTest()
  await Log.close()
  await resetMemoryDatabase()
})

describe("Server cross-origin response contract", () => {
  const exposedHeaders = [
    "Content-Disposition",
    "Content-Range",
    "ETag",
    "x-opencorvus-request-id",
    "x-opencorvus-goal-owner-boundary",
    "x-next-cursor-updated",
    "x-next-cursor-session-id",
    "x-opencorvus-has-more",
    "x-opencorvus-next-cursor",
  ]

  test("the bound listener admits same-origin and configured clients and reports foreign requests as 403", async () => {
    const vite = "http://localhost:5173"
    const listener = Server.listenPrepared({ hostname: "127.0.0.1", port: 0, randomPort: true, cors: [vite] })
    const health = new URL("/global/health", listener.url)
    try {
      for (const origin of [listener.url.origin, "tauri://localhost", vite]) {
        const response = await fetch(health, { headers: { origin } })
        expect([response.status, response.headers.get("access-control-allow-origin")]).toEqual([200, origin])
        expect(await response.json()).toMatchObject({ healthy: true })
      }
      for (const method of ["GET", "OPTIONS"]) {
        const origin = "http://localhost:9999"
        const response = await fetch(health, { method, headers: { origin, host: "localhost:9999" } })
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ name: "RequestOriginForbiddenError", data: { origin } })
      }
    } finally {
      await listener.stop(true)
    }
  })

  test("the production stream admits the same browser origins as its HTTP ticket endpoint", async () => {
    const vite = "http://localhost:5173"
    const listener = Server.listenPrepared({ hostname: "127.0.0.1", port: 0, randomPort: true, cors: [vite] })
    const endpoint = new URL(STREAM_SOCKET_PATH, listener.url)
    const socketUrl = new URL(endpoint)
    socketUrl.protocol = "ws:"
    try {
      const denied = await fetch(endpoint, { headers: { origin: "http://localhost:9999" } })
      expect(denied.status).toBe(403)
      expect(await denied.json()).toMatchObject({ name: "StreamTransportError", data: { code: "origin-forbidden" } })
      for (const origin of [listener.url.origin, "https://tauri.localhost", vite]) {
        const admission = await fetch(endpoint, {
          method: "POST",
          headers: {
            origin,
            [STREAM_SOCKET_METHOD_HEADER]: "GET",
            [STREAM_SOCKET_TARGET_HEADER]: "/work-ledger/events",
          },
        })
        expect([admission.status, admission.headers.get("access-control-allow-origin")]).toEqual([200, origin])
        const { ticket } = await admission.json()
        const socket = new WebSocket(socketUrl, {
          headers: { origin },
          protocols: [STREAM_SOCKET_PROTOCOL, STREAM_SOCKET_TICKET_PREFIX + ticket],
        })
        try {
          const first = await new Promise<string>((resolve, reject) => {
            socket.onmessage = (event) => resolve(event.data)
            socket.onclose = (event) => reject(new Error(`Stream closed during admission: ${event.code}`))
            socket.onerror = () => reject(new Error(`Stream failed for ${origin}`))
          })
          expect(JSON.parse(first)).toMatchObject({ type: "response", status: 200, streaming: true })
        } finally {
          socket.close()
        }
      }
    } finally {
      await listener.stop(true)
    }
  })

  test.each([
    "",
    "null",
    "http://localhost:9999",
    "http://127.0.0.1:9999",
    "http://[::1]:9999",
    "https://evil.example",
    "https://opencorvus.ai",
    "https://app.opencorvus.ai",
    "https://opencorvus.ai.evil.example",
    "http://tauri.localhost:9999",
    "tauri://localhost/",
    "http://localhost:80@evil.com",
    "http://localhost:3000.evil.com",
    "http://127.0.0.1:80@evil.com",
    "http://127.0.0.1:7878.evil.com",
    "http://localhost.evil.com:3000",
    "http://localhost:",
    "http://localhost/",
    "http://localhost/api",
    "http://localhost?next=evil",
    "http://localhost#frag",
    "http://user@localhost",
    "https://localhost",
    "ftp://localhost",
    "javascript://localhost",
  ])("foreign or malformed origin %j receives the named error contract", async (origin) => {
    const response = await Server.App().request("http://localhost/global/health", { headers: { origin } })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ name: "RequestOriginForbiddenError", data: { origin } })
  })

  test("allowed preflight returns its own diagnostic identity and requested method/header contract", async () => {
    configureCorsOrigins(["http://127.0.0.1:17889"])
    const response = await Server.App().request("/attachment?filename=fixture.png", {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:17889",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:17889")
    expect(response.headers.get("access-control-allow-methods")).toBe("GET,HEAD,PUT,POST,DELETE,PATCH,QUERY")
    expect(response.headers.get("access-control-allow-headers")).toBe("content-type")
    expect(response.headers.get("x-opencorvus-request-id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    expect(response.headers.get("access-control-expose-headers")?.split(",")).toEqual(exposedHeaders)
  })

  test("real attachment storage error correlates its exposed response with its server log", async () => {
    configureCorsOrigins(["http://127.0.0.1:17889"])
    await using project = await memoryProject()
    await Log.init({ print: false, dev: true, level: "INFO" })
    const obstacle = ProjectRuntimePaths.attachmentBlobRoot(project.path)
    await fs.mkdir(path.dirname(obstacle), { recursive: true })
    await fs.writeFile(obstacle, "owned attachment storage obstruction")
    const response = await Server.App().request(
      `/attachment?filename=fixture.txt&directory=${encodeURIComponent(project.path)}`,
      {
        method: "POST",
        headers: { Origin: "http://127.0.0.1:17889", "Content-Type": "text/plain" },
        body: "correlation fixture",
      },
    )
    expect(response.status).toBe(500)
    const requestID = response.headers.get("x-opencorvus-request-id")
    expect(requestID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(response.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:17889")
    expect(response.headers.get("access-control-expose-headers")?.split(",")).toEqual(exposedHeaders)
    expect(await response.json()).toEqual({ name: "UnknownError", data: { message: publicUnknownErrorMessage() } })
    await Log.flush()
    const logs = (await fs.readFile(Log.file(), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(
      logs.find((entry) => entry.data?.requestID === requestID && entry.message === "request failed")?.data,
    ).toMatchObject({
      requestID,
      method: "POST",
      path: "/attachment",
      statusCode: 500,
    })
  })

  test("exposes the archive filename header to an allowed Overlay origin", async () => {
    const response = await Server.App().request("/global/health", {
      headers: {
        Origin: "http://tauri.localhost",
      },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get("Access-Control-Expose-Headers")?.split(",")).toEqual(exposedHeaders)
  })
})
