import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { Session } from "../src/session"
import { SessionSummary } from "../src/session/summary"
import { Snapshot } from "../src/snapshot"
import { Filesystem } from "../src/util/filesystem"
import { tmpdir } from "./fixture/fixture"

test("saved Git trees establish both sides of text and binary comparisons", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const textPath = "literal [review] 字.txt"
      const write = (file: string, content: string | Uint8Array) =>
        fs.writeFile(path.join(directory.path, file), content)
      const addedText = "\uFEFFFirst line.\nSecond line.\n"
      const originalText = "Last saved line.\n"
      const modifiedText = "Previously present.\n"
      await fs.appendFile(path.join(directory.path, ".gitattributes"), "\nforced.dat binary\n")
      await Promise.all([write("was-empty.txt", ""), write("removed.txt", originalText)])
      const before = await Snapshot.trackRequired()
      await Promise.all([
        write(textPath, addedText),
        write("  copy [x].txt", originalText),
        write("forced.dat", addedText),
        write("empty.txt", ""),
        write("binary.dat", Uint8Array.of(83, 0, 1, 255)),
        write("was-empty.txt", modifiedText),
        fs.unlink(path.join(directory.path, "removed.txt")),
      ])
      const after = await Snapshot.trackRequired()
      await write(textPath, "Changed after the saved comparison.\n")
      expect(await Snapshot.diffFull(before, before)).toEqual([])
      const changes = await Snapshot.diffFull(before, after)

      expect(Object.fromEntries(changes.map(({ file, ...comparison }) => [file, comparison]))).toEqual({
        [textPath]: {
          before: "", after: addedText, additions: 2, deletions: 0, status: "added", comparisonKind: "text",
        },
        "  copy [x].txt": {
          before: "", after: originalText, additions: 1, deletions: 0, status: "added", comparisonKind: "text",
        },
        "forced.dat": {
          before: "", after: "", additions: 0, deletions: 0, status: "added", comparisonKind: "binary",
        },
        "was-empty.txt": {
          before: "", after: modifiedText, additions: 1, deletions: 0, status: "modified", comparisonKind: "text",
        },
        "removed.txt": {
          before: originalText, after: "", additions: 0, deletions: 1, status: "deleted", comparisonKind: "text",
        },
        "empty.txt": {
          before: "", after: "", additions: 0, deletions: 0, status: "added", comparisonKind: "text",
        },
        "binary.dat": {
          before: "", after: "", additions: 0, deletions: 0, status: "added", comparisonKind: "binary",
        },
      })
    },
  })
})

test("a snapshot reverts long literal paths in order while preserving later edits", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({ directory: directory.path, fn: async () => {
    const names = Array.from({ length: 190 }, (_, i) => `${"review [draft] ".repeat(11)}${String(i).padStart(3, "0")}-note.txt`)
    const at = (name: string) => path.join(directory.path, name)
    const write = (prefix: string) => Promise.all(names.map((name, i) => fs.writeFile(at(name), prefix + i)))
    await write("original ")
    const before = await Snapshot.trackRequired()
    await write("updated ")
    const after = await Snapshot.trackRequired()
    const patch = await Snapshot.patch(before, after)
    expect(patch.files).toHaveLength(names.length)
    await fs.writeFile(at(names[120]!), "Edited later")
    const result = await Snapshot.revert([{ ...patch, after }], "if-unchanged")
    expect(result.skippedFiles).toEqual([names[120]])
    expect(result.revertedFiles).toEqual(names.filter((_, i) => i !== 120))
    expect(await Promise.all(names.map(name => fs.readFile(at(name), "utf8"))))
      .toEqual(names.map((_, i) => i === 120 ? "Edited later" : "original " + i))
  } })
}, 240_000)

