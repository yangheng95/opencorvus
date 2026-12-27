import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { MatrixAdapter } from "../src/adapters/matrix"
import type { IncomingMessage } from "../src/adapter"

describe("Slices U-V channel adapter identity contracts (U-01 + Slack horizontal)", () => {
  test("U-01: MatrixAdapter rejects 200 whoami responses without a non-empty string user_id before syncing", async () => {
    for (const payload of [{}, { user_id: "" }, { user_id: "   " }, { user_id: 42 }, null]) {
      let syncRequests = 0
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url)
          if (url.pathname === "/_matrix/client/v3/account/whoami") {
            return Response.json(payload)
          }
          if (url.pathname === "/_matrix/client/v3/sync") {
            syncRequests += 1
            return Response.json({ next_batch: "b1", rooms: { join: {} } })
          }
          return new Response("Not Found", { status: 404 })
        },
      })

      const tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-matrix-u01-bad-"))
      try {
        const adapter = new MatrixAdapter({
          homeserver: server.url.origin,
          token: "test-token",
          stateFile: path.join(tempDir, "cursor.json"),
        })
        await expect(adapter.start()).rejects.toThrow("Matrix whoami failed: missing user_id")
        expect(syncRequests).toBe(0)
        await adapter.stop()
      } finally {
        server.stop(true)
        await rm(tempDir, { recursive: true, force: true })
      }
    }
  })

  test("U-01: MatrixAdapter filters self messages, persists cursor, and resumes with since on restart", async () => {
    const seenSince: Array<string | null> = []
    let syncCall = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/_matrix/client/v3/account/whoami") {
          return Response.json({ user_id: "  @bot:example.org  " })
        }
        if (url.pathname === "/_matrix/client/v3/sync") {
          syncCall += 1
          const since = url.searchParams.get("since")
          seenSince.push(since)
          if (!since) {
            return Response.json({
              next_batch: "batch_u01_1",
              rooms: {
                join: {
                  "!room:example.org": {
                    timeline: {
                      events: [
                        {
                          event_id: "$self1",
                          type: "m.room.message",
                          sender: "@bot:example.org",
                          content: { msgtype: "m.text", body: "self echo" },
                        },
                        {
                          event_id: "$peer1",
                          type: "m.room.message",
                          sender: "@alice:example.org",
                          content: { msgtype: "m.text", body: "hello from alice" },
                        },
                      ],
                    },
                  },
                },
              },
            })
          }
          if (syncCall === 2) {
            return Response.json({ next_batch: "batch_u01_1", rooms: { join: {} } })
          }
          return new Promise<Response>((resolve) => {
            const timer = setTimeout(() => resolve(Response.json({ next_batch: "batch_u01_1", rooms: { join: {} } })), 500)
            req.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer)
                resolve(new Response(null, { status: 499 }))
              },
              { once: true },
            )
          })
        }
        return new Response("Not Found", { status: 404 })
      },
    })

    const tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-matrix-u01-ok-"))
    const stateFile = path.join(tempDir, "cursor.json")
    try {
      const admittedFirst: IncomingMessage[] = []
      const first = new MatrixAdapter({
        homeserver: server.url.origin,
        token: "test-token",
        stateFile,
      })
      const gotFirstPeer = new Promise<void>((resolve) => {
        first.onMessage(async (msg) => {
          admittedFirst.push(msg)
          resolve()
        })
      })
      await first.start()
      await gotFirstPeer
      // Wait for cursor persistence after first sync batch completes
      let persisted: { homeserver: string; userId: string; next_batch: string } | undefined
      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        try {
          persisted = JSON.parse(await readFile(stateFile, "utf8"))
          break
        } catch {
          await Bun.sleep(20)
        }
      }
      await first.stop()

      expect(admittedFirst.map((m) => ({ id: m.id, user: m.user, text: m.text }))).toEqual([
        { id: "$peer1", user: "@alice:example.org", text: "hello from alice" },
      ])
      expect(persisted).toEqual({
        homeserver: server.url.origin,
        userId: "@bot:example.org",
        next_batch: "batch_u01_1",
      })

      // Restart with same stateFile: must send since=batch_u01_1 and admit zero replayed peer messages
      const admittedSecond: IncomingMessage[] = []
      const second = new MatrixAdapter({
        homeserver: server.url.origin,
        token: "test-token",
        stateFile,
      })
      second.onMessage(async (msg) => {
        admittedSecond.push(msg)
      })
      await second.start()
      const waitSinceDeadline = Date.now() + 2000
      while (Date.now() < waitSinceDeadline && !seenSince.includes("batch_u01_1")) {
        await Bun.sleep(20)
      }
      await second.stop()

      expect(seenSince[0]).toBeNull()
      expect(seenSince).toContain("batch_u01_1")
      expect(admittedSecond).toEqual([])
    } finally {
      server.stop(true)
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  test("U-01 horizontal: SlackAdapter rejects startup when auth.test omits user_id", async () => {
    const { SlackAdapter } = await import("../src/adapters/slack")
    const adapter = new SlackAdapter({ token: "xoxb-test", appToken: "xapp-test" })
    const internal = adapter as unknown as {
      app: {
        client: { auth: { test: () => Promise<Record<string, unknown>> } }
        message: (fn: unknown) => void
        start: () => Promise<void>
        stop: () => Promise<void>
      }
    }
    let started = false
    internal.app = {
      client: { auth: { test: async () => ({ ok: true, user_id: "   " }) } },
      message: () => {},
      start: async () => {
        started = true
      },
      stop: async () => {},
    }

    await expect(adapter.start()).rejects.toThrow("Slack auth.test failed: missing user_id")
    expect(started).toBe(false)
  })
})
