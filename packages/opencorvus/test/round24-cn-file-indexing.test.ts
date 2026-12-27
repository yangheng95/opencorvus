import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../src/bus"
import { search } from "../src/file/indexing"
import * as ProjectIndex from "../src/file/project-index"
import { FileWatcher } from "../src/file/watcher"
import { Instance } from "../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("policy change events refresh the native file inventory immediately", async () => {
  await using project = await memoryProject("index-policies")
  await fs.mkdir(path.join(project.path, ".git", "info"), { recursive: true })
  await fs.mkdir(path.join(project.path, "nested"))
  const policies = [".gitignore", "nested/.ignore", "nested/.rgignore", ".git/info/exclude"]
  const files = ["policy-a.txt", "nested/policy-b.txt", "nested/policy-c.txt", "policy-d.txt"]
  for (const [i, policy] of policies.entries()) {
    await fs.writeFile(path.join(project.path, policy), path.basename(files[i]!) + "\n")
    await fs.writeFile(path.join(project.path, files[i]!), "indexed\n")
  }
  await fs.writeFile(path.join(project.path, "policy-visible.txt"), "visible\n")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const inventory = async () => (await search({ query: "policy-", type: "file" })).sort()
      const visible = ["policy-visible.txt"]
      expect(await inventory()).toEqual(visible)
      for (const [i, policy] of policies.entries()) {
        const file = path.join(project.path, policy)
        await fs.writeFile(file, "# visible\n")
        await Bus.publish(FileWatcher.Event.Updated, { file, event: "change" })
        visible.push(files[i]!)
        expect(await inventory()).toEqual(visible.sort())
      }
    },
  })
}, 30_000)

test("a pending search joins the replacement scan when ignore policy changes", async () => {
  await using project = await memoryProject("pending-index-policy")
  const file = path.join(project.path, ".ignore")
  await fs.writeFile(file, "candidate-new.txt\n")
  for (const name of ["candidate-old.txt", "candidate-new.txt"]) await fs.writeFile(path.join(project.path, name), name)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const inventory = () => search({ query: "candidate-", type: "file" })
      const scan = ProjectIndex.readProjectIndex
      const captured = Promise.withResolvers<string[]>()
      const release = Promise.withResolvers<void>()
      const pending = spyOn(ProjectIndex, "readProjectIndex").mockImplementationOnce(async (cwd, signal) => {
        const snapshot = await scan(cwd, signal)
        captured.resolve(snapshot.files.filter((name) => name.startsWith("candidate-")))
        await release.promise
        signal?.throwIfAborted()
        return snapshot
      })
      const first = inventory()
      try {
        expect(await Promise.race([first, captured.promise])).toEqual(["candidate-old.txt"])
        await fs.writeFile(file, "candidate-old.txt\n")
        await Bus.publish(FileWatcher.Event.Updated, { file, event: "change" })
        release.resolve()
        expect(await Promise.all([first, inventory()])).toEqual([["candidate-new.txt"], ["candidate-new.txt"]])
      } finally {
        release.resolve()
        pending.mockRestore()
        await first
      }
    },
  })
}, 30_000)
