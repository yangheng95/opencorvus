import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { File } from "@/file"
import { planReplace } from "@/file/replace-plan"
import { Ripgrep } from "@/file/ripgrep"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { Project } from "@/project/project"
import { Worktree } from "@/worktree"
import { copyFixtureGit, runFixtureGit } from "./fixture/fixture"
import { memoryDirectory } from "./fixture/memory"

// Seed a private empty tree through Git plumbing, independent of the caller's index.
async function projectRoot(directory: string) {
  await copyFixtureGit(directory, "unborn")
  const fixture = path.join(directory, "fixture")
  await fs.writeFile(fixture, "")
  const tree = await runFixtureGit(directory, ["hash-object", "-w", "-t", "tree", fixture])
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000"
  await fs.writeFile(fixture, `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\nFixture\n`)
  const root = await runFixtureGit(directory, ["hash-object", "-w", "-t", "commit", fixture])
  await runFixtureGit(directory, ["update-ref", "HEAD", root])
  await fs.unlink(fixture)
}

test("ripgrep search, capture expansion and writes share revisioned line-local byte ranges", async () => {
  await using project = await memoryDirectory()
  await projectRoot(project.path)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const file = "sample.txt"
      const disk = path.join(project.path, file)
      for (const [
        source,
        pattern,
        replacement,
        expected,
        count,
        wholeWord = false,
        preserveCase = false,
        excludedLines = [],
      ] of [
        ["cat 猫cat", "cat", "X", "X 猫cat", 1, true],
        ["😀", ".", "X", "X", 1],
        ["x\nx", "x\\s*", "X", "X\nX", 2],
        ["alpha\nbeta", "\\w+\\s*", "X", "X\nX", 2],
        [
          "item_1\r\nitem_2\r\nitem_3\r\n",
          "item_(\\d+)\\s*",
          "entry-$1",
          "entry-1\r\nitem_2\r\nentry-3\r\n",
          2,
          false,
          false,
          [2],
        ],
        ["USER User user", "user", "account", "ACCOUNT Account account", 3, false, true],
        ["ÉTÉ Été été", "été", "hiver", "HIVER Hiver hiver", 3, false, true],
        ["a\nb", "^", ">", ">a\n>b", 2],
        ["\uFEFFcat", "cat", "$value", "\uFEFF$value", 1, true],
      ] as const) {
        await fs.writeFile(disk, source)
        const search = await Ripgrep.searchHost({
          pattern,
          wholeWord,
          caseSensitive: false,
          cwd: project.path,
          fixedStrings: wholeWord,
          glob: ["*.txt"],
        })
        const input = {
          scope: "matches" as const,
          pattern,
          replacement,
          regex: !wholeWord,
          wholeWord,
          preserveCase,
          caseSensitive: false,
          targets: [
            {
              path: file,
              excludedLines: [...excludedLines],
              matches: search.flatMap((row) =>
                row.submatches.map((match) => ({
                  lineNumber: row.line_number,
                  startByte: match.start,
                  endByte: match.end,
                  text: match.match.text,
                })),
              ),
            },
          ],
        }
        const plan = await planReplace(input, project.path, ["*.txt"])
        expect(plan).toMatchObject({
          scope: "matches",
          totalReplacements: count,
          files: [{ path: file, nextContent: expected, replacementCount: count }],
        })
        const prepared = plan.files[0]!
        expect(prepared.changes.map((change) => [change.lineNumber, change.startByte, change.endByte])).toEqual(
          search
            .filter((row) => !new Set<number>(excludedLines).has(row.line_number))
            .flatMap((row) => row.submatches.map((match) => [row.line_number, match.start, match.end])),
        )
        await File.writeText(file, prepared.nextContent, prepared.expectedRevision, prepared.expectedEntryIdentity)
        expect(await fs.readFile(disk, "utf8")).toBe(expected)
      }
      await fs.writeFile(disk, "original")
      const originalSearch = await Ripgrep.searchHost({
        pattern: "original",
        fixedStrings: true,
        caseSensitive: true,
        cwd: project.path,
      })
      const input = {
        scope: "matches" as const,
        pattern: "original",
        replacement: "planned",
        regex: false,
        caseSensitive: true,
        targets: [
          {
            path: file,
            excludedLines: [],
            matches: originalSearch.flatMap((row) =>
              row.submatches.map((match) => ({
                lineNumber: row.line_number,
                startByte: match.start,
                endByte: match.end,
                text: match.match.text,
              })),
            ),
          },
        ],
      }
      await expect(planReplace(input, project.path, ["*.ts"])).rejects.toBeInstanceOf(File.WriteConflictError)
      const [prepared] = (await planReplace(input, project.path)).files
      const write = () =>
        File.writeText(file, prepared!.nextContent, prepared!.expectedRevision, prepared!.expectedEntryIdentity)
      await fs.writeFile(disk, "concurrent")
      await expect(write()).rejects.toBeInstanceOf(File.WriteConflictError)
      await fs.rename(disk, disk + ".old")
      await fs.writeFile(disk, "original")
      await expect(write()).rejects.toBeInstanceOf(File.WriteConflictError)
      expect(await fs.readFile(disk, "utf8")).toBe("original")
    },
  })
}, 90000)

