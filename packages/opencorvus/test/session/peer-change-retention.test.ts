import { expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { EventService } from "@/scheduler/event-service"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionWake } from "@/session/wake"
import { SessionWakeHub } from "@/session/wake-hub"
import { Database, sql } from "@/storage/db"
import { recordPeerChange } from "@/bus/peer-change"
import { memoryDirectory } from "../fixture/memory"
import { copyFixtureGit } from "../fixture/fixture"

test("independent peer cursors preserve a delayed assistant and invalidate a missed message through coalescing", async () => {
  await using directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  await Instance.provide({ directory: directory.path, fn: async () => {
    const projectID = Instance.project.id
    const projectGeneration = Instance.projectGeneration
    const session = await Session.create({ kind: "assistant", title: "Peer cursor" })
    const sessionID = session.id
    const transcript = SessionWakeHub.createPeerMessageReader({ projectID, projectGeneration })
    const activity = SessionWakeHub.createPeerMessageReader("assistant")
    const peer = (id: string, generation = projectGeneration) => Database.immediateTransaction(db => {
      recordPeerChange(db, { projectID, projectGeneration: generation }, { sessionID, lane: "assistant", messageID: id }, "peer")
    })
    peer("first")
    peer("first")
    peer("retired", "earlier-generation")
    expect(transcript()).toEqual([{ sessionID, messageID: "first" }])
    peer("second")
    peer("third")
    peer("third")
    await Session.updateMessage({ id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
      agent: "chat", time: { created: Date.now() }, model: { providerID: "test", modelID: "test" } })
    expect(transcript()).toEqual([{ sessionID, messageID: null }])
    expect(activity()).toEqual([{ sessionID }])
    peer("fourth")
    expect(transcript()).toEqual([{ sessionID, messageID: "fourth" }])
    expect(Database.use(db => db.all(sql`
      SELECT lane, count(*) AS n FROM session_peer_change WHERE session_id=${sessionID} GROUP BY lane ORDER BY lane
    `)))
      .toEqual([{ lane: "assistant", n: 2 }, { lane: "refresh", n: 1 }])
  } })
}, 60_000)

test("a cold project retains a matching source until its scheduler attaches", async () => {
  await using directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  await Instance.provide({ directory: directory.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Before registration" })
    await EventService.create({ name: "Stored subscription", projectId: Instance.project.id,
      eventType: "session.updated", prompt: "Observe the session" })
    using held = Bus.TestHooks.suppressAutomaticDurableDrain()
    let id!: string
    Database.immediateTransaction(() => {
      id = Bus.publishOwnedInTransaction(Session.Event.Updated, { info: session }).occurrenceID
    })
    expect(Bus.TestHooks.outbox().find(row => row.occurrence_id === id))
      .toMatchObject({ event_type: "session.updated", properties: { info: { id: session.id } } })
  } })
}, 120_000)

test("a matching scheduler definition and an explicit durable subscriber each retain the real projection input", async () => {
  await using directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  await Instance.provide({ directory: directory.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Durable consumers" })
    const sessionID = session.id
    EventService.init({ sessionWake: SessionWake })
    const info = { id: Identifier.ascending("message"), sessionID, role: "user" as const, author: "user",
      agent: "chat", time: { created: Date.now() }, model: { providerID: "test", modelID: "test" } }
    function publish() {
      let source!: Bus.Publication
      Database.immediateTransaction(() => {
        source = Bus.publishOwnedInTransaction(Message.Event.Updated, { info: { ...info, orderKey: "accepted" } })
      })
      return source
    }
    const observed: string[] = []
    const stop = Bus.subscribe(Message.Event.Updated, event => { observed.push(event.properties.info.id) },
      { durableID: "test.projection-consumer", effect: "idempotent_by_occurrence" })
    try {
      const publication = publish()
      await Bus.deliverIfActive(publication)
      expect(observed).toEqual([info.id])
    } finally { stop() }
    await EventService.create({ name: "Persisted subscription", projectId: Instance.project.id,
      eventType: "message.*", prompt: "Read the matching change", match: { "properties.info.id": info.id } })
    using held = Bus.TestHooks.suppressAutomaticDurableDrain()
    const admitted = publish()
    expect(Bus.TestHooks.outbox().find(row => row.occurrence_id === admitted.occurrenceID))
      .toMatchObject({ project_id: Instance.project.id, event_type: "message.updated", properties: { info: { id: info.id } } })
  } })
}, 60_000)
