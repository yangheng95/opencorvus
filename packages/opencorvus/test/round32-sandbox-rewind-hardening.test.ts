import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Global } from "../src/global"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Sandbox } from "../src/sandbox"
import { Session } from "../src/session"
import { SessionRewind } from "../src/session/rewind"
import { createSubagentWorktree, removeSubagentWorktree } from "../src/session/subagent-worktree"
import { MessageTable } from "../src/session/session.sql"
import { Database, eq } from "../src/storage/db"
import { Snapshot } from "../src/snapshot"
import { snapshotStep } from "./fixture/snapshot-step"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { memoryProject } from "./fixture/memory"

async function reviewedRequest(sessionID: string, targetMessageID: string) {
  const { previewToken } = await SessionRewind.preview(sessionID, targetMessageID)
  return { sessionID, targetMessageID, applyFiles: true, expectedPreviewToken: previewToken }
}

describe("Round 32 sandbox and session rewind hardening", () => {
  test("Sandbox.isProtectedDotenvPath handles Windows and POSIX separators consistently", () => {
    expect(Sandbox.isProtectedDotenvPath("C:\\repo\\.env")).toBe(true)
    expect(Sandbox.isProtectedDotenvPath("C:\\repo\\.env.local")).toBe(true)
    expect(Sandbox.isProtectedDotenvPath("C:\\repo\\.env.production")).toBe(true)
    expect(Sandbox.isProtectedDotenvPath("C:\\repo\\.env.example")).toBe(false)
    expect(Sandbox.isProtectedDotenvPath("C:\\repo\\.env.sample")).toBe(false)
    expect(Sandbox.isProtectedDotenvPath("C:\\repo\\.env.template")).toBe(false)
    expect(Sandbox.isProtectedDotenvPath("/repo/.env.staging")).toBe(true)
    expect(Sandbox.isProtectedDotenvPath("/repo/.env.example")).toBe(false)
  })

  test("Sandbox.buildBubblewrapArgs masks both symlinked sensitive paths and their canonical realpath targets", async () => {
    const baseDir = await mkdtemp(path.join(os.tmpdir(), "oc-r32-bwrap-sym-"))
    try {
      const workspace = path.join(baseDir, "workspace")
      const realHome = path.join(baseDir, "real-home")
      const linkHome = path.join(baseDir, "link-home")
      const realSsh = path.join(realHome, ".ssh")
      const realNpmrc = path.join(realHome, ".npmrc")
      await mkdir(workspace, { recursive: true })
      await mkdir(realSsh, { recursive: true })
      await writeFile(realNpmrc, "//registry.npmjs.org/:_authToken=dummy\n", "utf8")
      await symlink(realHome, linkHome, process.platform === "win32" ? "junction" : "dir")

      const linkSsh = path.join(linkHome, ".ssh")
      const linkNpmrc = path.join(linkHome, ".npmrc")
      const canonicalSsh = Sandbox.resolveCanonicalPathSync(realSsh)
      const canonicalNpmrc = Sandbox.resolveCanonicalPathSync(realNpmrc)

      const args = Sandbox.buildBubblewrapArgs(
        {
          mode: "workspace-write",
          workspaceRoot: workspace,
          allowNetwork: false,
        },
        ["/bin/sh", "-c", "true"],
        { homeDir: linkHome },
      )

      const tmpfsTargets = args.flatMap((arg, idx) => (arg === "--tmpfs" && args[idx + 1] ? [args[idx + 1]] : []))
      const devNullTargets = args.flatMap((arg, idx) =>
        arg === "--ro-bind" && args[idx + 1] === "/dev/null" && args[idx + 2] ? [args[idx + 2]] : [],
      )

      expect(tmpfsTargets).toContain(linkSsh)
      expect(tmpfsTargets).toContain(canonicalSsh)
      expect(devNullTargets).toContain(linkNpmrc)
      expect(devNullTargets).toContain(canonicalNpmrc)
    } finally {
      await rm(baseDir, { recursive: true, force: true })
    }
  })

  test("snapshot patches and rewind retain literal file identities and both ends of a rename", async () => {
    await using project = await memoryProject("snapshot-literal-files")
    await Instance.provide({ directory: project.path, fn: async () => {
      const at = (file: string) => path.join(project.path, file)
      const names = ["  draft.txt", "[a].txt", "a.txt", "old-name.txt"]
      if (process.platform !== "win32") names.push("line\nbreak.txt", "one\\two.txt", "tail.txt ")
      for (const file of names) await writeFile(at(file), "base-" + file)
      const base = await Snapshot.trackRequired()
      await rename(at("old-name.txt"), at("new-name.txt"))
      for (const file of names) {
        if (file !== "old-name.txt" && file !== "a.txt") await writeFile(at(file), "changed-" + file)
      }
      const patch = await Snapshot.patch(base)
      const changed = [...names.filter(file => file !== "a.txt"), "new-name.txt"].sort()
      expect(patch.files.toSorted()).toEqual(changed)
      expect(Snapshot.patchEvidenceSummary(patch).filesPreviewHead.toSorted()).toEqual(changed)
      const after = await Snapshot.trackRequired()
      expect((await Snapshot.diffFull(base, after)).map(item => item.file).sort()).toEqual(changed)
      await writeFile(at("draft.txt"), "independent")
      await writeFile(at("a.txt"), "independent")
      await Snapshot.revert([patch])
      expect((await readdir(project.path)).filter(name => !name.startsWith(".")).sort())
        .toEqual([...names, "draft.txt"].sort())
      for (const file of [...names, "draft.txt"]) {
        const expected = file === "a.txt" || file === "draft.txt" ? "independent" : "base-" + file
        expect(await readFile(at(file), "utf8")).toBe(expected)
      }
    } })
  }, 60_000)

  test("snapshot restore resolves dot-prefixed names and gives the first path identity precedence", async () => {
    await using project = await memoryProject("snapshot-dot-prefix")
    await Instance.provide({ directory: project.path, fn: async () => {
      const file = "..draft.txt"
      const target = path.join(project.path, file)
      await writeFile(target, "original")
      const first = await Snapshot.trackRequired()
      await writeFile(target, "middle")
      const second = await Snapshot.trackRequired()
      expect((await Snapshot.patch(first)).files).toEqual([file])
      await writeFile(target, "last")
      await Snapshot.revert([{ hash: first, files: [target] }, { hash: second, files: [file] }])
      expect(await readFile(target, "utf8")).toBe("original")
      await expect(Snapshot.revert([{ hash: first, files: ["../escaped.txt"] }]))
        .rejects.toThrow("snapshot path outside worktree: ../escaped.txt")
    } })
  }, 60_000)

  test("SessionRewind restores continuous steps and reports later edits, gaps and unfinished steps", async () => {
    await using project = await memoryProject("rewind-step-ownership")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Step ownership" })
      const target = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
        agent: "coding", model: { providerID: "test", modelID: "test" }, time: { created: 100 },
      })
      const messageID = Identifier.ascending("message")
      await Session.updateMessage({
        id: messageID, parentID: target.id, sessionID, role: "assistant", author: "coding",
        agent: "coding", providerID: "test", modelID: "test", path: { cwd: project.path, root: project.path },
        cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 200 }, finish: "stop",
      })
      const file = (name: string) => path.join(project.path, name)
      const write = (name: string, text: string) => writeFile(file(name), text)
      const save = async (before: string) => {
        for (const part of await snapshotStep(sessionID, messageID, before)) await Session.updatePart(part)
      }
      for (const name of ["safe", "gap", "deleted"]) await write(name, "initial")
      const first = await Snapshot.trackRequired()
      for (const name of ["safe", "gap", "new"]) await write(name, "one")
      await rm(file("deleted"))
      await save(first)
      await write("gap", "someone else")
      const second = await Snapshot.trackRequired()
      for (const name of ["safe", "gap"]) await write(name, "two")
      await save(second)
      await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "step-start" })
      await write("interrupted", "mine")
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID, type: "patch", hash: second, files: ["interrupted"],
      })
      await write("new", "later")
      await write("deleted", "recreated")

      const rewind = async () => SessionRewind.rewindAndFork(await reviewedRequest(sessionID, target.id))
      const skippedFiles = ["deleted", "gap", "interrupted", "new"]
      expect(await rewind()).toMatchObject({ filesReverted: true, skippedFiles })
      expect(await rewind()).toMatchObject({ filesReverted: false, skippedFiles })
      expect(await Promise.all(["safe", ...skippedFiles].map(name => readFile(file(name), "utf8"))))
        .toEqual(["initial", "recreated", "two", "mine", "later"])
    } })
  }, 120_000)

  test("SessionRewind joins independent checkpoint and Git steps, preserving gaps across a reopen", async () => {
    await using project = await memoryProject("rewind-mixed-steps")
    const file = (name: string) => path.join(project.path, name)
    const names = ["prior", "later", "both", "gap", "drift", "overlap", "added", "removed", "recreated"]
    const read = (name: string) => readFile(file(name), "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error
      return null
    })
    const request = await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Mixed steps" })
      const user = () => Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
        model: { providerID: "test", modelID: "rewind" }, time: { created: Date.now() },
      })
      const checkpoint = async (messageID: string, changes: Record<string, string | null>) => {
        const files: Array<Parameters<typeof FileCheckpoints.record>[0]["files"][number]> = []
        for (const [name, value] of Object.entries(changes)) {
          const original = await read(name)
          if (value === null) await unlink(file(name))
          else await writeFile(file(name), value)
          files.push({
            filePath: file(name), existedBefore: original !== null,
            beforeBytes: original === null ? undefined : Buffer.from(original),
            afterBytes: value === null ? undefined : Buffer.from(value),
          })
        }
        await FileCheckpoints.record({ sessionID, messageID, tool: "apply_patch", files })
      }
      const target = await user()
      for (const name of names) if (name !== "added") await writeFile(file(name), "original")
      const prior = await user()
      await checkpoint(prior.id, { prior: "first", both: "first", gap: "first", added: "first", recreated: null })
      await writeFile(file("gap"), "independent")
      const messageID = Identifier.ascending("message")
      await Session.updateMessage({
        id: messageID, sessionID, parentID: prior.id, role: "assistant", author: "coding", agent: "coding",
        providerID: "test", modelID: "test", path: { cwd: project.path, root: project.path },
        cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: Date.now() }, finish: "stop",
      })
      const start = () => Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "step-start" })
      await start()
      const before = await Snapshot.trackRequired()
      for (const name of names) await writeFile(file(name), "git")
      await checkpoint(messageID, { overlap: "same step" })
      for (const part of await snapshotStep(sessionID, messageID, before)) await Session.updatePart(part)
      await start()
      await checkpoint(messageID, { later: "last", both: "last", drift: "last", removed: null })
      await writeFile(file("drift"), "independent")
      return { sessionID, targetMessageID: target.id }
    } })
    await Instance.disposeAll()
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        for (const filesReverted of [true, false]) {
          const reviewed = await reviewedRequest(request.sessionID, request.targetMessageID)
          expect(await SessionRewind.rewindAndFork(reviewed)).toMatchObject({
            filesReverted, patchCount: 1, checkpointCount: 3, affectedFiles: names.toSorted(), skippedFiles: ["drift", "gap"],
          })
          expect(await Promise.all(names.map(read))).toEqual([
            "original", "original", "original", "git", "independent", "original", null, "original", "original",
          ])
        }
      } })
    } finally {
      await FileCheckpoints.clearSession(request.sessionID)
    }
  }, 120_000)

  test("SessionRewind keeps a linked project's matching files and restores the original directory on retry", async () => {
    await using project = await memoryProject("checkpoint-owner")
    await using other = await memoryProject("checkpoint-neighbor")
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = Identifier.ascending("session")
      const dir = path.join(project.path, "files")
      const original = path.join(project.path, "original")
      const note = path.join(dir, "note")
      const lost = path.join(dir, "sub", "removed")
      const beforeBytes = Buffer.from("original")
      const afterBytes = Buffer.from("same")
      await mkdir(dir)
      await writeFile(note, afterBytes)
      await writeFile(path.join(other.path, "note"), afterBytes)
      const saved = await FileCheckpoints.record({
        sessionID, messageID: Identifier.ascending("message"), tool: "apply_patch",
        files: [
          { filePath: note, existedBefore: true, beforeBytes, afterBytes },
          { filePath: lost, existedBefore: true, beforeBytes },
        ],
      })
      await rename(dir, original)
      await symlink(other.path, dir, process.platform === "win32" ? "junction" : "dir")
      try {
        expect(await FileCheckpoints.revert(sessionID, [saved!])).toEqual({
          revertedFiles: [], skippedFiles: [note, lost].sort(),
        })
        expect(await readFile(path.join(other.path, "note"), "utf8")).toBe("same")
      } finally {
        await unlink(dir)
        await rename(original, dir)
      }
      expect(await FileCheckpoints.revert(sessionID, [saved!])).toEqual({
        revertedFiles: [note, lost].sort(), skippedFiles: [],
      })
      expect(await Promise.all([note, lost].map(file => readFile(file, "utf8")))).toEqual(["original", "original"])
      await FileCheckpoints.clearSession(sessionID)
    } })
  }, 60_000)

  test("SessionRewind resolves the owning project before reading history or applying changes", async () => {
    await using owner = await memoryProject("rewind-owner")
    await using other = await memoryProject("rewind-foreign")
    const filePath = path.join(owner.path, "notes.txt")
    const request = await Instance.provide({ directory: owner.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Owned session" })
      const message = (created: number) => Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
        model: { providerID: "test", modelID: "rewind" }, time: { created },
      })
      const target = await message(1), later = await message(2)
      await writeFile(filePath, "later")
      await FileCheckpoints.record({
        sessionID, messageID: later.id, tool: "edit",
        files: [{ filePath, existedBefore: true, beforeBytes: Buffer.from("first"), afterBytes: Buffer.from("later") }],
      })
      return reviewedRequest(sessionID, target.id)
    } })
    try {
      await Instance.provide({ directory: other.path, fn: async () => {
        const missing = { name: "NotFoundError" }
        await expect(SessionRewind.rewindAndFork(request)).rejects.toMatchObject(missing)
        await expect(SessionRewind.preview(request.sessionID, request.targetMessageID)).rejects.toMatchObject(missing)
        expect(await readFile(filePath, "utf8")).toBe("later")
      } })
      await Instance.provide({ directory: owner.path, fn: async () => {
        expect(await SessionRewind.rewindAndFork(request)).toMatchObject({ filesReverted: true })
        expect(await readFile(filePath, "utf8")).toBe("first")
      } })
    } finally {
      await FileCheckpoints.clearSession(request.sessionID)
    }
  }, 60_000)

  test("SessionRewind binds Git and checkpoint targets to the session's own linked worktree", async () => {
    await using project = await memoryProject("rewind-linked-owner")
    const parent = await Instance.provide({ directory: project.path, fn: () =>
      Session.create({ kind: "assistant", title: "Parent" }),
    })
    const { worktreeDir } = await createSubagentWorktree(project.path)
    const shared = (dir: string) => path.join(dir, "shared.txt")
    const local = path.join(worktreeDir, "local.txt")
    const contents = () => Promise.all([shared(project.path), shared(worktreeDir), local].map(file => readFile(file, "utf8")))
    let sessionID: string | undefined
    try {
      const request = await Instance.provide({ directory: worktreeDir, fn: async () => {
        const child = await Session.create({ kind: "assistant", parentID: parent.id, title: "Linked worktree" })
        expect(child.projectID).toBe(parent.projectID)
        sessionID = child.id
        const target = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
          model: { providerID: "test", modelID: "rewind" }, time: { created: 1 },
        })
        const messageID = Identifier.ascending("message")
        await Session.updateMessage({
          id: messageID, sessionID, parentID: target.id, role: "assistant", author: "coding", agent: "coding",
          providerID: "test", modelID: "test", path: { cwd: worktreeDir, root: worktreeDir },
          cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 2 }, finish: "stop",
        })
        await writeFile(shared(worktreeDir), "original")
        await writeFile(local, "first")
        const before = await Snapshot.trackRequired()
        await writeFile(shared(worktreeDir), "matching")
        for (const part of await snapshotStep(sessionID, messageID, before)) await Session.updatePart(part)
        await writeFile(local, "last")
        await FileCheckpoints.record({
          sessionID, messageID, tool: "edit",
          files: [{ filePath: local, existedBefore: true, beforeBytes: Buffer.from("first"), afterBytes: Buffer.from("last") }],
        })
        return reviewedRequest(sessionID, target.id)
      } })
      await Instance.disposeAll()
      await writeFile(shared(project.path), "matching")
      await Instance.provide({ directory: project.path, fn: async () => {
        const missing = { name: "NotFoundError" }
        await expect(SessionRewind.rewindAndFork({ ...request, forkConversation: true })).rejects.toMatchObject(missing)
        await expect(SessionRewind.preview(request.sessionID, request.targetMessageID)).rejects.toMatchObject(missing)
        await expect(SessionRewind.rewindFiles(request.sessionID, request.targetMessageID)).rejects.toMatchObject(missing)
        expect(await contents()).toEqual(["matching", "matching", "last"])
      } })
      await Instance.provide({ directory: worktreeDir, fn: async () => {
        expect(await SessionRewind.rewindAndFork(request)).toMatchObject({
          filesReverted: true, affectedFiles: ["local.txt", "shared.txt"],
        })
        expect(await contents()).toEqual(["matching", "original", "first"])
      } })
    } finally {
      await Instance.disposeAll()
      if (sessionID) await FileCheckpoints.clearSession(sessionID)
      await removeSubagentWorktree(project.path, worktreeDir)
    }
  }, 120_000)

  test("SessionRewind uses persisted message order for equal timestamps", async () => {
    await using project = await memoryProject("rewind-history-order")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "History order" })
      const message = (id: string) => Session.updateMessage({
        id, sessionID, role: "user", author: "user", agent: "coding",
        model: { providerID: "test", modelID: "rewind" }, time: { created: 100 },
      })
      const prefix = Identifier.ascending("message")
      const first = await message(prefix + "A"), last = await message(prefix + "a")
      // New writes advance the clock. Seed a historical tie in both the row and its message.
      Database.immediateTransaction(db => {
        const { data } = db.select().from(MessageTable).where(eq(MessageTable.id, last.id)).get()!
        db.update(MessageTable).set({ time_created: 100, data: { ...data, time: { ...data.time, created: 100 } } })
          .where(eq(MessageTable.id, last.id)).run()
      })
      expect((await Session.messages({ sessionID })).map(m => [m.info.id, m.info.time.created]))
        .toEqual([[first.id, 100], [last.id, 100]])
      expect((await SessionRewind.preview(sessionID, first.id)).messagesAfterTarget).toBe(1)
      expect((await SessionRewind.preview(sessionID, last.id)).messagesAfterTarget).toBe(0)
    } })
  }, 60_000)

  test("SessionRewind deduplicates worktree-relative Git patches against absolute FileCheckpoints when process.cwd() differs from worktree", async () => {
    const gitRepo = await mkdtemp(path.join(os.tmpdir(), "oc-r32-rewind-worktree-"))
    let sessionID: string | undefined
    try {
      execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@opencorvus.local"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenCorvus Test"], { cwd: gitRepo, stdio: "ignore" })
      const notesFile = path.join(gitRepo, "notes.txt")
      const ignoredFile = path.join(gitRepo, "ignored.log")
      await writeFile(path.join(gitRepo, ".gitignore"), "ignored.log\n", "utf8")
      await writeFile(notesFile, "v1-git-baseline\n", "utf8")
      execFileSync("git", ["add", ".gitignore", "notes.txt"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "initial"], { cwd: gitRepo, stdio: "ignore" })
      await writeFile(ignoredFile, "ignored-v1\n", "utf8")

      await Instance.provide({
        directory: gitRepo,
        fn: async () => {
          const baseHash = await Snapshot.trackRequired()

          // Step 1: simulate a bash tool mutating tracked notes.txt from v1 -> v2 (covered by Git Snapshot.Patch).
          await writeFile(notesFile, "v2-bash-mutation\n", "utf8")

          // Step 2: simulate a later edit tool mutating both notes.txt (v2 -> v3) and gitignored ignored.log (v1 -> v2)
          // and recording incremental FileCheckpoints with absolute file paths.
          const session = await Session.create({ kind: "assistant", title: "Worktree rewind dedup test" })
          sessionID = session.id
          const msg1 = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "test" },
            time: { created: 100 },
          })
          const msg2 = await Session.updateMessage({
            id: Identifier.ascending("message"),
            parentID: msg1.id,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            providerID: "test",
            modelID: "test",
            path: { cwd: gitRepo, root: gitRepo },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 200 },
            finish: "stop",
          })

          await writeFile(notesFile, "v3-edit-mutation\n", "utf8")
          await writeFile(ignoredFile, "ignored-v2\n", "utf8")
          await FileCheckpoints.record({
            sessionID: session.id,
            messageID: msg2.id,
            tool: "edit",
            files: [
              {
                filePath: notesFile,
                existedBefore: true,
                beforeBytes: Buffer.from("v2-bash-mutation\n", "utf8"),
                afterBytes: Buffer.from("v3-edit-mutation\n", "utf8"),
              },
              {
                filePath: ignoredFile,
                existedBefore: true,
                beforeBytes: Buffer.from("ignored-v1\n", "utf8"),
                afterBytes: Buffer.from("ignored-v2\n", "utf8"),
              },
            ],
          })


          const step = await snapshotStep(session.id, msg2.id, baseHash)
          expect(step[1].files).toEqual(["notes.txt"])
          for (const part of step) await Session.updatePart(part)
          if (msg2.role !== "assistant") throw new Error("Expected an assistant snapshot message")
          await Session.updateMessage({ ...msg2, time: { created: 200, completed: 210 } })

          const [checkpoint] = await FileCheckpoints.list(session.id)
          const original = checkpoint!.files.find(file => file.filePath === ignoredFile)!
          const blob = path.join(Global.Path.data, "checkpoints", session.id, "blobs", original.beforeHash!)
          await writeFile(blob, "damaged")
          await expect(SessionRewind.rewindFiles(session.id, msg1.id))
            .rejects.toMatchObject({ name: "FileCheckpointIntegrityError" })
          expect(await readFile(notesFile, "utf8")).toBe("v3-edit-mutation\n")
          expect(await readFile(ignoredFile, "utf8")).toBe("ignored-v2\n")
          await writeFile(blob, "ignored-v1\n")
          await writeFile(notesFile, "independent\n")
          const request = await reviewedRequest(session.id, msg1.id)
          expect(await SessionRewind.rewindAndFork(request)).toMatchObject({
            affectedFiles: ["ignored.log", "notes.txt"],
            skippedFiles: ["notes.txt"],
            filesReverted: true,
          })
          expect(await readFile(notesFile, "utf8")).toBe("independent\n")
          expect(await readFile(ignoredFile, "utf8")).toBe("ignored-v1\n")
          await writeFile(notesFile, "v3-edit-mutation\n")
          const applied = await SessionRewind.rewindFiles(session.id, msg1.id)
          expect(applied.applied).toBe(true)
          // Git Snapshot.revert restored v1-git-baseline and FileCheckpoints must NOT overwrite it with v2-bash-mutation.
          expect(await readFile(notesFile, "utf8")).toBe("v1-git-baseline\n")
          // Gitignored file uncovered by Git Snapshot.Patch must still be reverted by FileCheckpoints.
          expect(await readFile(ignoredFile, "utf8")).toBe("ignored-v1\n")
        },
      })
    } finally {
      if (sessionID) await FileCheckpoints.clearSession(sessionID).catch(() => undefined)
      await Instance.disposeAll()
      await rm(gitRepo, { recursive: true, force: true })
    }
  })
})
