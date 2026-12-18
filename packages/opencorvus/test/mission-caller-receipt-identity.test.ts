import { afterEach, expect, spyOn, test } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { Config } from "@/config/config"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Identifier } from "@/id/id"
import {
  attachMissionCaller,
  ensureMissionCallerReceiptBridge,
  MissionCallerReceiptIdentityConflictError,
  MissionReceiptMetadata,
  recordMissionCallerReceipt,
} from "@/mission/caller-receipt"
import { missionCallerReceiptOccurrenceIdentity } from "@/mission/caller-receipt-identity"
import { Instance } from "@/project/instance"
import { projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import { setMissionPendingPrompt } from "@/mission/session"
import { SessionStatus } from "@/session/status"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { MessageTable, PartTable } from "@/session/session.sql"
import { Database, DatabaseUnavailableError } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function createMissionCallerFixture(experience: "work" | "chat" = "work") {
  await Config.updateProjectPatch({
    model: "test/mission-caller-receipt",
    provider: {
      test: {
        name: "Mission caller receipt contract",
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:1/v1",
        models: {
          "mission-caller-receipt": { name: "Mission caller receipt", limit: { context: 8192, output: 2048 } },
        },
      },
    },
  })
  const callerSession = await createRightSidebarConversationSession(experience)
  const callerMessageID = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id: callerMessageID,
      sessionID: callerSession.id,
      role: "user",
      author: "user",
      time: { created: Date.now() },
      agent: experience,
      model: { providerID: "test", modelID: "mission-caller-receipt" },
    },
    parts: [],
  })
  const missionSession = await Session.create({
    kind: "mission",
    title: "Compact caller receipt",
    metadata: {
      configOverlay: { model: "test/mission-caller-receipt" },
      mission: {
        id: "compact-caller-receipt",
        channelKey: "mission:compact-caller-receipt",
        cwd: Instance.directory,
        productPillar: "work",
        visibleExpertSquadIDs: ["base"],
      },
    },
  })
  await attachMissionCaller({ missionSessionID: missionSession.id, callerSession, callerMessageID })
  return { callerSession, callerMessageID, missionSession: await Session.get(missionSession.id) }
}

const completed = { type: "terminal", reason: "completed" } as const

test("a failed caller timestamp update rolls back the complete receipt and permits the same occurrence to retry", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { callerSession, callerMessageID, missionSession } = await createMissionCallerFixture()
    const occurrence = missionCallerReceiptOccurrenceIdentity(missionSession.id)
    const deliver = () => recordMissionCallerReceipt({ sessionID: missionSession.id, status: completed })
    await Database.awaitEffectIdle(10_000)
    Database.use(db => db.run(sql.raw(`CREATE TEMP TRIGGER fail_caller_touch BEFORE UPDATE OF time_updated ON session
      WHEN OLD.kind = 'assistant'
      BEGIN SELECT RAISE(ABORT, 'caller timestamp unavailable'); END`)))
    try {
      await expect(deliver()).rejects.toThrow("caller timestamp unavailable")
    } finally {
      Database.use(db => db.run(sql.raw("DROP TRIGGER fail_caller_touch")))
    }
    Database.close()
    const messages = () => Session.messages({ sessionID: callerSession.id }).then(rows => rows.map(row => row.info.id))
    expect(await messages()).toEqual([callerMessageID])
    expect((await Session.get(missionSession.id)).metadata).toEqual(missionSession.metadata)
    const receipt = await (async () => {
      using read = spyOn(MessageStore, "get").mockRejectedValueOnce(new Error("Caller transcript read interrupted"))
      return await deliver()
    })()
    expect(receipt).toMatchObject({ message_id: occurrence.messageID, part_id: occurrence.partID })
    expect(await deliver()).toEqual(receipt)
    expect(await messages()).toEqual([callerMessageID, occurrence.messageID])
  } })
})

