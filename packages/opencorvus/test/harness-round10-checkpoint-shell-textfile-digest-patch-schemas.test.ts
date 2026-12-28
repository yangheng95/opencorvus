import { finished } from "node:stream/promises"
import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PassThrough } from "node:stream"
import { Instance } from "@/project/instance"
import { Global } from "@/global"
import { Session } from "@/session"
import { SessionRewind } from "@/session/rewind"
import { Identifier } from "@/id/id"
import { FileTime } from "@/file/time"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { AttachmentStore } from "@/storage/attachment-store"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry, type PersistentShellSpawnInput } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { readTextFilePage, readTextFilePageContent } from "@/tool/text-file"
import { canonicalDigestSource, canonicalWireSha256 } from "@/util/canonical-digest"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { MAX_INLINE_DIFF_CHARS } from "@/tool/text-change"
import { WriteTool } from "@/tool/write"
import { EditTool } from "@/tool/edit"
import { applyManagedSubagent, createSubagentWorktree, removeSubagentWorktree } from "@/session/subagent-worktree"
import { WebFetchTool } from "@/tool/webfetch"
import { TodoTool } from "@/tool/todo"
import { Tool } from "@/tool/tool"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

function toolContext(sessionID: string, tools: string[]): Tool.Context {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("call"),
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionAuthority: { kind: "conversation", directory: Instance.directory, projectID: Instance.project.id, sessionID },
    executionSurface: Tool.executionSurface(tools, []),
  }
}

function createFakePersistentShellSpawn(events: string[]): PersistentShellSpawnInput["spawn"] {
  let seq = 0
  return async (options) => {
    const id = ++seq
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let resolveExit!: (code: number) => void
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve
    })
    let lineBuf = ""
    let awaitingToken: string | null = null
    let remainingLines = 0
    const bodyLines: string[] = []
    stdin.on("data", (chunk: Buffer) => {
      lineBuf += chunk.toString("utf8")
      let idx = lineBuf.indexOf("\n")
      while (idx !== -1) {
        const line = lineBuf.slice(0, idx)
        lineBuf = lineBuf.slice(idx + 1)
        if (awaitingToken === null) {
          const match = /^__OC_BEGIN__ ([A-Za-z0-9]+) (\d+)$/.exec(line)
          if (match) {
            awaitingToken = match[1]!
            remainingLines = Number.parseInt(match[2]!, 10)
            bodyLines.length = 0
          }
        } else {
          bodyLines.push(line)
          remainingLines -= 1
          if (remainingLines === 0) {
            const tok = awaitingToken
            const cmd = bodyLines.join("\n")
            awaitingToken = null
            if (cmd === "EMIT_LARGE_700K") {
              const unit = "0123456789abcdef\n"
              for (let i = 0; i < 45; i++) {
                stdout.write(unit.repeat(1024))
              }
            } else {
              stdout.write(`ok:${id}:${cmd}\n`)
            }
            stdout.write(`\n__OC_OUT_${tok}__:0:${options.cwd}\0`)
            stderr.write(`\n__OC_ERR_${tok}__\n`)
          }
        }
        idx = lineBuf.indexOf("\n")
      }
    })
    let terminated = false
    const outputSettled = Promise.all([finished(stdout), finished(stderr)]).then(() => undefined)
    const terminate = async () => {
      if (terminated) return
      terminated = true
      events.push(`terminated:${id}`)
      stdout.end()
      stderr.end()
      stdin.end()
      resolveExit(0)
    }
    return {
      pid: 90_000 + id,
      stdin, stdout, stderr, exited, outputSettled,
      terminalFact: exited.then(exitCode => ({ exitCode, signal: null })),
      settled: Promise.all([exited, outputSettled]).then(() => undefined),
      terminate, dispose: terminate,
      unref() {},
    } satisfies ProcessSupervisor.Handle
  }
}

