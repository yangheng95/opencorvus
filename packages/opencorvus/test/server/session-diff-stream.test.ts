import { afterEach, expect, test } from "bun:test"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Instance } from "@/project/instance"
import { ensureSessionProtocolBridge } from "@/protocol/session-mirror"
import { Server } from "@/server/server"
import { SessionEventStreamTestHooks } from "@/server/routes/session"
import { SessionSummary } from "@/session/summary"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  SessionEventStreamTestHooks.afterConversationSnapshotRead = undefined
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function eventReader(response: Response) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  return {
    async next(type: string): Promise<any> {
      for (;;) {
        const boundary = buffer.indexOf("\n\n")
        if (boundary >= 0) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n")
          if (data) {
            const event = JSON.parse(data)
            if (event.type === type) return event
          }
          continue
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const item = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`Session stream inactive while reading ${type}`)), 3000)
            }),
          ])
          if (item.done) throw new Error(`Session stream ended while reading ${type}`)
          buffer += decoder.decode(item.value, { stream: true }).replace(/\r\n/g, "\n")
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
    },
    close: () => reader.cancel(),
  }
}

for (const phase of ["saved", "buffered"] as const) {
  test(`Session stream connects ${phase} root comparisons and delivers the next live value`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const root = await createRightSidebarConversationSession("work")
        const sibling = await createRightSidebarConversationSession("chat")
        const comparison = (after: string) => [{
          file: "交付 核对/余额.csv", before: "opening\n", after,
          additions: 1, deletions: 1, status: "modified" as const, comparisonKind: "text" as const,
        }]
        const initial = comparison("11,16,-4\n")
        const current = comparison("total,23\n")
        expect(await SessionSummary.publishDiff({ sessionID: root.id, diff: initial })).toEqual({ stored: true })
        expect(await SessionSummary.publishDiff({ sessionID: sibling.id, diff: comparison("sibling,7\n") })).toEqual({ stored: true })
        if (phase === "buffered") {
          SessionEventStreamTestHooks.afterConversationSnapshotRead = async ({ sessionID }) => {
            if (sessionID === root.id) {
              await Instance.provideProjectIdentity({
                directory: project.path,
                fn: async () => {
                  expect(await SessionSummary.publishDiff({ sessionID: root.id, diff: current })).toEqual({ stored: true })
                },
              })
            }
          }
        }
        const abort = new AbortController()
        let events: ReturnType<typeof eventReader> | undefined
        try {
          const response = await Server.App().request(`/session/${root.id}/events`, {
            headers: { "x-opencorvus-directory": project.path }, signal: abort.signal,
          })
          expect(response.status).toBe(200)
          events = eventReader(response)
          const connected = await events.next("session.connected")
          expect(connected.payload.sessionID).toBe(root.id)
          expect(connected.payload.conversationSnapshot.changes).toEqual(initial)
          if (phase === "buffered") {
            const replay = await events.next("session.diff")
            expect(replay).toMatchObject({
              session_id: root.id, type: "session.diff", payload: { sessionID: root.id, diff: current },
            })
          }
          const next = comparison("checked,total,23\n")
          expect(await SessionSummary.publishDiff({ sessionID: root.id, diff: next })).toEqual({ stored: true })
          expect((await events.next("session.diff")).payload).toMatchObject({ sessionID: root.id, diff: next })
        } finally {
          abort.abort()
          await events?.close()
        }
      },
    })
  })
}
