import { expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { WorktreeGC } from "@/worktree/gc"
import { memoryProject } from "../fixture/memory"

test("reclamation distinguishes a disposable checkout from a repository with ignored local work", async () => {
  await using project = await memoryProject()
  await fs.appendFile(path.join(project.path, ".git", "info", "exclude"), "\nprivate-notes/\n")
  const notes = path.join(project.path, "private-notes")
  const empty = await WorktreeGC.gitClean(project.path)
  await fs.mkdir(notes)
  await fs.writeFile(path.join(notes, "draft.md"), "independent draft")
  const occupied = await WorktreeGC.gitClean(project.path)
  expect({ empty, occupied, content: await fs.readFile(path.join(notes, "draft.md"), "utf8") }).toEqual({
    empty: true,
    occupied: false,
    content: "independent draft",
  })
})
