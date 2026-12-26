import { expect, test } from "bun:test"
import z from "zod"
import { Bus } from "../src/bus"
import { BusEvent } from "../src/bus/bus-event"
import { GlobalBus } from "../src/bus/global"
import { Database } from "../src/storage/db"
import { Instance } from "../src/project/instance"
import { ensureSessionProtocolBridge } from "../src/protocol/session-mirror"
import { ProtocolStore } from "../src/protocol/store"
import { Session } from "../src/session"
import { memoryDirectory } from "./fixture/memory"
import { copyFixtureGit } from "./fixture/fixture"

const event = BusEvent.define("test.resource.publication", z.object({ index: z.number() }))

function counts() {
  return Database.allFinalized<Record<string, number>>(`SELECT
    (SELECT count(*) FROM bus_publication_outbox) sources,
    (SELECT count(*) FROM bus_publication_phase_receipt) phases,
    (SELECT count(*) FROM bus_publication_delivery) requests,
    (SELECT count(*) FROM bus_publication_delivery_receipt WHERE outcome='succeeded') successes,
    (SELECT count(*) FROM engine_control_activation_lease WHERE target='bus_delivery') leases,
    (SELECT count(*) FROM engine_control_activation_lease_grant g JOIN engine_control_activation_lease l ON l.id=g.lease_id WHERE l.target='bus_delivery') grants,
    (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) bytes`)[0]!
}

test("global subscriptions persist the accepted targets and preserve replay ownership", async () => {
  await using directory = await memoryDirectory()
  await copyFixtureGit(directory.path, "unborn")
  await Instance.provide({ directory: directory.path, fn: async () => {
    ensureSessionProtocolBridge()
    const seen: number[] = []
    const listeners = Array.from({ length: 8 }, (_, i) => {
      const owner = i === 0 ? Instance.directory : `other-${i}`
      const listener = (value: { directory?: string; payload: { type: string; properties?: unknown } }) => {
        seen.push(event.properties.parse(value.payload.properties).index)
      }
      GlobalBus.on("event", listener, { matches: (value) => value.directory === owner && value.payload.type === event.type })
      return listener
    })
    try {
      const before = counts()
      const started = performance.now()
      const publications = Array.from({ length: 64 }, (_, index) =>
        Bus.publishOwnedExact(event, { index }, `resource-publication-${index}`))
      for (let i = 0; i < publications.length; i += 8) {
        await Promise.all(publications.slice(i, i + 8).map(p => Bus.deliverIfActive(p)))
      }
      await Bus.deliverIfActive(publications[0]!)
      const delta = Object.fromEntries(Object.entries(counts()).map(([k, n]) => [k, n - before[k]!]))
      console.log("durable delivery", JSON.stringify({ ...delta, ms: performance.now() - started }))
      expect(seen.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 64 }, (_, i) => i))
      expect(delta).toMatchObject({ sources: 64, phases: 192, requests: 64, successes: 64, leases: 64, grants: 64 })
      await Bus.publish(event, { index: 64 })
      expect(seen.at(-1)).toBe(64)
      const session = await Session.create({ kind: "assistant", title: "Session projection" })
      const updates: string[] = []
      const stop = ProtocolStore.subscribeEvents(value => { updates.push(value.type) }, { sessionID: session.id })
      try {
        const diff = Bus.publishOwnedExact(Session.Event.Diff, { sessionID: session.id, diff: [] }, "resource-diff")
        await Bus.deliverIfActive(diff)
        await stop.drain()
        expect(updates).toEqual(["session.diff"])
        expect(Database.allFinalized("SELECT phase, outcome FROM bus_publication_delivery_receipt WHERE occurrence_id='resource-diff'"))
          .toEqual([{ phase: "wildcard", outcome: "succeeded" }])
      } finally {
        stop()
      }
    } finally {
      for (const listener of listeners) GlobalBus.off("event", listener)
    }
  } })
}, 60_000)
