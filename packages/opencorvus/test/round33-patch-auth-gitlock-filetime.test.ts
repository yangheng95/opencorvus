import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Auth } from "../src/auth"
import { FileWriteConflictError } from "../src/file/content-revision"
import { FileTime } from "../src/file/time"
import { Global } from "../src/global"
import { Patch } from "../src/patch"
import { Instance } from "../src/project/instance"
import { ProjectGitLock } from "../src/worktree/git-lock"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const authFile = path.join(Global.Path.data, "auth.json")

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
  await rm(authFile, { recursive: true, force: true })
})

describe("Round 33 patch, auth, worktree git-lock, and file-time hardening", () => {
  test("Patch.parsePatch honors *** End of File anchor, strips CRLF line endings, and handles preamble End Patch markers", () => {
    const eofPatch = [
      "*** Begin Patch",
      "*** Update File: sample.txt",
      "@@",
      "-repeat",
      "+tail-updated",
      "*** End of File",
      "*** End Patch",
    ].join("\r\n")

    const parsed = Patch.parsePatch(eofPatch)
    expect(parsed.hunks).toHaveLength(1)
    const hunk = parsed.hunks[0]
    expect(hunk?.type).toBe("update")
    if (hunk?.type === "update") {
      expect(hunk.chunks).toEqual([
        {
          old_lines: ["repeat"],
          new_lines: ["tail-updated"],
          change_context: undefined,
          is_end_of_file: true,
        },
      ])
      const derived = Patch.deriveNewContentsFromContent("sample.txt", "repeat\nmiddle\nrepeat\n", hunk.chunks)
      expect(derived.content).toBe("repeat\nmiddle\ntail-updated\n")
    }

    const crlfHeredoc = [
      "cat <<'EOF'",
      "*** Begin Patch",
      "*** Add File: hello.txt",
      "+line-one",
      "+line-two",
      "*** End Patch",
      "EOF",
    ].join("\r\n")
    const added = Patch.parsePatch(crlfHeredoc)
    expect(added.hunks).toEqual([{ type: "add", path: "hello.txt", contents: "line-one\nline-two" }])

    const withPreamble = [
      "Note: previously mentioned *** End Patch in prose",
      "*** End Patch",
      "*** Begin Patch",
      "*** Delete File: old.txt",
      "*** End Patch",
    ].join("\n")
    expect(Patch.parsePatch(withPreamble).hunks).toEqual([{ type: "delete", path: "old.txt" }])
  })

  test("Auth guards prototype-chain lookups and rejects unsafe provider keys on mutation", async () => {
    expect(await Auth.get("toString")).toBeUndefined()
    expect(await Auth.get("constructor")).toBeUndefined()
    expect(await Auth.get("__proto__")).toBeUndefined()
    expect(await Auth.inspect("toString")).toBeUndefined()
    expect(await Auth.inspect("constructor")).toBeUndefined()

    const observed = await Auth.observe("toString")
    expect(typeof observed.generation).toBe("string")
    expect(observed.generation.length).toBeGreaterThan(0)
    expect(observed.info).toBeUndefined()

    for (const unsafeKey of ["__proto__", "constructor", "prototype", ""]) {
      await expect(Auth.set(unsafeKey, { type: "api", key: "dummy" })).rejects.toThrow("Invalid Auth provider key")
      await expect(Auth.observe(unsafeKey)).rejects.toThrow("Invalid Auth provider key")
      await expect(Auth.remove(unsafeKey)).rejects.toThrow("Invalid Auth provider key")
    }
  })

  test("ProjectGitLock.withLease allows case-variant re-entrant locks on Windows and propagates falsy errors", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "oc-r33-gitlock-"))
    try {
      const variantDir =
        process.platform === "win32"
          ? `${dir[0]!.toLowerCase() === dir[0] ? dir[0]!.toUpperCase() : dir[0]!.toLowerCase()}${dir.slice(1)}`
          : dir

      const nestedValue = await ProjectGitLock.withLease(
        { projectID: "prj_r33", primaryWorktreeDir: dir },
        async (outerLease) => {
          return ProjectGitLock.withLease(
            { projectID: "prj_r33", primaryWorktreeDir: variantDir },
            async (innerLease) => {
              expect(innerLease.owner.token).toBe(outerLease.owner.token)
              return "reentrant-ok"
            },
          )
        },
      )
      expect(nestedValue).toBe("reentrant-ok")

      await expect(
        ProjectGitLock.withLease({ projectID: "prj_r33", primaryWorktreeDir: dir }, async () => {
          return ProjectGitLock.withLease({ projectID: "prj_other", primaryWorktreeDir: dir }, async () => "bad")
        }),
      ).rejects.toThrow("nested lock authority differs")

      let caught: unknown = Symbol("unthrown")
      try {
        await ProjectGitLock.withLease({ projectID: "prj_r33", primaryWorktreeDir: dir }, async () => {
          throw ""
        })
      } catch (error) {
        caught = error
      }
      expect(caught).toBe("")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("FileTime isolates session/path revisions in Maps without prototype-chain collisions", async () => {
    await using project = await memoryProject("r33-filetime")
    const target = path.join(project.path, "demo.txt")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect(FileTime.get("constructor", target)).toBeUndefined()
        expect(FileTime.get("toString", target)).toBeUndefined()
        expect(FileTime.get("s1", "toString")).toBeUndefined()

        const bytes = Buffer.from("hello-r33\n", "utf8")
        FileTime.read("constructor", target, bytes)
        expect(typeof FileTime.get("constructor", target)).toBe("string")
        expect(FileTime.assert("constructor", target, bytes)).toBeUndefined()
        expect(() => FileTime.assert("constructor", target, Buffer.from("mutated\n", "utf8"))).toThrow(
          FileWriteConflictError,
        )
      },
    })
  })
})
