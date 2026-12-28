import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { SubagentRuntime } from "../src/runtime/subagent-runtime"
import { Session } from "../src/session"
import { SessionHarnessDriver } from "../src/session/harness-driver"
import { createDarwinCaseProbe } from "../src/worktree/git-operations"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("F-152 Darwin volumes share confirmed case observations only within the same device", async () => {
  const observations: string[] = []
  const locate = async (directory: string) => ({ directory, dev: directory.startsWith("/Volumes/Folded/") ? 11n : 22n })
  const probe = createDarwinCaseProbe(async directory => {
    observations.push(directory)
    return directory === "/Volumes/Folded/First"
  }, locate)

  expect(await probe("/Volumes/Folded/First")).toBe(true)
  expect(await probe("/Volumes/Exact/First")).toBe(false)
  expect(await probe("/Volumes/Folded/Second")).toBe(true)
  expect(await probe("/Volumes/Exact/Second")).toBe(false)
  expect(observations).toEqual(["/Volumes/Folded/First", "/Volumes/Exact/First"])
})

test("F-152 a transient failure allows the next directory to establish a reusable observation", async () => {
  const observations: string[] = []
  const probe = createDarwinCaseProbe(async directory => {
    observations.push(directory)
    if (observations.length === 1) throw Object.assign(new Error("Probe denied"), { code: "EACCES" })
    return true
  }, async directory => ({ directory, dev: 33n }))

  expect([
    await probe("/Volumes/Data/Private"),
    await probe("/Volumes/Data/Readable"),
    await probe("/Volumes/Data/Another"),
  ]).toEqual([undefined, true, true])
  expect(observations).toEqual(["/Volumes/Data/Private", "/Volumes/Data/Readable"])
})

test("F-152 without a device identity each physical directory keeps its own observation", async () => {
  const probe = createDarwinCaseProbe(async directory => directory === "/Volumes/Folded", async directory => ({ directory }))
  expect(await probe("/Volumes/Folded")).toBe(true)
  expect(await probe("/Volumes/Exact")).toBe(false)
})

test("F-152 an empty directory can be probed again using a real entry on the host volume", async () => {
  await using directory = await memoryDirectory()
  const probe = createDarwinCaseProbe()
  const empty = await probe(directory.path)
  await fs.mkdir(path.join(directory.path, "Entry"))
  const observed = await probe(path.join(directory.path, "Future", "Worktree"))
  const insensitive = await fs.mkdir(path.join(directory.path, "entry")).then(
    () => false,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
      return true
    },
  )
  expect([empty, observed]).toEqual([undefined, insensitive])
})

test("F-214 harness list reports scoped totals and the runtime page after reopening", async () => {
  await using project = await memoryDirectory()
  const parentID = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const parent = await Session.create({ kind: "assistant" })
      const peer = await Session.create({ kind: "assistant" })
      const child = (parentID: string) => Session.create({
        kind: "assistant", parentID, metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
      })
      await child(peer.id)
      await Session.create({ kind: "assistant", parentID: parent.id })
      const first = await child(parent.id)
      const receipt = await SessionHarnessDriver.open(parent.id).submit({ type: "subagent", action: "list" })
      expect(receipt.detail).toMatchObject({
        count: 1, total: 1, returned: 1, offset: 0, hasMore: false, nextOffset: null,
        runs: [{ sessionID: first.id, parentSessionID: parent.id }],
      })
      for (let index = 0; index < 32; index++) await child(parent.id)
      return parent.id
    },
  })

  await Instance.disposeAll()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const receipt = await SessionHarnessDriver.open(parentID).submit({ type: "subagent", action: "list" })
      expect(receipt.detail).toMatchObject({
        count: 33, total: 33, returned: 32, offset: 0, hasMore: true, nextOffset: 32,
      })
      expect(receipt.detail?.runs).toHaveLength(32)
      expect(receipt.detail?.runs).toEqual(SubagentRuntime.listManagedRunPage(parentID).runs)
    },
  })
})