test("persists and replays one compact Mission caller receipt with complete provenance", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const fixture = await createMissionCallerFixture()
      const occurrence = missionCallerReceiptOccurrenceIdentity(fixture.missionSession.id)
      // The caller's conversation clock can already be ahead of the wall
      // clock when many messages arrive together or the clock moves back.
      const another = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: fixture.callerSession.id,
        role: "user",
        author: "user",
        time: { created: Date.now() + 60_000 },
        agent: "work",
        model: { providerID: "test", modelID: "mission-caller-receipt" },
      })
      const deliver = () => recordMissionCallerReceipt({ sessionID: fixture.missionSession.id, status: completed })
      const [first, ...others] = await Promise.all(Array.from({ length: 4 }, deliver))
      expect(others).toEqual([first, first, first])
      expect(await deliver()).toEqual(first)
      expect(first).toMatchObject({
        message_id: occurrence.messageID,
        part_id: occurrence.partID,
        terminal_reason: "completed",
        sent_at: another.time.created + 1,
      })
      expect([occurrence.messageID, occurrence.partID].every((id) => id.length <= Identifier.MAX_LENGTH)).toBe(true)
      expect(
        await MessageStore.get({ sessionID: fixture.callerSession.id, messageID: occurrence.messageID }),
      ).toMatchObject({
        info: {
          role: "assistant",
          author: "mission",
          agent: "mission",
          parentID: fixture.callerMessageID,
          time: { created: first!.sent_at, completed: first!.sent_at },
        },
        parts: [
          {
            id: occurrence.partID,
            type: "text",
            source: "system",
            metadata: {
              source: "right-sidebar-conversation",
              mission_id: "compact-caller-receipt",
              mission_session_id: fixture.missionSession.id,
              terminal_reason: "completed",
            },
          },
        ],
      })
      expect((await Session.get(fixture.missionSession.id)).metadata).toMatchObject({
        mission: { receipt: first },
      })
      await expect(
        attachMissionCaller({
          missionSessionID: fixture.missionSession.id,
          callerSession: fixture.callerSession,
          callerMessageID: another.id,
        }),
      ).rejects.toBeInstanceOf(MissionCallerReceiptIdentityConflictError)
      expect(await deliver()).toEqual(first)
      const projected = projectPersistedSessionMessage(
        await MessageStore.get({ sessionID: fixture.callerSession.id, messageID: occurrence.messageID }),
      )
      expect(projected.info).toMatchObject({
        author: "mission",
        agentID: "mission",
        sessionAgentID: "work",
        parentID: fixture.callerMessageID,
      })
    },
  })
})

test("a replayed Chat binding preserves a pending draft and its real cancellation receipt", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { callerSession, callerMessageID, missionSession } = await createMissionCallerFixture("chat")
      const binding = { missionSessionID: missionSession.id, callerSession, callerMessageID }
      const replay = attachMissionCaller(binding)
      const pendingPrompt = { text: "Preserve this new draft" }
      await setMissionPendingPrompt({ session: missionSession, pendingPrompt })
      await replay
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: missionSession.id,
        role: "user",
        author: "user",
        agent: "mission",
        time: { created: Date.now() },
        model: { providerID: "test", modelID: "mission-caller-receipt" },
      })
      ensureMissionCallerReceiptBridge()
      const status = { type: "terminal", reason: "aborted", error: "operator stopped" } as const
      await SessionStatus.set(missionSession.id, status, { inputMessageID: input.id })
      const restored = await attachMissionCaller(binding)
      const { messageID, partID } = missionCallerReceiptOccurrenceIdentity(missionSession.id)
      expect(restored.metadata?.mission).toMatchObject({
        pendingPrompt,
        caller: { session_id: callerSession.id, message_id: callerMessageID, experience: "chat" },
        receipt: { message_id: messageID, part_id: partID, terminal_reason: "aborted" },
      })
      const persisted = await MessageStore.get({ sessionID: callerSession.id, messageID })
      expect(projectPersistedSessionMessage(persisted).info).toMatchObject({
        author: "mission",
        sessionAgentID: "chat",
        parentID: callerMessageID,
      })
      await expect(
        recordMissionCallerReceipt({ sessionID: missionSession.id, status: completed }),
      ).rejects.toBeInstanceOf(MissionCallerReceiptIdentityConflictError)
      expect(await recordMissionCallerReceipt({ sessionID: missionSession.id, status })).toEqual(
        MissionReceiptMetadata.parse(restored.metadata?.mission?.receipt),
      )
    },
  })
}, 60_000)