test("private snapshots preserve file bytes, enforce exclusions and protect later line ending edits", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const at = (name: string) => path.join(directory.path, name)
      const original = "original\r\n$Id: original $\r\n"
      const updated = "changed\r\n$Id: changed $\r\n"
      await fs.appendFile(at(".gitattributes"), "\n*.txt text eol=lf ident\nwide.txt working-tree-encoding=UTF-16LE\n")
      await fs.mkdir(at(".git/info"), { recursive: true })
      await fs.appendFile(at(".git/info/exclude"), "\nlocal-only.txt\n")
      const write = (text: string) => Promise.all([
        fs.writeFile(at("plain.txt"), text),
        fs.writeFile(at("later.txt"), text),
        fs.writeFile(at("wide.txt"), text, "utf16le"),
      ])
      await write(original)
      await fs.writeFile(at("lines.txt"), "same\r\n")
      const before = await Snapshot.trackRequired()
      const cache = ProjectRuntimePaths.snapshotCacheRoot(Instance.project.worktree, Instance.project.id)
      await fs.writeFile(path.join(cache, "info", "exclude"), ".opencorvus/\n")
      await write(updated)
      await fs.writeFile(at("lines.txt"), "same\n")
      await fs.writeFile(at("local-only.txt"), "project-local\n")
      const after = await Snapshot.trackRequired()
      const patch = await Snapshot.patch(before, after)
      expect(patch.files.toSorted()).toEqual(["later.txt", "lines.txt", "plain.txt", "wide.txt"])
      const changes = await Snapshot.diffFull(before, after)
      expect(changes.find(change => change.file === "plain.txt")).toMatchObject({
        before: original, after: updated, status: "modified", comparisonKind: "text",
      })
      const later = updated.replaceAll("\r\n", "\n")
      await fs.writeFile(at("later.txt"), later)
      const result = await Snapshot.revert([{ ...patch, after }], "if-unchanged")
      expect(result.revertedFiles.toSorted()).toEqual(["lines.txt", "plain.txt", "wide.txt"])
      expect(result.skippedFiles).toEqual(["later.txt"])
      expect(await fs.readFile(at("plain.txt"), "utf8")).toBe(original)
      expect(await fs.readFile(at("wide.txt"))).toEqual(Buffer.from(original, "utf16le"))
      expect(await fs.readFile(at("lines.txt"), "utf8")).toBe("same\r\n")
      expect(await fs.readFile(at("later.txt"), "utf8")).toBe(later)
      expect(await fs.readFile(at("local-only.txt"), "utf8")).toBe("project-local\n")
    },
  })
}, 120_000)

test("a large text replacement keeps both paths and the complete smaller comparison", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const large = path.join(directory.path, "a-large.txt")
      const empty = await Snapshot.trackRequired()
      const bytes = Buffer.alloc(33 * 1024 * 1024, 65)
      await fs.writeFile(large, bytes)
      const before = await Snapshot.trackRequired()
      bytes[0] = 66
      await fs.writeFile(large, bytes)
      await fs.writeFile(path.join(directory.path, "z-note.txt"), "visible\n")
      const after = await Snapshot.trackRequired()
      const diff = await Snapshot.diffFull(before, after)
      expect(diff).toEqual([
        {
          file: "a-large.txt", before: "", after: "", additions: 1, deletions: 1,
          status: "modified", comparisonKind: "unknown",
        },
        {
          file: "z-note.txt", before: "", after: "visible\n", additions: 1, deletions: 0,
          status: "added", comparisonKind: "text",
        },
      ])
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Large comparison" })
      expect(await SessionSummary.publishDiff({ sessionID, diff })).toEqual({ stored: true })
      expect(await SessionSummary.readDiff(sessionID)).toEqual(diff)

      // An unrelated reset between two additions can repeat the same object.
      const range = { from: empty, to: before }
      const repeated = await Snapshot.diffRanges([range, range])
      expect(repeated.map(row => [row.file, row.comparisonKind, row.after.length])).toEqual([
        ["a-large.txt", "text", bytes.length],
        ["a-large.txt", "unknown", 0],
      ])
    },
  })
}, 120_000)

test("saved session comparison persists version-2 records and reads them back atomically", async () => {
  await using directory = await tmpdir({ git: true })
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const current = {
        file: "review.txt",
        before: "Previous review.\n",
        after: "Verified review.\n",
        additions: 1,
        deletions: 1,
        status: "modified" as const,
        comparisonKind: "text" as const,
      }
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Saved comparison" })
      const target = ProjectRuntimePaths.sessionDiffPath(directory.path, Instance.project.id, sessionID)
      const publish = (diff: typeof current[]) => SessionSummary.publishDiff({ sessionID, diff })
      expect(await SessionSummary.readDiff(sessionID)).toEqual([])
      expect(await publish([current])).toEqual({ stored: true })
      expect(await Filesystem.readJson<{ version: number; changes: typeof current[] }>(target)).toEqual({ version: 2, changes: [current] })

      const next = [current, { ...current, file: "second.txt" }]
      const saved = target + ".preserved"
      await fs.rename(target, saved)
      await fs.mkdir(target)
      try {
        expect(await publish(next)).toMatchObject({ stored: false, error: expect.any(String) })
      } finally {
        await fs.rmdir(target)
        await fs.rename(saved, target)
      }
      expect(await SessionSummary.readDiff(sessionID)).toEqual([current])
      expect((await Session.get(sessionID)).summary).toEqual({ files: 1, additions: 1, deletions: 1 })
      expect(await publish(next)).toEqual({ stored: true })
      expect(await SessionSummary.readDiff(sessionID)).toEqual(next)
      expect((await Session.get(sessionID)).summary).toEqual({ files: 2, additions: 2, deletions: 2 })
    },
  })
})
