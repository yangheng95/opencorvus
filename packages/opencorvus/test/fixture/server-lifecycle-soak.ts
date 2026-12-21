import { expect } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { EventService } from "@/scheduler/event-service"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionWake } from "@/session/wake"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { copyFixtureGit } from "./fixture"
import { memoryDirectory, resetMemoryDatabase } from "./memory"

export function peakResidentGrowth(levels: readonly number[]) {
  let low = Infinity
  let growth = 0
  for (const level of levels) {
    low = Math.min(low, level)
    growth = Math.max(growth, level - low)
  }
  return growth
}

function sample(turn: number) {
  const { rss, heapTotal, heapUsed, external, arrayBuffers } = process.memoryUsage()
  const storage = Database.allFinalized<{ bytes: number; publications: number }>(
    "SELECT page_count * page_size bytes, (SELECT count(*) FROM bus_publication_outbox) publications FROM pragma_page_count, pragma_page_size",
  )[0]!
  const result = { turn, rss, heapTotal, heapUsed, external, arrayBuffers, ...storage }
  console.log("server soak", JSON.stringify(result))
  return result
}

async function drain() {
  const deadline = Date.now() + 60_000
  await Database.awaitEffectIdle(60_000)
  while (Bus.TestHooks.ownedPublications().length || Bus.publicationActivitySnapshot().length) {
    if (Date.now() > deadline) throw new Error("Soak publication drain timed out")
    await Bun.sleep(2)
  }
}

export async function verifyServerTranscript({ turns, calls, payloadBytes }: {
  turns: number
  calls: number
  payloadBytes: number
}) {
  await Log.init({ print: false, dev: true, level: "INFO" })
  await using project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
  try {
    await resetMemoryDatabase()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Server resource soak" })
      const sessionID = session.id
      EventService.init({ sessionWake: SessionWake })
      let observed = 0
      const stop = Bus.subscribe(Message.Event.PartUpdated, event => {
        const part = event.properties.part
        if (part.type === "tool" && part.state.status === "completed") observed += part.state.output.length
      })
      const health = async () => {
        const response = await fetch(new URL("/global/health", server.url))
        await response.arrayBuffer()
        expect(response.status).toBe(200)
      }
      try {
        await health()
        await drain()
        const samples = [sample(0)]
        let lastID = ""
        for (let index = 1; index <= turns; index++) {
          const now = Date.now()
          const parentID = Identifier.ascending("message")
          const messageID = Identifier.ascending("message")
          lastID = messageID
          await Session.persistMessage({
            info: { id: parentID, sessionID, role: "user", author: "user", agent: "chat", time: { created: now },
              model: { providerID: "test", modelID: "test" } },
            parts: [{ id: Identifier.ascending("part"), sessionID, messageID: parentID, type: "text", text: "Measure turn " + index }],
          })
          await Session.persistMessage({
            info: { id: messageID, sessionID, parentID, role: "assistant", author: "chat", agent: "chat",
              time: { created: now + 1, completed: now + 3 }, finish: "tool-calls",
              modelID: "test", providerID: "test", path: { cwd: project.path, root: project.path },
              cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
            parts: Array.from({ length: calls }, (): Message.ToolPart => ({ type: "tool", sessionID, messageID, id: Identifier.ascending("part"),
              callID: Identifier.ascending("call"), tool: "measure", state: {
                status: "completed", title: "Measure", input: { index }, metadata: {},
                time: { start: now + 1, end: now + 2 }, output: String(index).padEnd(payloadBytes, "x"),
              } })),
          })
          if (index % 16 === 0) {
            await drain()
            await health()
          }
          if (index % 256 === 0) samples.push(sample(index))
        }
        Database.checkpointTruncate()
        expect(observed).toBe(turns * calls * payloadBytes)
        expect(Database.allFinalized("SELECT (SELECT count(*) FROM message) messages, (SELECT count(*) FROM tool_part_outcome) outcomes"))
          .toEqual([{ messages: turns * 2, outcomes: turns * calls }])
        const last = await MessageStore.get({ sessionID, messageID: lastID })
        expect(last.parts[0]).toMatchObject({ type: "tool", state: { status: "completed", input: { index: turns } } })
        const peak = Math.max(...samples.map(s => s.rss))
        expect(samples.map(s => s.turn)).toEqual(Array.from({ length: turns / 256 + 1 }, (_, i) => i * 256))
        const steady = samples.slice(3).map(s => s.rss)
        const range = Math.max(...steady) - Math.min(...steady)
        const growth = peakResidentGrowth(steady)
        console.log("soak summary", JSON.stringify({ observed, peak, range, growth, final: sample(turns) }))
        expect(peak).toBeLessThan(800 * 1024 * 1024)
        expect(growth).toBeLessThan(96 * 1024 * 1024)
      } finally { stop() }
    } })
  } finally { await server.stop(true) }
}
