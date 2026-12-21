import { Bus } from "../../src/bus"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { stat } from "node:fs/promises"
import { Project } from "../../src/project/project"
import { fn } from "@opencorvus-ai/util/fn"
import { Worktree } from "../../src/worktree"
import { WorktreeOwnershipCriticalSection } from "../../src/worktree/ownership-critical-section"
import { sql } from "drizzle-orm"
import { BusPublicationOutboxTable } from "../../src/bus/bus.sql"
import { CapabilityRules } from "../../src/capability/rules"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import * as ForkLineage from "../../src/session/fork-lineage"
import type { Message } from "../../src/session/message"
import { MessageTable, PartTable, SessionTable } from "../../src/session/session.sql"
import { Database, eq } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function userMessage(sessionID: string, text: string): { info: Message.Info; parts: Message.Part[] } {
  const id = Identifier.ascending("message")
  return {
    info: {
      id,
      sessionID,
      role: "user",
      author: "user",
      agent: "chat",
      model: { providerID: "test", modelID: "fork-test" },
      time: { created: Date.now() },
    } as Message.Info,
    parts: [
      {
        type: "text",
        id: Identifier.ascending("part"),
        messageID: id,
        sessionID,
        text,
      } as Message.Part,
    ],
  }
}

function assistantReply(
  sessionID: string,
  parentID: string,
  text: string,
): { info: Message.Info; parts: Message.Part[] } {
  const id = Identifier.ascending("message")
  return {
    info: {
      id,
      sessionID,
      role: "assistant",
      author: "chat",
      agent: "chat",
      parentID,
      cost: 0,
      path: { cwd: ".", root: "." },
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: "fork-test",
      providerID: "test",
      finish: "stop",
      time: { created: Date.now(), completed: Date.now() },
    } as Message.Info,
    parts: [
      {
        type: "text",
        id: Identifier.ascending("part"),
        messageID: id,
        sessionID,
        text,
      } as Message.Part,
    ],
  }
}