test("same-path registration replacement conflicts, exact removal and preserved settlement return typed receipts", async () => {
  await using project = await memoryDirectory()
  await projectRoot(project.path)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const managed = path.join(Worktree.worktreesRoot(project.path), "wave34")
      async function register() {
        await runFixtureGit(project.path, ["worktree", "add", "-b", "wave34", managed])
        await Project.addSandbox(Instance.project.id, managed)
        const target = (await Worktree.listProjectWorktrees()).find((entry) => entry.branch === "wave34")!
        return { directory: target.directory, occurrenceID: target.occurrenceID }
      }
      const first = await register()
      expect((await Worktree.removeProjectWorktree(first)).receipt).toEqual({ ok: true, status: "removed" })
      const second = await register()
      await fs.writeFile(path.join(managed, "identity"), "second")
      await expect(Worktree.removeProjectWorktree(first)).rejects.toBeInstanceOf(
        Worktree.WorktreeOccurrenceChangedError,
      )
      await expect(Worktree.remove(first)).rejects.toBeInstanceOf(Worktree.WorktreeOccurrenceChangedError)
      for (const [method, route] of [
        ["POST", "/project/worktree/remove"],
        ["DELETE", "/experimental/worktree"],
      ] as const) {
        const response = await runOutsideInstanceContext(() =>
          Server.App().request(route, {
            method,
            headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
            body: JSON.stringify(first),
          }),
        )
        expect({ status: response.status, body: await response.json() }).toMatchObject({
          status: 409,
          body: { name: "WorktreeOccurrenceChangedError" },
        })
      }
      expect(await fs.readFile(path.join(managed, "identity"), "utf8")).toBe("second")
      const dirty = await Worktree.removeProjectWorktree(second).catch((error: unknown) => {
        if (Worktree.WorktreeDirtyError.isInstance(error)) return error.data
        throw error
      })
      if (!("dirtyDigest" in dirty)) throw new Error("Expected review of replacement content")
      expect(dirty.dirtyPaths).toEqual(["identity"])
      using hook = Worktree.TestHooks.installBeforeRemovalSettlement(async () => {
        await fs.mkdir(path.join(project.path, "other"))
        await Project.addSandbox(Instance.project.id, path.join(project.path, "other"))
      })
      expect((await Worktree.removeProjectWorktree({ ...second, forceDirtyDigest: dirty.dirtyDigest })).receipt).toMatchObject({
        ok: true,
        status: "removed_with_preservation",
        preservations: [
          { operation: "release-project-sandbox", code: "SANDBOX_RELEASE_FAILED", scope: "worktree-cleanup" },
        ],
      })
    },
  })
}, 90000)