describe("Harness Round 10: Atomic Checkpoints, Bounded Shell Registries, Streaming Text-File/Digest, Bounded ApplyPatch & Slimmed Tool Prompts", () => {
  test("R10-1: FileCheckpoints.revert refreshes FileTime for immediate re-write, forgets unlinked files, and reports skipped >10MiB entries", async () => {
    await using project = await memoryProject("round10-checkpoint-revert-filetime")
    const existingFile = path.join(project.path, "existing.txt")
    const createdFile = path.join(project.path, "created.txt")
    const giantFile = path.join(project.path, "giant.bin")
    await fs.writeFile(existingFile, "v1-before\n", "utf8")
    await fs.writeFile(giantFile, "giant-after\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 10 Checkpoint Revert" })
        try {
          await fs.writeFile(existingFile, "v2-mutated\n", "utf8")
          await fs.writeFile(createdFile, "new-file\n", "utf8")
          FileTime.read(session.id, existingFile, Buffer.from("v2-mutated\n", "utf8"))
          FileTime.read(session.id, createdFile, Buffer.from("new-file\n", "utf8"))

          const record = await FileCheckpoints.record({
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            tool: "edit",
            files: [
              {
                filePath: existingFile,
                existedBefore: true,
                beforeBytes: Buffer.from("v1-before\n", "utf8"),
                afterBytes: Buffer.from("v2-mutated\n", "utf8"),
              },
              {
                filePath: createdFile,
                existedBefore: false,
                afterBytes: Buffer.from("new-file\n", "utf8"),
              },
              {
                // Simulates >10 MiB prior file whose blob exceeded MAX_SINGLE_FILE_BYTES
                filePath: giantFile,
                existedBefore: true,
                beforeBytes: Buffer.alloc(10 * 1024 * 1024 + 8, 65),
              },
            ],
          })
          expect(record).toBeDefined()

          const reverted = await FileCheckpoints.revert(session.id, [record!])
          expect(reverted.revertedFiles).toEqual([path.resolve(createdFile), path.resolve(existingFile)].sort())
          expect(reverted.skippedFiles).toEqual([path.resolve(giantFile)])
          expect(await fs.readFile(existingFile, "utf8")).toBe("v1-before\n")
          expect(await fs.stat(createdFile).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
          expect(() => FileTime.assert(session.id, createdFile, Buffer.from("new-file\n"))).toThrow("You must read file")

          // Because FileCheckpoints.revert refreshed FileTime.read(v1-before), an immediate WriteTool call succeeds.
          const writer = await WriteTool.init()
          const written = await writer.execute(
            { filePath: existingFile, content: "v3-after-rewind\n" },
            toolContext(session.id, ["write"]),
          )
          expect(written.output).toContain("Wrote file successfully.")
          expect(await fs.readFile(existingFile, "utf8")).toBe("v3-after-rewind\n")
        } finally {
          await FileCheckpoints.clearSession(session.id)
        }
      },
    })
  }, 20_000)

  test("a queued rewind lets the current writer finish its checkpoint and preserves its newer revision", async () => {
    await using project = await memoryProject("checkpoint-order")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Queued rewind" })
      const filePath = path.join(project.path, "notes.txt")
      const save = (before: string, after: string) => FileCheckpoints.record({
        sessionID, messageID: Identifier.ascending("message"), tool: "edit",
        files: [{ filePath, existedBefore: true, beforeBytes: Buffer.from(before), afterBytes: Buffer.from(after) }],
      })
      try {
        await fs.writeFile(filePath, "v1")
        const first = await save("v0", "v1")
        let rewind!: ReturnType<typeof FileCheckpoints.revert>
        await FileTime.withLock(filePath, async () => {
          await fs.writeFile(filePath, "v2")
          FileTime.read(sessionID, filePath, Buffer.from("v2"))
          rewind = FileCheckpoints.revert(sessionID, [first!])
          await Promise.resolve()
          expect(await save("v1", "v2")).toMatchObject({ sessionID, tool: "edit" })
        })
        expect(await rewind).toEqual({ revertedFiles: [], skippedFiles: [filePath] })
        expect(await fs.readFile(filePath, "utf8")).toBe("v2")
        FileTime.assert(sessionID, filePath, Buffer.from("v2"))
        const all = await FileCheckpoints.list(sessionID)
        expect(await FileCheckpoints.revert(sessionID, all)).toEqual({ revertedFiles: [filePath], skippedFiles: [] })
        expect(await fs.readFile(filePath, "utf8")).toBe("v0")
        FileTime.assert(sessionID, filePath, Buffer.from("v0"))
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 30_000)

  test("rewind reports external replacements of edited, created and deleted files as skipped", async () => {
    await using project = await memoryProject("checkpoint-drift")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "External changes" })
      const message = (created: number) => Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
        agent: "coding", model: { providerID: "test", modelID: "rewind" }, time: { created },
      })
      const target = await message(1), work = await message(2)
      const paths = ["edited", "created", "deleted", "interrupted"].map(name => path.join(project.path, name))
      const [edited, created, deleted, interrupted] = paths
      const beforeBytes = Buffer.from("before"), afterBytes = Buffer.from("inside")
      const record = { sessionID, messageID: work.id, tool: "apply_patch" }
      try {
        await FileCheckpoints.record({ ...record, files: [
          { filePath: edited!, existedBefore: true, beforeBytes, afterBytes },
          { filePath: created!, existedBefore: false, afterBytes },
          { filePath: deleted!, existedBefore: true, beforeBytes },
          { filePath: interrupted!, existedBefore: true, beforeBytes, afterBytes },
        ] })
        await FileCheckpoints.record({ ...record, files: [
          { filePath: interrupted!, existedBefore: true, beforeBytes: Buffer.from("other"), afterBytes: Buffer.from("latest") },
        ] })
        for (const file of paths) await fs.writeFile(file, file === interrupted ? "latest" : "edited")
        const rewind = async () => {
          const { previewToken } = await SessionRewind.preview(sessionID, target.id)
          return SessionRewind.rewindAndFork({ sessionID, targetMessageID: target.id, applyFiles: true, expectedPreviewToken: previewToken })
        }
        const result = await rewind()
        expect(result).toMatchObject({
          filesReverted: false,
          checkpointCount: 2,
          skippedFiles: ["created", "deleted", "edited", "interrupted"],
        })
        expect(await Promise.all(paths.map(file => fs.readFile(file, "utf8")))).toEqual(["edited", "edited", "edited", "latest"])
        await fs.unlink(deleted!)
        expect(await rewind()).toMatchObject({
          filesReverted: true,
          skippedFiles: ["created", "edited", "interrupted"],
        })
        expect(await fs.readFile(deleted!, "utf8")).toBe("before")
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 30_000)

  test("checkpoint manifests retain malformed evidence and reject records from another session", async () => {
    await using project = await memoryProject("checkpoint-manifest")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Manifest" })
      const target = path.join(Global.Path.data, "checkpoints", sessionID, "manifest.json")
      const save = () => FileCheckpoints.record({
        sessionID, messageID: Identifier.ascending("message"), tool: "write",
        files: [{ filePath: path.join(project.path, "journal"), existedBefore: false, afterBytes: Buffer.from("new") }],
      })
      try {
        const record = (await save())!
        const correct = await fs.readFile(target, "utf8")
        const foreign = { ...record, sessionID: Identifier.ascending("session") }
        const invalid = { ...record, files: [{ ...record.files[0]!, afterHash: "truncated" }] }
        const integrityError = { name: "FileCheckpointIntegrityError" }
        for (const contents of ["{", "{}", JSON.stringify([foreign]), JSON.stringify([invalid])]) {
          await fs.writeFile(target, contents)
          await expect(FileCheckpoints.list(sessionID)).rejects.toMatchObject(integrityError)
          await expect(save()).rejects.toMatchObject(integrityError)
          expect(await fs.readFile(target, "utf8")).toBe(contents)
        }
        await expect(FileCheckpoints.revert(sessionID, [foreign])).rejects.toMatchObject(integrityError)
        await fs.writeFile(target, correct)
        const next = await save()
        if (!next) throw new Error("Expected the second file checkpoint after correcting the file")
        expect(await FileCheckpoints.list(sessionID)).toEqual([record, next])
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 30_000)

  test("reverting a damaged backup preserves both targets until verified bytes are republished", async () => {
    await using project = await memoryProject("checkpoint-damaged")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Backup repair" })
      const files = ["a", "b"].map(name => ({
        filePath: path.join(project.path, name + ".txt"), existedBefore: true,
        beforeBytes: Buffer.from(name + "0"), afterBytes: Buffer.from(name + "1"),
      }))
      const save = () => FileCheckpoints.record({ sessionID, messageID: Identifier.ascending("message"), tool: "edit", files })
      const bodies = () => Promise.all(files.map(file => fs.readFile(file.filePath, "utf8")))
      try {
        for (const file of files) {
          await fs.writeFile(file.filePath, file.afterBytes)
          FileTime.read(sessionID, file.filePath, file.afterBytes)
        }
        const saved = (await save())!
        const blob = path.join(Global.Path.data, "checkpoints", sessionID, "blobs", saved.files[1]!.beforeHash!)
        await fs.writeFile(blob, "xx")
        await expect(FileCheckpoints.revert(sessionID, [saved])).rejects.toMatchObject({ name: "FileCheckpointIntegrityError" })
        expect(await bodies()).toEqual(["a1", "b1"])
        for (const file of files) FileTime.assert(sessionID, file.filePath, file.afterBytes)
        await save()
        expect(await fs.readFile(blob, "utf8")).toBe("b0")
        expect(await FileCheckpoints.revert(sessionID, [saved])).toEqual({
          revertedFiles: files.map(file => file.filePath), skippedFiles: [],
        })
        expect(await bodies()).toEqual(["a0", "b0"])
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 30_000)

  test("saved changes keep their successful tool result and explain an unavailable rewind checkpoint", async () => {
    await using project = await memoryProject("checkpoint-feedback")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Checkpoint warning" })
      const manifest = path.join(Global.Path.data, "checkpoints", sessionID, "manifest.json")
      await fs.mkdir(path.dirname(manifest), { recursive: true })
      await fs.writeFile(manifest, "{")
      const filePath = path.join(project.path, "notes.txt")
      const ctx = () => toolContext(sessionID, ["write", "edit", "apply_patch"])
      const writer = await WriteTool.init(), editor = await EditTool.init(), patcher = await ApplyPatchTool.init()
      try {
        const result = await writer.execute({ filePath, content: "original\n" }, ctx())
        expect(result.output).toBe("Wrote file successfully.\n\nRewind checkpoint unavailable. The session checkpoint history failed validation.")
        const edit = await editor.execute({ filePath, oldString: "original", newString: "second" }, ctx())
        const create = await editor.execute({ filePath: path.join(project.path, "new.txt"), oldString: "", newString: "new" }, ctx())
        const patch = await patcher.execute({ patchText: [
          "*** Begin Patch", "*** Update File: notes.txt", "@@", "-second", "+third", "*** End Patch",
        ].join("\n") }, ctx())
        for (const step of [edit, create, patch]) expect(step.output).toContain("Rewind checkpoint unavailable.")
        expect(await fs.readFile(filePath, "utf8")).toBe("third\n")
        expect(await fs.readFile(manifest, "utf8")).toBe("{")
        await FileCheckpoints.clearSession(sessionID)
        expect((await writer.execute({ filePath, content: "fourth\n" }, ctx())).output).toBe("Wrote file successfully.")
        expect((await FileCheckpoints.list(sessionID)).map(record => record.tool)).toEqual(["write"])
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 30_000)

  test("a file larger than the checkpoint budget is saved with an explicit recovery warning", async () => {
    await using project = await memoryProject("checkpoint-size-warning")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Large attachment" })
      try {
        const bytes = Buffer.alloc(FileCheckpoints.MAX_SINGLE_FILE_BYTES + 1, 0x5a)
        const source = await AttachmentStore.write(Instance.project.id, bytes, "application/octet-stream", "large.bin")
        const filePath = path.join(project.path, "large.bin")
        const prior = Buffer.from("original")
        const original = await AttachmentStore.write(Instance.project.id, prior, "application/octet-stream", "prior.bin")
        await fs.writeFile(filePath, prior)
        const writer = await WriteTool.init()
        const result = await writer.execute(
          { filePath, attachmentUrl: source.url, expectedAttachmentUrl: original.url },
          toolContext(sessionID, ["write"]),
        )
        expect(result.output).toBe("Wrote attachment file successfully.\n\nRewind checkpoint incomplete. Some changed files could not be backed up.")
        expect((await fs.readFile(filePath)).equals(bytes)).toBe(true)
        const saved = await FileCheckpoints.list(sessionID)
        expect((await FileCheckpoints.revert(sessionID, saved)).skippedFiles).toEqual([filePath])
        await fs.unlink(filePath)
        expect(await FileCheckpoints.revert(sessionID, await FileCheckpoints.list(sessionID))).toEqual({
          revertedFiles: [], skippedFiles: [filePath],
        })
        await expect(fs.stat(filePath)).rejects.toMatchObject({ code: "ENOENT" })
      } finally {
        await FileCheckpoints.clearSession(sessionID)
      }
    } })
  }, 30_000)

  test("an applied worktree reports checkpoint damage while retaining the parent message revision", async () => {
    await using project = await memoryProject("checkpoint-applied-worktree")
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Parent" })
      const wt = await createSubagentWorktree(project.path)
      try {
        const child = await Session.create({
          kind: "assistant", parentID: parent.id, title: "Worker",
          metadata: { delegation: {
            kind: "session-local", worktreeIsolation: true, worktreeState: "active",
            worktreeDirectory: wt.worktreeDir, baseWorktree: wt.baseWorktree, baseHead: wt.baseHead,
            worktreeBaselineDigests: wt.baselineDigests, worktreeParentBaselineDigests: wt.parentBaselineDigests,
          } },
        })
        const msg = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: parent.id, role: "user", author: "user",
          agent: "coding", model: { providerID: "test", modelID: "apply" }, time: { created: 1 },
        })
        const manifest = path.join(Global.Path.data, "checkpoints", parent.id, "manifest.json")
        await fs.mkdir(path.dirname(manifest), { recursive: true })
        await fs.writeFile(manifest, "{")
        await fs.writeFile(path.join(wt.worktreeDir, "deliver.txt"), "saved")
        const result = await applyManagedSubagent({
          parentSessionID: parent.id, sessionID: child.id, messageID: msg.id, cleanup: false, signal: new AbortController().signal,
        })
        expect(result).toMatchObject({
          applied: true, applied_files: ["deliver.txt"], worktree_path: wt.worktreeDir,
          checkpoint_warning: "Rewind checkpoint unavailable. The session checkpoint history failed validation.",
        })
        const file = path.join(project.path, "deliver.txt")
        expect(await fs.readFile(file, "utf8")).toBe("saved")
        const fork = await Session.fork({ sessionID: parent.id, throughMessageID: msg.id })
        FileTime.assert(fork.id, file, Buffer.from("saved"))
      } finally {
        await FileCheckpoints.clearSession(parent.id)
        await removeSubagentWorktree(project.path, wt.worktreeDir)
      }
    } })
  }, 60_000)

  test("R10-2: BackgroundProcessRegistry enforces global MAX_TOTAL_ENTRIES and preserves exact ring-buffer bytes, cursors & surrogate pairs", async () => {
    await using project = await memoryProject("round10-bg-registry-ring-cap")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        try {
          // 1. Register MAX_TOTAL_ENTRIES + 12 settled processes across distinct sessions.
          const total = BackgroundProcessRegistry.MAX_TOTAL_ENTRIES + 12
          for (let i = 0; i < total; i++) {
            const handle = BackgroundProcessRegistry.register({
              id: `bg_r10_${i}`,
              sessionID: `ses_r10_bg_${i}`,
              pid: 40_000 + i,
              command: `echo ${i}`,
              description: `bg ${i}`,
              cwd: project.path,
              stop: async () => 0,
            })
            handle.append(`line-${i}\n`)
            handle.markExited(0)
          }
          const kept = Array.from({ length: total }, (_, i) => BackgroundProcessRegistry.list(`ses_r10_bg_${i}`))
            .flat().map(item => item.id)
          expect(kept).toEqual(Array.from({ length: BackgroundProcessRegistry.MAX_TOTAL_ENTRIES }, (_, i) => `bg_r10_${i + 12}`))

          // 2. Chunked ring buffer handles >512 KiB multi-chunk UTF-8 + emoji without splitting surrogate pairs.
          const sessionID = "ses_r10_ring"
          const stream = BackgroundProcessRegistry.register({
            id: "bg_r10_ring",
            sessionID,
            pid: 50_001,
            command: "stream",
            description: "ring test",
            cwd: project.path,
            stop: async () => 0,
          })
          const chunk = "A".repeat(4_094) + "😀" // 4096 UTF-16 code units, 4098 UTF-8 bytes
          const chunkCount = 150 // 614,400 chars > 524,288 MAX_RETAINED_CHARS
          for (let i = 0; i < chunkCount; i++) {
            stream.append(chunk)
          }
          const page1 = await BackgroundProcessRegistry.readOutput({
            sessionID,
            processID: "bg_r10_ring",
            cursor: 0,
            maxChars: 4_095,
          })
          expect(page1).toBeDefined()
          expect(page1!.truncated).toBe(true)
          expect(page1!.hasMore).toBe(true)
          expect(page1!.snapshot.retainedBytes).toBeGreaterThan(500_000)
          expect(page1!.snapshot.droppedBytes).toBeGreaterThan(80_000)
          expect(page1!.snapshot.outputBytes).toBe(chunkCount * Buffer.byteLength(chunk, "utf8"))
          expect(page1!.output).toBe("A".repeat(4094))
          expect(page1!.nextCursor).toBe((chunkCount - 128) * 4096 + 4094)

          const tail = await BackgroundProcessRegistry.stop({
            sessionID,
            processID: "bg_r10_ring",
            reason: "done",
          })
          expect(tail!.snapshot.status).toBe("stopped")
          expect(tail!.output.endsWith("😀")).toBe(true)
        } finally {
          await BackgroundProcessRegistry.disposeAll("r10 test cleanup")
        }
      },
    })
  }, 20_000)

  test("concurrent shell starts in different sessions reserve one registry slot each", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const limit = PersistentShellRegistry.MAX_TOTAL_SHELLS
      const spawn = createFakePersistentShellSpawn([])
      const start = (i: number) => PersistentShellRegistry.execute({
        sessionID: "ses_cold_" + i, shellID: "shared", command: "echo ready",
        timeoutMs: 5_000, abort: new AbortController().signal,
        spawnInput: { shell: "/bin/bash", cwd: project.path, env: process.env, spawn },
      }).then(result => result.exitCode, error => error.message)
      const results = await Promise.all(Array.from({ length: limit + 1 }, (_, i) => start(i)))
      expect(results).toEqual([...Array(limit).fill(0),
        `Persistent shell registry already has ${limit} active shells across sessions; wait for one to finish or reset an existing shell before opening 'shared'.`,
      ])
      expect(await start(limit)).toBe(0)
      expect(PersistentShellRegistry.list("ses_cold_" + limit)).toMatchObject([{ shellID: "shared", commandCount: 1 }])
    } })
  })

  test("R10-3: PersistentShellRegistry enforces global MAX_TOTAL_SHELLS cap, bounds >700KiB stdout via hysteresis, and stops the selected worker", async () => {
    await using project = await memoryProject("round10-persistent-shell-global-cap")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const events: string[] = []
        const fakeSpawn = createFakePersistentShellSpawn(events)
        const baseSpawn: PersistentShellSpawnInput = {
          shell: "/bin/bash",
          cwd: project.path,
          env: process.env,
          spawn: fakeSpawn,
        }
        try {
          // 1. Open MAX_TOTAL_SHELLS + 3 distinct sessions; oldest idle shells must be evicted globally.
          const total = PersistentShellRegistry.MAX_TOTAL_SHELLS + 3
          for (let i = 0; i < total; i++) {
            const res = await PersistentShellRegistry.execute({
              sessionID: `ses_r10_ps_${i}`,
              shellID: "default",
              command: `ping_${i}`,
              timeoutMs: 5_000,
              abort: new AbortController().signal,
              spawnInput: baseSpawn,
            })
            expect(res.exitCode).toBe(0)
            expect(res.stdout).toContain(`ping_${i}`)
          }
          expect(PersistentShellRegistry.list("ses_r10_ps_3")).toHaveLength(1)
          expect(PersistentShellRegistry.list(`ses_r10_ps_${total - 1}`)).toHaveLength(1)
          expect(events).toEqual(["terminated:1", "terminated:2", "terminated:3"])

          // 2. >700 KiB stdout is trimmed cleanly back within the 512 KiB retained cap with truncation header.
          const large = await PersistentShellRegistry.execute({
            sessionID: "ses_r10_ps_large",
            shellID: "large",
            command: "EMIT_LARGE_700K",
            timeoutMs: 5_000,
            abort: new AbortController().signal,
            spawnInput: baseSpawn,
          })
          expect(large.exitCode).toBe(0)
          expect(large.stdout).toContain("bytes truncated from earlier persistent shell stdout")
          expect(large.stdout.length).toBeLessThan(512 * 1024 + 256)

          // A stop queued behind a replacement still belongs to the worker it observed.
          const [replacement, stopped] = await Promise.all([
            PersistentShellRegistry.execute({
              sessionID: "ses_r10_ps_large", shellID: "large", reset: true, command: "replacement",
              timeoutMs: 5_000, abort: new AbortController().signal, spawnInput: baseSpawn,
            }),
            PersistentShellRegistry.stop("ses_r10_ps_large", "large"),
          ])
          expect(stopped).toBe("large")
          expect(events.at(-1)).toBe(`terminated:${total + 1}`)
          expect(replacement.stdout).toContain(`ok:${total + 2}:replacement`)
          expect(PersistentShellRegistry.list("ses_r10_ps_large")).toMatchObject([
            { shellID: "large", pid: 90_000 + total + 2, commandCount: 1 },
          ])
          const last = await PersistentShellRegistry.writeInput({
            sessionID: "ses_r10_ps_large", shellID: "large", data: "final", eof: true,
          })
          expect(last?.output.trim()).toBe(`ok:${total + 2}:final`)
          await PersistentShellRegistry.execute({
            sessionID: "ses_r10_capacity", shellID: "fresh", command: "ping",
            timeoutMs: 5_000, abort: new AbortController().signal, spawnInput: baseSpawn,
          })
          expect(PersistentShellRegistry.list("ses_r10_ps_4")).toMatchObject([{ pid: 90_005, commandCount: 1 }])
          expect(events.at(-1)).toBe(`terminated:${total + 2}`)
        } finally {
          await PersistentShellRegistry.disposeAll("r10 test cleanup")
        }
      },
    })
  }, 20_000)

  test("R10-4: readTextFilePage honors AbortSignal and matches readTextFilePageContent across CRLF/CR/LF and offset pagination", async () => {
    await using project = await memoryProject("round10-textfile-abort-scanner")
    const mixedFile = path.join(project.path, "mixed.txt")
    const content = ["first\r\n", "second\r", "third\n", "fourth😀tail\r\n", "fifth"].join("")
    await fs.writeFile(mixedFile, content, "utf8")

    const preAborted = new AbortController()
    preAborted.abort(new Error("caller cancelled"))
    await expect(readTextFilePage(mixedFile, { signal: preAborted.signal })).rejects.toThrow("caller cancelled")

    for (const opts of [
      {},
      { offset: 1, limit: 2 },
      { offset: 3, limit: 2 },
      { offset: 4, column: 7 },
      { offset: 5, limit: 1 },
    ]) {
      const streamed = await readTextFilePage(mixedFile, opts)
      const inMemory = readTextFilePageContent(content, opts, mixedFile)
      expect(streamed).toEqual(inMemory)
    }
  })

  test("R10-5: canonicalWireSha256 matches canonicalDigestSource(JSON.parse(JSON.stringify)) bit-for-bit across wire edge cases", () => {
    const cases: unknown[] = [
      [undefined, "write", { b: 1, a: 2, omitted: undefined, fn: () => 1, nested: { z: true, y: null, x: [1, undefined, Number.NaN, Number.POSITIVE_INFINITY] } }, undefined],
      { date: new Date("2026-12-14T00:00:00.000Z"), boxed: [new Number(42), new String("hi"), new Boolean(false)] },
      ["msg_1", "apply_patch", { patchText: "x".repeat(300_000), meta: { k2: "v2", k1: "v1" } }, "progress_1"],
    ]
    for (const sample of cases) {
      const expected = canonicalDigestSource("repeat-tool-call", JSON.parse(JSON.stringify(sample))).sha256
      expect(canonicalWireSha256("repeat-tool-call", sample)).toBe(expected)
    }

    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => canonicalWireSha256("repeat-tool-call", circular)).toThrow(TypeError)
  })

  test("R10-6 & R10-7: ApplyPatchTool bounds large inline diffs/metadata and slimmed tool descriptions retain core contracts", async () => {
    await using project = await memoryProject("round10-patch-bounds-and-schemas")
    const largeFile = path.join(project.path, "large.txt")
    const prefixLines = Math.ceil((MAX_INLINE_DIFF_CHARS + 2048) / 17)
    const initialBody = `${"0123456789abcdef\n".repeat(prefixLines)}TAIL_LINE\n`
    await fs.writeFile(largeFile, initialBody, "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 10 Patch & Schemas" })
        FileTime.read(session.id, largeFile, Buffer.from(initialBody, "utf8"))

        const applyPatch = await ApplyPatchTool.init()
        const patchText = [
          "*** Begin Patch",
          "*** Update File: large.txt",
          "@@",
          "-TAIL_LINE",
          "+TAIL_LINE_UPDATED",
          "*** End Patch",
        ].join("\n")

        const res = await applyPatch.execute({ patchText }, toolContext(session.id, ["apply_patch"]))
        expect(await fs.readFile(largeFile, "utf8")).toContain("TAIL_LINE_UPDATED")
        expect(res.metadata.files).toHaveLength(1)
        expect(res.metadata.files[0]!.diff).toContain("Inline diff omitted for large file")
        expect(res.metadata.files[0]).toMatchObject({
          additions: 1, deletions: 1,
          excerpt: { firstLine: prefixLines + 1, before: "TAIL_LINE\n", after: "TAIL_LINE_UPDATED\n" },
        })

        const checkpoints = await FileCheckpoints.list(session.id)
        expect(checkpoints.length).toBeGreaterThanOrEqual(1)

        const [webfetch, write, todo] = await Promise.all([WebFetchTool.init(), WriteTool.init(), TodoTool.init()])
        expect(webfetch.description.length).toBeLessThan(500)
        expect(webfetch.description).toContain("markdown")
        expect(write.description.length).toBeLessThan(650)
        expect(write.description).toContain("attachmentUrl")
        expect(write.description).toContain("INVALID_TEXT_ENCODING")
        expect(applyPatch.description.length).toBeLessThan(650)
        expect(applyPatch.description).toContain("*** Begin Patch")
        expect(todo.description.length).toBeLessThan(450)
        expect(todo.description).toContain('action: "write"')
        await FileCheckpoints.clearSession(session.id)
      },
    })
  }, 20_000)
})
