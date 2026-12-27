import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { FileWatcher } from "@/file/watcher"
import { Instance } from "@/project/instance"
import { mergeWorktreeFileUpdates, Vcs } from "@/project/vcs"
import { tmpdir } from "../fixture/fixture"

afterEach(async () => {
  await Instance.disposeAll()
})

describe("R14-02: VCS worktree write file change notifications", () => {
  test("mergeWorktreeFileUpdates normalizes separators, filters .git paths, and preserves highest priority event", () => {
    const merged = mergeWorktreeFileUpdates([
      { path: "src\\ledger.ts", event: "change" },
      { path: "src/ledger.ts", event: "add" },
      { path: ".git/index", event: "change" },
      { path: "src/temp.ts", event: "change" },
      { path: "src/temp.ts", event: "unlink" },
    ])
    expect(merged).toEqual([
      { path: "src/ledger.ts", event: "add" },
      { path: "src/temp.ts", event: "unlink" },
    ])
  })

  test("stashPush, stashApply(pop), and discard publish FileWatcher.Event.Updated for affected paths", async () => {
    await using repo = await tmpdir({ git: true })
    const directory = repo.path

    await Instance.provideProjectIdentity({
      directory,
      fn: async () => {
        const targetRel = "src/ledger.ts"
        const targetAbs = path.resolve(directory, targetRel)
        await fs.mkdir(path.dirname(targetAbs), { recursive: true })
        await fs.writeFile(targetAbs, "export const value = 1\n", "utf8")
        const branch = (await Vcs.info()).branch!
        await Vcs.commit("seed ledger", branch, { stageAll: true })

        const events: Array<{ file: string; event: string; hostEditOccurrenceID?: string }> = []
        const unsub = Bus.subscribe(FileWatcher.Event.Updated, (payload) => {
          events.push({
            file: path.resolve(payload.properties.file),
            event: payload.properties.event,
            hostEditOccurrenceID: payload.properties.hostEditOccurrenceID,
          })
        })

        try {
          // 1. Stash push publishes worktree change notification
          await fs.writeFile(targetAbs, "// stashed\nexport const value = 2\n", "utf8")
          events.length = 0
          await Vcs.stashPush({ message: "r14-stash-check" })
          expect(events.some((item) => item.file === targetAbs && item.event === "change" && !item.hostEditOccurrenceID)).toBe(true)

          // 2. Stash pop publishes worktree change notification
          const [stash] = await Vcs.stashes()
          expect(stash).toBeDefined()
          events.length = 0
          await Vcs.stashApply({ ref: stash!.ref, expectedOid: stash!.oid, pop: true })
          expect(events.some((item) => item.file === targetAbs && item.event === "change" && !item.hostEditOccurrenceID)).toBe(true)

          // 3. Discard publishes worktree change notification
          const [entry] = (await Vcs.status()).filter((item) => item.path === targetRel)
          expect(entry).toBeDefined()
          events.length = 0
          await Vcs.discard({
            entries: [
              {
                path: entry!.path,
                expectedRevision: entry!.revision,
                expectedEntryIdentity: entry!.entryIdentity,
              },
            ],
          })
          expect(events.some((item) => item.file === targetAbs && item.event === "change" && !item.hostEditOccurrenceID)).toBe(true)
        } finally {
          unsub()
        }
      },
    })
  }, 60_000)
})
