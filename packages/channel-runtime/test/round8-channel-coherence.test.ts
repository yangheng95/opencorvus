import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { MatrixAdapter } from "../src/adapters/matrix"
import { MattermostAdapter } from "../src/adapters/mattermost"

describe("Round 8 channel-runtime coherence (AA-02, AA-04, AA-05, AA-06)", () => {
  test("Matrix persists its committed sync cursor across cold restarts (AA-02)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "opencorvus-matrix-cursor-"))
    const stateFile = path.join(dir, "matrix-state.json")
    const seenSince: Array<string | null> = []
    let batchCount = 0
    let firstAdmitted!: () => void
    const firstDone = new Promise<void>((resolve) => {
      firstAdmitted = resolve
    })
    let secondRequested!: () => void
    const secondDone = new Promise<void>((resolve) => {
      secondRequested = resolve
    })

    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/_matrix/client/v3/account/whoami") {
          return Response.json({ user_id: "@bot:local" })
        }
        if (url.pathname === "/_matrix/client/v3/sync") {
          const since = url.searchParams.get("since")
          seenSince.push(since)
          batchCount += 1
          if (batchCount === 1) {
            return Response.json({
              next_batch: "batch_42",
              rooms: {
                join: {
                  "!room:local": {
                    timeline: {
                      events: [
                        {
                          event_id: "$evt1",
                          type: "m.room.message",
                          sender: "@alice:local",
                          content: { msgtype: "m.text", body: "hello" },
                        },
                      ],
                    },
                  },
                },
              },
            })
          }
          if (seenSince.length >= 2 && since === "batch_42") {
            secondRequested()
          }
          return new Response(new ReadableStream(), { status: 200 })
        }
        return new Response("Not Found", { status: 404 })
      },
    })

    try {
      const first = new MatrixAdapter({
        homeserver: server.url.origin,
        token: "test-token",
        stateFile,
      })
      first.onMessage(async () => {
        firstAdmitted()
      })
      await first.start()
      await firstDone
      await Bun.sleep(40)
      await first.stop()

      const second = new MatrixAdapter({
        homeserver: server.url.origin,
        token: "test-token",
        stateFile,
      })
      second.onMessage(async () => {})
      await second.start()
      await Promise.race([
        secondDone,
        Bun.sleep(3000).then(() => {
          throw new Error(`Timed out waiting for cold-boot Matrix sync with persisted cursor; seen=${JSON.stringify(seenSince)}`)
        }),
      ])
      await second.stop()

      expect(seenSince[0]).toBeNull()
      expect(seenSince).toContain("batch_42")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("Mattermost validates outbound URL, rejects non-string webhook fields with 400 JSON, and maps payload conflicts to 409 JSON (AA-04, AA-05, AA-06)", async () => {
    expect(
      () =>
        new MattermostAdapter({
          url: "http://[bad",
          token: "bot",
          webhookToken: "hook",
        }),
    ).toThrow("Mattermost url must be a valid http:// or https:// URL")

    let routeFetch!: (req: Request) => Response | Promise<Response>
    const adapter = new MattermostAdapter({
      url: "https://mattermost.example.com",
      token: "bot-token",
      webhookToken: "secret-hook",
      host: "127.0.0.1",
      port: 0,
      path: "/mm",
      serve: (opts) => {
        routeFetch = opts.fetch
        return {
          hostname: "127.0.0.1",
          port: 12345,
          stop: async () => {},
        }
      },
    })

    adapter.onMessage(async () => {
      throw Object.assign(new Error("ChannelIngressPayloadConflictError"), {
        name: "ChannelIngressPayloadConflictError",
        data: { message: "conflicting payload" },
      })
    })
    await adapter.start()

    try {
      const badType = await routeFetch(
        new Request("http://127.0.0.1:12345/mm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: "secret-hook",
            channel_id: "ch1",
            user_id: "u1",
            post_id: "p1",
            text: 7,
          }),
        }),
      )
      expect(badType.status).toBe(400)
      expect(await badType.json()).toEqual({ error: "invalid body" })

      const conflict = await routeFetch(
        new Request("http://127.0.0.1:12345/mm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: "secret-hook",
            channel_id: "ch1",
            user_id: "u1",
            post_id: "p1",
            text: "changed text",
          }),
        }),
      )
      expect(conflict.status).toBe(409)
      expect(await conflict.json()).toEqual({
        error: "Channel ingress payload conflict",
        code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT",
      })
    } finally {
      await adapter.stop()
    }
  })
})