describe("Session fork commits the target and its transcript in one transaction", () => {
  test.each([
    ["7", "8", "9", "10"],
    ["9007199254740992", "9007199254740993", "9007199254740994", "9007199254740995"],
  ])("a fork after number %s allocates once per committed default title", async (current, first, second, third) => {
    await using project = await memoryProject("numbering")
    await using other = await memoryProject("numbering-other")
    const title = (n: string) => "Budget %_\\Q (fork #" + n + ")"
    await Instance.provide({
      directory: other.path,
      fn: () => Session.create({ kind: "assistant", title: title("9007199254740999") }),
    })
    using allocation = spyOn(ForkLineage, "nextForkedTitleInProject")
    const copies = await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant", title: title(current) })
      const branches = await Promise.all([
        Session.fork({ sessionID: source.id }),
        Session.fork({ sessionID: source.id, purpose: "subagent" }),
      ])
      const custom = await Session.fork({ sessionID: source.id, title: "Pinned" })
      expect(custom.title).toBe("Pinned")
      return branches
    } })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(10_000)
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      const persisted = await Promise.all(copies.map(copy => Session.get(copy.id)))
      const nested = await Session.fork({ sessionID: copies[0]!.id })
      expect({
        titles: persisted.map(copy => copy.title).sort(),
        nested: nested.title,
        allocations: allocation.mock.calls.length,
      }).toEqual({ titles: [title(first), title(second)], nested: title(third), allocations: 3 })
    } })
  }, 60_000)

  test.each(["held", "available"])("a withdrawn fork reports the outcome of cleanup when the worktree is %s", async state => {
    await using project = await memoryProject("fork-rollback-" + state)
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Source" })
      const reason = new Error("Withdraw during worktree preparation")
      const caller = new AbortController()
      const create = Worktree.create
      let created!: Awaited<ReturnType<typeof create>>
      let holder: Disposable | undefined
      const creation = spyOn(Worktree, "create").mockImplementation(fn(create.schema, async options => {
        created = await create.force(options)
        if (state === "held") holder = WorktreeOwnershipCriticalSection.acquire(created.directory)
        caller.abort(reason)
        return created
      }))
      try {
        const failure = await Session.fork({
          sessionID: parent.id, isolation: "worktree", signal: caller.signal,
        }).catch(error => error)
        if (state === "available") {
          expect(failure).toBe(reason)
        } else {
          expect((await stat(created.directory)).isDirectory()).toBe(true)
          expect(Project.get(parent.projectID)?.sandboxes).toContain(created.directory)
          expect(failure).toBeInstanceOf(AggregateError)
          expect(failure.cause).toBe(reason)
          expect(failure.errors).toMatchObject([reason, { name: "WorktreeRemoveFailedError" }])
          expect(failure.message).toContain(created.directory)
        }
      } finally {
        creation.mockRestore()
        holder?.[Symbol.dispose]()
        if (created && Project.get(parent.projectID)?.sandboxes.includes(created.directory)) {
          expect(await Worktree.remove({ directory: created.directory, occurrenceID: created.occurrenceID })).toBe(true)
        }
      }
      const retry = await Session.fork({ sessionID: parent.id })
      expect(retry).toMatchObject({ title: "Source (fork #1)", directory: parent.directory })
    } })
  }, 60_000)

  test("fork and side chat publish the permissions in effect when the copy commits", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const original = CapabilityRules.fromConfig({ edit: "allow" })
      const review = CapabilityRules.fromConfig({ read: "allow", edit: "deny" })
      const delegated = CapabilityRules.fromConfig({ read: "allow", glob: "allow", edit: "deny" })
      const { id: sessionID } = await Session.create({ kind: "assistant", permission: original })
      const copies = Promise.all([
        Session.fork({ sessionID }),
        Session.fork({ sessionID, purpose: "side-chat" }),
        Session.fork({ sessionID, permission: delegated }),
        Session.fork({ sessionID, purpose: "subagent", permission: delegated }),
      ])
      const changed = await Session.setPermission({ sessionID, permission: review })
      expect(changed.permission).toEqual(review)
      const created = await copies
      expect(created.map(copy => copy.permission)).toEqual([review, review, delegated, delegated])
      await Session.setPermission({ sessionID, permission: original })
      for (const copy of created) {
        const stored = await Session.get(copy.id)
        const publication = Database.use(db => db.select({ properties: BusPublicationOutboxTable.properties })
          .from(BusPublicationOutboxTable)
          .where(sql`${BusPublicationOutboxTable.event_type} = ${Session.Event.Created.type}
            AND json_extract(${BusPublicationOutboxTable.properties}, '$.info.id') = ${copy.id}`).get())
        expect(publication?.properties).toMatchObject({ info: { id: copy.id, permission: copy.permission } })
        expect(stored.permission).toEqual(copy.permission)
        expect(CapabilityRules.evaluate("write", "report.md", stored.permission))
          .toEqual({ permission: "edit", pattern: "*", action: "deny" })
      }
    } })
  }, 120_000)

  test("a fork's first observable state is the complete bounded transcript with remapped identities", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Fork source" })
        const user1 = userMessage(source.id, "first input")
        await Session.persistMessage(user1)
        const reply1 = assistantReply(source.id, user1.info.id, "first reply")
        await Session.persistMessage(reply1)
        const user2 = userMessage(source.id, "second input")
        await Session.persistMessage(user2)

        const fork = await Session.fork({ sessionID: source.id })

        const forked = await Session.messages({ sessionID: fork.id })
        const sourceAfter = await Session.messages({ sessionID: source.id })
        const forkedUser1 = forked[0]!
        const forkedReply = forked[1]!
        expect({
          parentEdge: fork.parentID,
          forkSourceSessionID: Session.forkLineage(fork.metadata)?.sourceSessionID,
          kind: fork.kind,
          forkedRoles: forked.map((m) => m.info.role),
          forkedSessionIDs: [...new Set(forked.map((m) => m.info.sessionID))],
          distinctMessageIdentities: new Set([...sourceAfter, ...forked].map(message => message.info.id)).size,
          replyParentRemappedToForkedUser:
            forkedReply.info.role === "assistant" && forkedReply.info.parentID === forkedUser1.info.id,
          forkedTexts: forked.map((m) => (m.parts[0] as { text?: string })?.text),
          sourceUntouched: sourceAfter.map((m) => m.info.id),
        }).toEqual({
          parentEdge: undefined,
          forkSourceSessionID: source.id,
          kind: "assistant",
          forkedRoles: ["user", "assistant", "user"],
          forkedSessionIDs: [fork.id],
          distinctMessageIdentities: 6,
          replyParentRemappedToForkedUser: true,
          forkedTexts: ["first input", "first reply", "second input"],
          sourceUntouched: [user1.info.id, reply1.info.id, user2.info.id],
        })
      },
    })
  }, 60_000)

  test("a bounded fork stops before the cut message", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Bounded fork source" })
        const user1 = userMessage(source.id, "kept input")
        await Session.persistMessage(user1)
        const reply1 = assistantReply(source.id, user1.info.id, "kept reply")
        await Session.persistMessage(reply1)
        const user2 = userMessage(source.id, "cut input")
        await Session.persistMessage(user2)

        const fork = await Session.fork({ sessionID: source.id, messageID: user2.info.id })
        const forked = await Session.messages({ sessionID: fork.id })
        expect(forked.map((m) => (m.parts[0] as { text?: string })?.text)).toEqual(["kept input", "kept reply"])
      },
    })
  }, 60_000)

  test("a mid-clone storage failure restores the source-only state, and retry publishes one complete fork", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Atomic fork failure source" })
        const user = userMessage(source.id, "source input")
        await Session.persistMessage(user)
        const reply = assistantReply(source.id, user.info.id, "source reply")
        await Session.persistMessage(reply)
        await Database.awaitEffectIdle(5_000)

        const footprint = () => ({
          sessions: Database.use((db) => db.select().from(SessionTable).all()),
          messages: Database.use((db) => db.select().from(MessageTable).all()),
          parts: Database.use((db) => db.select().from(PartTable).all()),
          outbox: Database.use((db) => db.select().from(BusPublicationOutboxTable).all()),
        })
        const before = footprint()

        // The first cloned Part is deliberately accepted by SQLite and then
        // aborted. This puts the child Session, its publication rows, the
        // first cloned Message and its first Part inside the failing savepoint.
        Database.use((db) =>
          db.run(
            sql.raw(`
            CREATE TEMP TRIGGER arc012_fail_after_first_cloned_part
            AFTER INSERT ON part
            WHEN EXISTS (
              SELECT 1 FROM message
              WHERE message.id = NEW.message_id
                AND message.session_id <> '${source.id}'
            )
            BEGIN
              SELECT RAISE(ABORT, 'injected fork clone failure');
            END
          `),
          ),
        )
        try {
          await expect(Session.fork({ sessionID: source.id })).rejects.toThrow("injected fork clone failure")
        } finally {
          Database.use((db) => db.run(sql.raw("DROP TRIGGER arc012_fail_after_first_cloned_part")))
        }
        await Database.awaitEffectIdle(5_000)

        expect(footprint()).toEqual(before)

        // Creation is durable. Updated is a rebuildable live projection, so
        // observe it on the owning project instead of slicing the outbox.
        const updated = Promise.withResolvers<string>()
        const unsubscribe = Bus.subscribe(Session.Event.Updated, ({ properties }) => {
          if (Session.forkLineage(properties.info.metadata)?.sourceSessionID === source.id) {
            updated.resolve(properties.info.id)
          }
        })
        let fork: Session.Info
        try {
          fork = await Session.fork({ sessionID: source.id })
          expect(await updated.promise).toBe(fork.id)
        } finally {
          unsubscribe()
        }
        await Database.awaitEffectIdle(5_000)
        const forked = await Session.messages({ sessionID: fork.id })
        const childForks = await Session.forks(source.id)
        const created = Database.use(db => db.select({ properties: BusPublicationOutboxTable.properties })
          .from(BusPublicationOutboxTable)
          .where(sql`${BusPublicationOutboxTable.event_type} = ${Session.Event.Created.type}
            AND json_extract(${BusPublicationOutboxTable.properties}, '$.info.id') = ${fork.id}`).all())
        expect(created).toMatchObject([{ properties: { info: { id: fork.id } } }])
        expect({
          forkParentID: fork.parentID,
          childIDs: childForks.map((row) => row.id),
          forkedRoles: forked.map((message) => message.info.role),
          forkedTexts: forked.map((message) => (message.parts[0] as { text?: string })?.text),
        }).toEqual({
          forkParentID: undefined,
          childIDs: [fork.id],
          forkedRoles: ["user", "assistant"],
          forkedTexts: ["source input", "source reply"],
        })
      },
    })
  }, 60_000)
})
