import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import { planReplace, ReplaceRequest } from "@/file/replace-plan"
import { tmpdir } from "./fixture/fixture"

test("replace plan binds reviewed byte ranges across files and a truncated final file", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({ directory: project.path, fn: async () => {
    await fs.writeFile(path.join(project.path, "a.txt"), "foo foo\n")
    await fs.writeFile(path.join(project.path, "b.txt"), "foo foo\n".repeat(205))
    const range = (lineNumber: number) => ({ lineNumber, startByte: 4, endByte: 7, text: "foo" })
    const input = ReplaceRequest.parse({
      scope: "matches", pattern: "foo", replacement: "bar", caseSensitive: true, regex: false,
      targets: [
        { path: "a.txt", excludedLines: [], matches: [range(1)] },
        { path: "b.txt", excludedLines: [2], matches: Array.from({ length: 199 }, (_, i) => range(i + 1)) },
      ],
    })
    const plan = await planReplace(input, project.path)
    expect(plan.totalReplacements).toBe(199)
    expect(plan.files.find(file => file.path === "a.txt")).toMatchObject({
      changes: [{ ...range(1), replacement: "bar" }], nextContent: "foo bar\n",
    })
    expect(plan.files.find(file => file.path === "b.txt")).toMatchObject({
      replacementCount: 198, nextContent: "foo bar\nfoo foo\n" + "foo bar\n".repeat(197) + "foo foo\n".repeat(6),
    })
    await fs.writeFile(path.join(project.path, "a.txt"), "foo new\n")
    await expect(planReplace(input, project.path)).rejects.toMatchObject({ name: "FileWriteConflictError", data: { path: "a.txt" } })
  } })
}, 60_000)
