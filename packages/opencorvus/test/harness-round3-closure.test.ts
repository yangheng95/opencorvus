import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Identifier } from "../src/id/id"
import { MemoryInjection } from "../src/memory/injection"
import { Instance } from "../src/project/instance"
import { Sandbox } from "../src/sandbox"
import { Session } from "../src/session"
import { SessionRewind } from "../src/session/rewind"
import { PersistentShellRegistry } from "../src/shell/persistent-shell"
import { ProcessSupervisor } from "../src/shell/process-supervisor"
import { Shell } from "../src/shell/shell"
import { Snapshot } from "../src/snapshot"
import { writeScope } from "../src/tool/external-directory"
import { Tool } from "../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 3: full closure verification", () => {
  test("Sandbox.assertFileWriteAllowed enforces read-only, workspace-write, and sensitive-path boundaries", async () => {
    await using project = await memoryProject("sandbox-file-write")
    const insideFile = path.join(project.path, "src", "index.ts")
    const outsideFile = path.resolve(project.path, "..", "outside-secret.txt")
    const fakeHome = path.join(project.path, "home-sim")
    const sshKey = path.join(fakeHome, ".ssh", "id_rsa")

    // read-only denies even in-workspace writes.
    let readOnlyErr: unknown
    try {
      Sandbox.assertFileWriteAllowed({ mode: "read-only", workspaceRoot: project.path }, insideFile, {
        homeDir: fakeHome,
      })
    } catch (err) {
      readOnlyErr = err
    }
    expect(readOnlyErr).toBeInstanceOf(Sandbox.SandboxWriteDeniedError)
    expect((readOnlyErr as InstanceType<typeof Sandbox.SandboxWriteDeniedError>).code).toBe("SANDBOX_WRITE_DENIED")

    // workspace-write allows inside workspace, denies outside and sensitive subpaths.
    Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, insideFile, {
      homeDir: fakeHome,
    })

    let outsideErr: unknown
    try {
      Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, outsideFile, {
        homeDir: fakeHome,
      })
    } catch (err) {
      outsideErr = err
    }
    expect(outsideErr).toBeInstanceOf(Sandbox.SandboxWriteDeniedError)

    let sensitiveErr: unknown
    try {
      Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, sshKey, {
        homeDir: fakeHome,
      })
    } catch (err) {
      sensitiveErr = err
    }
    expect(sensitiveErr).toBeInstanceOf(Sandbox.SandboxWriteDeniedError)

    const prevMode = process.env.OPENCORVUS_SANDBOX_MODE
    process.env.OPENCORVUS_SANDBOX_MODE = "read-only"
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Read-only workspace" })
          const scope = await writeScope({
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface(["write"], []),
            metadata() {},
          })
          await scope.checkDirectory(project.path)
          await expect(scope.checkWrite(insideFile)).rejects.toMatchObject({
            code: "SANDBOX_WRITE_DENIED",
            mode: "read-only",
          })
        },
      })
    } finally {
      if (prevMode === undefined) delete process.env.OPENCORVUS_SANDBOX_MODE
      else process.env.OPENCORVUS_SANDBOX_MODE = prevMode
    }
  })

  test("MemoryInjection.appendWorkspaceMemoryEntry writes redacted deduplicated lessons readable by readWorkspaceMemoryMarkdown", async () => {
    await using project = await memoryProject("workspace-memory-writeback")
    const first = await MemoryInjection.appendWorkspaceMemoryEntry({
      entry: "Always run bun run check:module-topology; Authorization: Bearer SYNTHETIC_WRITEBACK_TOKEN",
      section: "Lesson",
      workspaceRoot: project.path,
    })
    expect(first.written).toBe(true)
    expect(first.deduplicated).toBe(false)

    const duplicate = await MemoryInjection.appendWorkspaceMemoryEntry({
      entry: "Always run bun run check:module-topology; Authorization: Bearer SYNTHETIC_WRITEBACK_TOKEN",
      section: "Lesson",
      workspaceRoot: project.path,
    })
    expect(duplicate.written).toBe(false)
    expect(duplicate.deduplicated).toBe(true)

    const rendered = await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)
    expect(rendered).toContain("## Lesson")
    expect(rendered).toContain("Always run bun run check:module-topology")
    expect(rendered).toContain("Authorization: <redacted>")

    // Exact section heading match (must not inject "## Bugs" under "## Bugs and Fixes")
    // and serialized concurrent appends without losing any entry.
    await MemoryInjection.appendWorkspaceMemoryEntry({
      entry: "Existing detailed bug note",
      section: "Bugs and Fixes",
      workspaceRoot: project.path,
    })
    await Promise.all([
      MemoryInjection.appendWorkspaceMemoryEntry({
        entry: "Concise bug A",
        section: "Bugs",
        workspaceRoot: project.path,
      }),
      MemoryInjection.appendWorkspaceMemoryEntry({
        entry: "Concise bug B",
        section: "Bugs",
        workspaceRoot: project.path,
      }),
      MemoryInjection.appendWorkspaceMemoryEntry({
        entry: "Concise bug C",
        section: "Bugs",
        workspaceRoot: project.path,
      }),
    ])
    const afterConcurrent = await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)
    expect(afterConcurrent).toContain("## Bugs and Fixes\n- Existing detailed bug note")
    expect(afterConcurrent).toContain("## Bugs\n")
    expect(afterConcurrent).toContain("- Concise bug A")
    expect(afterConcurrent).toContain("- Concise bug B")
    expect(afterConcurrent).toContain("- Concise bug C")

    // Multi-byte UTF-8 CJK truncation stays strictly within the 25 KiB byte budget.
    const memoryFile = path.join(project.path, ".opencorvus", "MEMORY.md")
    const cjkLine = "中文测试记忆条目".repeat(100)
    await writeFile(memoryFile, `${cjkLine}\n`.repeat(12), "utf8")
    const bounded = await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)
    expect(bounded).toBeDefined()
    expect(bounded).toContain("[Truncated to first 200 lines / 25600 bytes; read .opencorvus/MEMORY.md for full notes.]")
    const bodyOnly = bounded!
      .replace(/^## Workspace \.opencorvus\/MEMORY\.md\n\n/, "")
      .split("\n\n[Truncated to first")[0]!
    expect(Buffer.byteLength(bodyOnly, "utf8")).toBeLessThanOrEqual(25 * 1024)
    expect(bodyOnly.includes("\uFFFD")).toBe(false)
  })

  test("SessionRewind.rewindAndFork reverts workspace files and forks a clean conversation at targetMessageID", async () => {
    const gitRepo = await mkdtemp(path.join(os.tmpdir(), "oc-rewind-fork-"))
    try {
      execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@opencorvus.invalid"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenCorvus Test"], { cwd: gitRepo, stdio: "ignore" })
      const file = path.join(gitRepo, "app.txt")
      await writeFile(file, "v1\n", "utf8")
      execFileSync("git", ["add", "app.txt"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "init"], { cwd: gitRepo, stdio: "ignore" })

      await Instance.provide({
        directory: gitRepo,
        fn: async () => {
          const baseHash = await Snapshot.trackRequired()
          await writeFile(file, "v2\n", "utf8")
          const patch = await Snapshot.patch(baseHash)

          const session = await Session.create({ kind: "assistant", title: "Rewind+Fork" })
          const m1 = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "test" },
            time: { created: 100 },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: m1.id,
            type: "text",
            text: "Start clean",
          })
          const m2 = await Session.updateMessage({
            id: Identifier.ascending("message"),
            parentID: m1.id,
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
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: m2.id,
            type: "patch",
            hash: patch.hash,
            files: patch.files,
          })
          await Session.updateMessage({ ...m2, time: { created: 200, completed: 210 } })

          const result = await SessionRewind.rewindAndFork({
            sessionID: session.id,
            targetMessageID: m1.id,
            applyFiles: true,
            forkConversation: true,
          })
          expect(result.filesReverted).toBe(true)
          expect(result.patchCount).toBe(1)
          expect(await readFile(file, "utf8")).toBe("v1\n")
          expect(result.forkedSession?.id).toBeDefined()
          expect(result.forkedSession?.id === session.id).toBe(false)
        },
      })
    } finally {
      await Instance.disposeAll()
      await rm(gitRepo, { recursive: true, force: true })
    }
  })

  test("SessionRewind.ResultSchema validates combined rewindAndFork output cleanly", () => {
    const parsed = SessionRewind.ResultSchema.parse({
      sessionID: "ses_demo",
      targetMessageID: "msg_1",
      messagesAfterTarget: 2,
      patchCount: 1,
      affectedFiles: ["src/index.ts"],
      filesReverted: true,
    })
    expect(parsed.filesReverted).toBe(true)
    expect(parsed.affectedFiles).toEqual(["src/index.ts"])
  })

  test("PersistentShellRegistry.disposeSession cleans up active persistent shells cleanly", async () => {
    await using project = await memoryProject("shell-clear")
    const res = await PersistentShellRegistry.execute({
      sessionID: "ses_cleanup_1",
      shellID: "default",
      command: "export DEMO_FLAG=on; printf '%s' \"$DEMO_FLAG\"",
      timeoutMs: 10_000,
      abort: new AbortController().signal,
      spawnInput: {
        shell: Shell.acceptable(),
        cwd: project.path,
        env: process.env,
        spawn: (opts) => ProcessSupervisor.spawnHostShell(opts),
      },
    })
    expect(res.stdout).toBe("on")
    expect(PersistentShellRegistry.list("ses_cleanup_1").map((item) => item.shellID)).toEqual(["default"])
    await PersistentShellRegistry.disposeSession("ses_cleanup_1", "test cleanup")
    expect(PersistentShellRegistry.list("ses_cleanup_1")).toEqual([])
  })
})
