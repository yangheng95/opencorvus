import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import z from "zod"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { Instance } from "@/project/instance"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Database, eq } from "@/storage/db"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const Source = BusEvent.define("test.memory-fixture.publication", z.object({ value: z.string() }))

afterEach(resetMemoryDatabase)

test("a failed retirement reopens admission and delivers its captured publication before retry", async () => {
  await using project = await memoryDirectory()
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    let ready = false
    const delivered: string[] = []
    Bus.subscribe(Source, ({ properties }) => {
      if (!ready) throw new Error("Subscriber still starting")
      delivered.push(properties.value)
    }, { durableID: "test.memory-fixture.rollback", effect: "idempotent_by_occurrence" })
    const pending = Bus.publishOwned(Source, { value: "captured" })
    await expect(pending.retry()).rejects.toThrow(`Durable Bus publication failed for ${Source.type}`)
    const row = Database.use((db) => db.select().from(BusPublicationOutboxTable)
      .where(eq(BusPublicationOutboxTable.occurrence_id, pending.occurrenceID)).get())
    expect(row).toMatchObject({ project_id: Instance.project.id, properties: { value: "captured" } })

    ready = true
    await expect(resetMemoryDatabase()).rejects.toThrow("Cannot dispose all instances from within an active instance callback")
    expect(delivered).toEqual(["captured"])
    await Bus.publishOwned(Source, { value: "next" }).retry()
    expect(delivered).toEqual(["captured", "next"])
  } })
}, 60_000)

test("simultaneous project retirements and database reset release both directories and admit new publications", async () => {
  {
    using owner = RuntimeExecutionSettlement.acquireSettlementGate()
    await expect(resetMemoryDatabase()).rejects.toThrow("Runtime execution settlement is already in progress")
  }
  const projects = await Promise.all([memoryDirectory(), memoryDirectory()])
  const outcomes = await Promise.allSettled([
    ...projects.map((project) => project[Symbol.asyncDispose]()),
    resetMemoryDatabase(),
  ])
  for (const result of outcomes) {
    if (result.status === "rejected") throw result.reason
  }
  for (const project of projects) {
    await expect(fs.stat(project.path)).rejects.toMatchObject({ code: "ENOENT", path: project.path })
  }

  await using next = await memoryDirectory()
  await Instance.provideProjectIdentity({ directory: next.path, fn: async () => {
    const observed: string[] = []
    Bus.subscribe(Source, ({ properties }) => {
      observed.push(properties.value)
    }, { durableID: "test.memory-fixture.after-reset", effect: "idempotent_by_occurrence" })
    await Bus.publishOwned(Source, { value: "after reset" }).retry()
    expect(observed).toEqual(["after reset"])
  } })
}, 60_000)

test("fixture retirement retains original durable input and admits the next Project's exact publication", async () => {
  let original!: { occurrenceID: string; projectID: string; directory: string }
  const attempted: string[] = []
  {
    await using first = await memoryProject("publication-retirement-first")
    await Instance.provideProjectIdentity({
      directory: first.path,
      fn: async () => {
        Bus.subscribe(
          Source,
          ({ properties }) => {
            attempted.push(properties.value)
            throw new Error("Original subscriber unavailable")
          },
          {
            durableID: "test.memory-fixture.original",
            effect: "idempotent_by_occurrence",
          },
        )
        const publication = Bus.publishOwned(Source, { value: "original durable input" })
        original = { occurrenceID: publication.occurrenceID, projectID: Instance.project.id, directory: first.path }
        await expect(publication.retry()).rejects.toThrow(`Durable Bus publication failed for ${Source.type}`)
        expect(attempted[0]).toBe("original durable input")
      },
    })
  }
  expect(
    Database.use((db) =>
      db
        .select()
        .from(BusPublicationOutboxTable)
        .where(eq(BusPublicationOutboxTable.occurrence_id, original.occurrenceID))
        .get(),
    ),
  ).toMatchObject({
    occurrence_id: original.occurrenceID,
    project_id: original.projectID,
    directory: original.directory,
    event_type: Source.type,
    properties: { value: "original durable input" },
  })
  await using second = await memoryProject("publication-retirement-second")
  const received: string[] = []
  await Instance.provideProjectIdentity({
    directory: second.path,
    fn: async () => {
      Bus.subscribe(
        Source,
        ({ properties }) => {
          received.push(properties.value)
        },
        {
          durableID: "test.memory-fixture.next",
          effect: "idempotent_by_occurrence",
        },
      )
      const publication = Bus.publishOwned(Source, { value: "next Project input" })
      await publication.retry()
    },
  })
  expect(received).toEqual(["next Project input"])
}, 60_000)
