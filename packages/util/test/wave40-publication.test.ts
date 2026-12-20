import { expect, test } from "bun:test"
import { mkdtemp, rename, rm } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { DurablePublicationStore } from "../src/durable-publication"

test("publication reads and advances numeric sequences and checks their filenames", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "wave40-publication-"))
  try {
    const store = new DurablePublicationStore(root)
    const facts = { occurrenceID: "one", timeCreated: Date.now(), payload: {} }
    const { directory } = await store.create({ ...facts, kind: "generation", subject: "test" })
    for (const sequence of [999999, 1000000, 1000001])
      await store.appendPhase("generation", { ...facts, name: "step", sequence })
    expect((await store.read("generation", "one")).phases.map((p) => p.sequence)).toEqual([999999, 1000000, 1000001])
    await rename(
      path.join(directory, "phases", "1000001-step.json"),
      path.join(directory, "phases", "1000002-step.json"),
    )
    await expect(store.read("generation", "one")).rejects.toThrow("phase identity mismatch")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
