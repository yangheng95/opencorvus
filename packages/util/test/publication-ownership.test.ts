import { expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  DurablePublicationOwnershipLostError,
  DurablePublicationStore,
  stablePublicationValue,
} from "../src/durable-publication"

test("publication replay normalizes nested record keys and retains array order", () => {
  expect(stablePublicationValue([{ z: 2, a: [3, 1] }])).toBe('[{"a":[3,1],"z":2}]')
})

test("a lost physical lease fences the active callback and its nested writers", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "publication-owner-"))
  try {
    const store = new DurablePublicationStore(root)
    const subject = "catalog"
    const kind = "skill"
    const occurrenceID = "install"
    await store.create({ subject, kind, occurrenceID, timeCreated: 1, payload: {} })
    const lost = Promise.withResolvers<void>()
    const replaced = Promise.withResolvers<void>()
    const former = store.withSubjectLock(kind, subject, async (owner) => {
      const locks = path.join(root, ".locks")
      const directory = (await readdir(locks)).find((name) => name.endsWith(".lock"))
      if (!directory) throw new Error("Expected a held file lock")
      await rm(path.join(locks, directory), { recursive: true })
      const deadline = AbortSignal.timeout(12000)
      while (owner.isCurrent()) {
        deadline.throwIfAborted()
        await Bun.sleep(25)
      }
      await expect(
        store.settle(kind, { occurrenceID, outcome: "rolled_back", payload: {}, timeCreated: 2 }),
      ).rejects.toBeInstanceOf(DurablePublicationOwnershipLostError)
      lost.resolve()
      await replaced.promise
      owner.assertCurrent()
    })
    await Promise.race([lost.promise, former])
    const winner = await store
      .settle(kind, { occurrenceID, outcome: "committed", payload: { owner: "winner" }, timeCreated: 3 })
      .finally(replaced.resolve)
    expect(winner.terminal).toMatchObject({ occurrenceID, outcome: "committed", payload: { owner: "winner" } })
    await expect(former).rejects.toBeInstanceOf(DurablePublicationOwnershipLostError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 20000)

for (const sibling of ["append", "settle", "conflict"] as const) {
  test(`inherited owner orders a concurrent phase before sibling ${sibling}`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "publication-siblings-"))
    const store = new DurablePublicationStore(root)
    const kind = "siblings"
    const subject = "catalog"
    const facts = { occurrenceID: "install", timeCreated: 1, payload: {} }
    try {
      await store.create({ ...facts, kind, subject })
      await store.withSubjectLock(kind, subject, async () => {
        await store.withSubjectLock(kind, subject, async () => {
          const first = store.appendPhase(kind, { ...facts, name: "prepare", sequence: 1 })
          const second = sibling === "settle"
            ? store.settle(kind, { ...facts, outcome: "committed" })
            : store.appendPhase(kind, { ...facts, name: "apply", sequence: sibling === "append" ? 2 : 1 })
          const [prepared] = await Promise.all([
            first,
            sibling === "conflict" ? expect(second).rejects.toThrow("phase sequence 1 does not advance 1") : second,
            store.withSubjectLock(kind, "independent", async (owner) => owner.assertCurrent()),
          ])
          expect(prepared.phases.map((phase) => phase.name)).toEqual(["prepare"])
          const history = await store.read(kind, facts.occurrenceID)
          expect(history.phases.map((phase) => phase.name)).toEqual(
            sibling === "append" ? ["prepare", "apply"] : ["prepare"],
          )
          if (sibling === "settle") expect(history.terminal?.outcome).toBe("committed")
        })
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}