test("rejects a compact Part occupied after preparation at the Mission receipt transaction fence", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const fixture = await createMissionCallerFixture()
      const occurrence = missionCallerReceiptOccurrenceIdentity(fixture.missionSession.id)
      const foreignMessageID = Identifier.ascending("message")
      const delivery = recordMissionCallerReceipt({ sessionID: fixture.missionSession.id, status: completed })
      // Once the initial snapshot has been read, claim the Part before
      // asynchronous preparation can enter the receipt writer.
      await Promise.resolve()
      const now = Date.now()
      const occupant = Database.immediateTransaction((db) => {
        db.insert(MessageTable)
          .values({
            id: foreignMessageID,
            session_id: fixture.callerSession.id,
            data: { role: "user", author: "foreign" } as never,
            time_created: now,
            time_updated: now,
          })
          .run()
        return db
          .insert(PartTable)
          .values({
            id: occurrence.partID,
            message_id: foreignMessageID,
            data: { type: "text", text: "Foreign Mission receipt Part" },
            time_created: now,
            time_updated: now,
          })
          .returning()
          .get()
      })
      await expect(delivery).rejects.toBeInstanceOf(MissionCallerReceiptIdentityConflictError)
      expect(
        Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, occurrence.partID)).get()),
      ).toEqual(occupant)
    },
  })
})

for (const occupiedFamily of ["message", "part"] as const)
  test(`rejects an occupied compact Mission receipt ${occupiedFamily} before model preparation`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createMissionCallerFixture()
        const occurrence = missionCallerReceiptOccurrenceIdentity(fixture.missionSession.id)
        const foreignMessageID = occupiedFamily === "message" ? occurrence.messageID : Identifier.ascending("message")
        const foreignPartID = occupiedFamily === "part" ? occurrence.partID : Identifier.ascending("part")
        const now = Date.now()
        Database.use((db) => {
          db.insert(MessageTable)
            .values({
              id: foreignMessageID,
              session_id: fixture.callerSession.id,
              data: { role: "user", author: "foreign" } as never,
              time_created: now,
              time_updated: now,
            })
            .run()
          db.insert(PartTable)
            .values({
              id: foreignPartID,
              message_id: foreignMessageID,
              data: { type: "text", text: "Foreign Mission receipt occupant" },
              time_created: now,
              time_updated: now,
            })
            .run()
        })
        const beforeMessage = Database.use((db) =>
          db.select().from(MessageTable).where(eq(MessageTable.id, foreignMessageID)).get(),
        )
        const beforePart = Database.use((db) =>
          db.select().from(PartTable).where(eq(PartTable.id, foreignPartID)).get(),
        )
        await expect(
          recordMissionCallerReceipt({ sessionID: fixture.missionSession.id, status: completed }),
        ).rejects.toBeInstanceOf(MissionCallerReceiptIdentityConflictError)
        expect(
          Database.use((db) => db.select().from(MessageTable).where(eq(MessageTable.id, foreignMessageID)).get()),
        ).toEqual(beforeMessage)
        expect(Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, foreignPartID)).get())).toEqual(
          beforePart,
        )
      },
    })
  })

test("rejects replay when persisted Mission receipt provenance is not the strict canonical metadata", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const fixture = await createMissionCallerFixture()
      // The non-canonical receipt is written as it would already exist, not
      // produced and then rewritten. A completed assistant Part and the Mission
      // identity metadata are both immutable at the database, so tampering with
      // a recorded receipt is refused before this assertion can run — and
      // refusing it is the guard working. What remains reachable, and what this
      // test is about, is provenance persisted before the guard existed.
      const occurrence = missionCallerReceiptOccurrenceIdentity(fixture.missionSession.id)
      const sentAt = Date.now()
      Database.transaction((db) => {
        db.insert(MessageTable)
          .values({
            id: occurrence.messageID,
            session_id: fixture.callerSession.id,
            data: { role: "assistant", author: "mission", agent: "mission" } as never,
            time_created: sentAt,
            time_updated: sentAt,
          })
          .run()
        db.insert(PartTable)
          .values({
            id: occurrence.partID,
            message_id: occurrence.messageID,
            data: {
              type: "text",
              text: "Legacy Mission receipt",
              source: "system",
              metadata: { foreign: true },
            },
            time_created: sentAt,
            time_updated: sentAt,
          })
          .run()
      })
      await Session.mergeMetadata({
        sessionID: fixture.missionSession.id,
        patch: {
          // Merging replaces the whole Mission object, so it is carried over
          // rather than restated: dropping an identity field is what the
          // immutability trigger refuses, and dropping the caller would leave
          // nothing for the receipt to be recorded against.
          mission: {
            ...fixture.missionSession.metadata?.mission,
            receipt: {
              message_id: occurrence.messageID,
              part_id: occurrence.partID,
              terminal_reason: "completed",
              sent_at: sentAt,
            },
          },
        },
      })
      await expect(
        recordMissionCallerReceipt({ sessionID: fixture.missionSession.id, status: completed }),
      ).rejects.toBeInstanceOf(MissionCallerReceiptIdentityConflictError)
    },
  })
})
