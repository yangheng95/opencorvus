import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Sandbox } from "../src/sandbox"
import { Session } from "../src/session"
import { SessionRewind } from "../src/session/rewind"
import { Snapshot } from "../src/snapshot"
import { FileCheckpoints } from "../src/snapshot/checkpoint"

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

          const patch = await Snapshot.patch(baseHash)
          expect(patch.files).toEqual(["notes.txt"])

          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: msg2.id,
            type: "patch",
            hash: patch.hash,
            files: patch.files,
          })
          await Session.updateMessage({ ...msg2, time: { created: 200, completed: 210 } })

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
