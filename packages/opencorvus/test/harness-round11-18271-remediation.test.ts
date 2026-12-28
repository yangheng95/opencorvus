import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Auth } from "@/auth"
import { ChannelIngressInput } from "@/channel/ingress/schema"
import { deduplicatePlugins, getPluginName } from "@/config/plugins"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Format } from "@/format"
import { Global } from "@/global"
import { DeclarativeHooks } from "@/hooks"
import { Identifier } from "@/id/id"
import { DiagnosticStatusSchema, LspClient } from "@/lsp/client"
import { McpRuntimeNameCollisionError, type McpConnection } from "@/mcp/contracts"
import { commitConnectionCapabilityInventory, emptyInventory } from "@/mcp/inventory"
import { Instance } from "@/project/instance"
import { AuthRoutes } from "@/server/routes/auth"
import { ChannelRoutes } from "@/server/routes/channel"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Snapshot } from "@/snapshot"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { BashTool } from "@/tool/bash"
import { EditTool } from "@/tool/edit"
import { fileMutations } from "@/tool/file-mutations"
import { GlobTool } from "@/tool/glob"
import { SearchCodeTool } from "@/tool/grep"
import { Tool } from "@/tool/tool"
import { WebFetchParameters } from "@/tool/webfetch"
import { AgentTrace } from "@/trace"
import { UsageStats } from "@/usage"
import { hostGit } from "@/util/git"
import { Worktree } from "@/worktree"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

async function git(cwd: string, args: string[]) {
  const result = await hostGit(args, { cwd, timeoutProfile: "fast" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`)
  }
  return result.stdout.toString()
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 11 (18271) Slice AK positive contracts", () => {
  test("AK-01: deduplicatePlugins normalizes Windows file URL casing and preserves last-entry-wins", () => {
    const lower = process.platform === "win32" ? "file:///C:/ak/twice.ts" : "file:///tmp/ak/twice.ts"
    const upper = process.platform === "win32" ? "file:///c:/ak/TWICE.ts" : "file:///tmp/ak/twice.ts"
    const encoded = process.platform === "win32" ? "file:///C:/ak/my%20plugin.ts" : "file:///tmp/ak/my%20plugin.ts"
    expect(getPluginName(encoded)).toBe("my plugin")
    if (process.platform === "win32") {
      expect(getPluginName(lower)).toBe("twice")
      expect(getPluginName(upper)).toBe("twice")
      expect(deduplicatePlugins([lower, upper])).toEqual([upper])
    } else {
      expect(deduplicatePlugins([lower, upper])).toEqual([upper])
    }
  })

  test("AK-02: DELETE /auth/:providerID removes stored padded keys without touching unpadded neighbors and rejects unsafe keys", async () => {
    await using project = await memoryProject("r11-ak02")
    const authFile = path.join(Global.Path.data, "auth.json")
    await fs.mkdir(path.dirname(authFile), { recursive: true })
    await fs.writeFile(
      authFile,
      JSON.stringify(
        {
          "ak-a": {
            generation: crypto.randomUUID(),
            info: { type: "api", key: "placeholder-ak-clean" },
          },
          " ak-a ": {
            generation: crypto.randomUUID(),
            info: { type: "api", key: "placeholder-ak-padded" },
          },
        },
        null,
        2,
      ),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = AuthRoutes()
        const delPadded = await app.request("/%20ak-a%20", { method: "DELETE" })
        expect(delPadded.status).toBe(200)
        expect(await delPadded.json()).toMatchObject({ ok: true })

        const snapshot = await Auth.snapshotWithIssues()
        expect(Object.keys(snapshot.credentials)).toEqual(["ak-a"])
        expect(snapshot.issues).toEqual([])

        const delUnsafe = await app.request("/__proto__", { method: "DELETE" })
        expect(delUnsafe.status).toBe(400)
      },
    })
  })

  test("AK-03: malformed declarative hook config projects diagnostics into observation outputs on zero-valid-entry path", async () => {
    await using project = await memoryProject("r11-ak03")
    const hooksFile = path.join(project.path, ".opencorvus", "hooks.json")
    await fs.mkdir(path.dirname(hooksFile), { recursive: true })
    await fs.writeFile(
      hooksFile,
      JSON.stringify({
        hooks: {
          Notification: [{ timeout_ms: 12 }],
          PostToolUse: [{ timeout_ms: 12 }],
        },
      }),
      "utf8",
    )

    const notifyOutput = { feedback: [] as string[] }
    const notifyResult = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "notification",
      projectDir: project.path,
      trustedProjects: [project.path],
      input: { message: "AK" },
      output: notifyOutput,
    })
    expect(notifyResult.feedback.length).toBe(1)
    expect(notifyOutput.feedback).toEqual(notifyResult.feedback)
    expect(notifyOutput.feedback[0]).toContain("Invalid or unreadable hook configuration")

    const postToolOutput = { output: "OK" }
    const postToolResult = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "tool.execute.after",
      projectDir: project.path,
      trustedProjects: [project.path],
      input: { tool: "read" },
      output: postToolOutput,
    })
    expect(postToolResult.feedback.length).toBe(1)
    expect(postToolOutput.output).toContain("OK")
    expect(postToolOutput.output).toContain("Invalid or unreadable hook configuration")
  })
})

describe("Round 11 (18271) Slice AL positive contracts", () => {
  test("AL-01: worktree removal guards ignored local files with WorktreeDirtyError until confirmed by exact digest", async () => {
    await using project = await memoryProject("r11-al01")
    await fs.writeFile(path.join(project.path, ".gitignore"), "*.ign\n", "utf8")
    await fs.writeFile(path.join(project.path, "base.txt"), "base\n", "utf8")
    await git(project.path, ["add", ".gitignore", "base.txt"])
    await git(project.path, ["commit", "-m", "seed"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await Worktree.create({ name: "ignored-guard" })
        const ignoredFile = path.join(created.directory, "notes.ign")
        await fs.writeFile(ignoredFile, "local notes", "utf8")

        let caught: unknown
        try {
          await Worktree.removeProjectWorktree({
            directory: created.directory,
            occurrenceID: created.occurrenceID,
          })
        } catch (error) {
          caught = error
        }
        expect(Worktree.WorktreeDirtyError.isInstance(caught)).toBe(true)
        const dirty = (caught as InstanceType<typeof Worktree.WorktreeDirtyError>).data
        expect(dirty.dirtyPaths).toContain("notes.ign")
        expect(await fs.readFile(ignoredFile, "utf8")).toBe("local notes")

        const removed = await Worktree.removeProjectWorktree({
          directory: created.directory,
          occurrenceID: created.occurrenceID,
          forceDirtyDigest: dirty.dirtyDigest,
        })
        expect(removed.receipt).toEqual({ ok: true, status: "removed" })
        await expect(fs.stat(created.directory)).rejects.toMatchObject({ code: "ENOENT" })
      },
    })
  })

  test("AL-02 & AL-04 & AL-08: snapshot tracks force-tracked ignored files, preserves diff trailing spaces, and blocks directory-to-file erasure of unsnapshotted children", async () => {
    await using project = await memoryProject("r11-al02-04-08")
    await fs.writeFile(path.join(project.path, ".gitignore"), "*.ign\n", "utf8")
    await fs.writeFile(path.join(project.path, "z"), "before\n", "utf8")
    await fs.writeFile(path.join(project.path, "trail.txt"), "old\n", "utf8")
    await fs.writeFile(path.join(project.path, "tracked.ign"), "original\n", "utf8")
    await git(project.path, ["add", ".gitignore", "z", "trail.txt"])
    await git(project.path, ["add", "-f", "tracked.ign"])
    await git(project.path, ["commit", "-m", "seed"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const snapA = await Snapshot.trackRequired()

        // AL-04: force-tracked ignored file is captured and restored while untracked ignored file stays excluded
        await fs.writeFile(path.join(project.path, "tracked.ign"), "changed\n", "utf8")
        await fs.writeFile(path.join(project.path, "untracked.ign"), "leave me alone\n", "utf8")
        const snapB = await Snapshot.trackRequired()
        const trackedPatch = await Snapshot.patch(snapA, snapB)
        expect(trackedPatch.files).toEqual(["tracked.ign"])
        await Snapshot.restore(snapA)
        expect(await fs.readFile(path.join(project.path, "tracked.ign"), "utf8")).toBe("original\n")
        expect(await fs.readFile(path.join(project.path, "untracked.ign"), "utf8")).toBe("leave me alone\n")

        // AL-08: Snapshot.diff preserves meaningful trailing spaces verbatim
        await fs.writeFile(path.join(project.path, "trail.txt"), "new  \n", "utf8")
        const rawDiff = await Snapshot.diff(snapA)
        expect(rawDiff).toContain("+new  \n")
        await Snapshot.restore(snapA)

        // AL-02: replacing file `z` with a directory containing ignored `z/notes.ign` blocks restore before mutation
        await fs.rm(path.join(project.path, "z"))
        await fs.mkdir(path.join(project.path, "z"))
        await fs.writeFile(path.join(project.path, "z", "notes.ign"), "private scratch notes\n", "utf8")
        let caught: unknown
        try {
          await Snapshot.restore(snapA)
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(Snapshot.SnapshotIntegrityError)
        expect(await fs.readFile(path.join(project.path, "z", "notes.ign"), "utf8")).toBe("private scratch notes\n")
      },
    })
  })

  test("AL-03: snapshot revert rolls back earlier unlinks when a later checkout fails under a Windows sharing lock", async () => {
    if (process.platform !== "win32") return
    await using project = await memoryProject("r11-al03")
    await fs.writeFile(path.join(project.path, "z"), "orig\n", "utf8")
    await git(project.path, ["add", "z"])
    await git(project.path, ["commit", "-m", "seed"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const snapA = await Snapshot.trackRequired()
        const aaaPath = path.join(project.path, "aaa")
        const zPath = path.join(project.path, "z")
        await fs.writeFile(aaaPath, "keep me until commit\n", "utf8")
        await fs.writeFile(zPath, "work in progress\n", "utf8")
        const snapB = await Snapshot.trackRequired()
        const p = await Snapshot.patch(snapA, snapB)
        expect(p.files.sort()).toEqual(["aaa", "z"])

        // Hold `z` open with FILE_SHARE_READ only so Git checkout fails to unlink `z` on Windows.
        const locker = Bun.spawn(
          [
            "pwsh",
            "-NoProfile",
            "-Command",
            `$fs = [System.IO.File]::Open(${JSON.stringify(zPath)}, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read); Write-Output 'LOCKED'; [Console]::In.ReadLine() | Out-Null; $fs.Dispose()`,
          ],
          { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
        )
        try {
          const reader = locker.stdout.getReader()
          const first = await reader.read()
          expect(Buffer.from(first.value ?? []).toString("utf8")).toContain("LOCKED")
          reader.releaseLock()

          let caught: unknown
          try {
            await Snapshot.revert([{ ...p, after: snapB }])
          } catch (error) {
            caught = error
          }
          expect(caught).toBeInstanceOf(Snapshot.SnapshotIntegrityError)
          // Both files must remain in their exact pre-revert state (zero half-revert).
          expect(await fs.readFile(aaaPath, "utf8")).toBe("keep me until commit\n")
          expect(await fs.readFile(zPath, "utf8")).toBe("work in progress\n")
        } finally {
          locker.stdin.write("unlock\n")
          await locker.stdin.end()
          await locker.exited
        }
      },
    })
  })

  test("AL-05: fileMutations.ensureParentDir rolls back newly created directories and apply_patch rejects file-vs-ancestor conflicts upfront", async () => {
    await using project = await memoryProject("r11-al05")
    const abort = new AbortController()
    const mutations = fileMutations(fs, { sessionID: "ses_al05", messageID: "msg_al05", abort: abort.signal })
    const nestedFile = path.join(project.path, "fresh-a", "fresh-b", "item.txt")
    await mutations.ensureParentDir(nestedFile)
    await mutations.create(nestedFile, Buffer.from("hello\n", "utf8"))
    let rollbackErr: unknown
    try {
      await mutations.rollback(new Error("simulated failure"))
    } catch (error) {
      rollbackErr = error
    }
    expect(rollbackErr).toBeInstanceOf(Error)
    await expect(fs.stat(path.join(project.path, "fresh-a"))).rejects.toMatchObject({ code: "ENOENT" })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const applyPatch = await ApplyPatchTool.init()
        const conflictPatch = [
          "*** Begin Patch",
          "*** Add File: nested-parent/child/first.txt",
          "+hello",
          "*** Add File: nested-parent",
          "+content",
          "*** End Patch",
        ].join("\n")
        const beforeEntries = (await fs.readdir(project.path)).sort()
        await expect(
          applyPatch.execute(
            { patchText: conflictPatch },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              agent: "build",
              abort: abort.signal,
              callID: Identifier.ascending("call"),
              extra: {},
              messages: [],
              metadata: () => {},
              executionAuthority: await resolveSessionExecutionAuthority({
                sessionID: session.id,
                projectID: Instance.project.id,
                expected: { kind: "conversation" },
              }),
              executionSurface: Tool.executionSurface(["apply_patch"], []),
            },
          ),
        ).rejects.toThrow(/path conflict/i)
        expect((await fs.readdir(project.path)).sort()).toEqual(beforeEntries)
      },
    })
  })

  test("AL-06 & AL-07: LSP client rejects malformed publishDiagnostics payloads and DiagnosticStatusSchema includes unversioned", async () => {
    expect(DiagnosticStatusSchema.safeParse("unversioned").success).toBe(true)
    expect(DiagnosticStatusSchema.safeParse("received").success).toBe(true)

    await using project = await memoryProject("r11-al06-07")
    const mockServer = path.join(project.path, "mock-lsp.cjs")
    await fs.writeFile(
      mockServer,
      `
const send = (obj) => {
  const body = Buffer.from(JSON.stringify(obj), "utf8")
  process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n")
  process.stdout.write(body)
}
let buf = Buffer.alloc(0)
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk])
  while (true) {
    const idx = buf.indexOf("\\r\\n\\r\\n")
    if (idx === -1) return
    const header = buf.subarray(0, idx).toString("ascii")
    const match = /content-length\\s*:\\s*(\\d+)/i.exec(header)
    if (!match) return
    const len = Number(match[1])
    if (buf.length < idx + 4 + len) return
    const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString("utf8"))
    buf = buf.subarray(idx + 4 + len)
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { textDocumentSync: 1 } } })
    } else if (msg.method === "textDocument/didOpen") {
      const uri = msg.params.textDocument.uri
      const text = msg.params.textDocument.text
      if (text === "badtype") {
        send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: 42 }] } })
      } else if (text === "noversion") {
        send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: "valid unversioned", severity: 1 }] } })
      }
    }
  }
})
      `.trim(),
      "utf8",
    )

    const client = new LspClient({
      id: "mock-al",
      command: [process.execPath, mockServer],
      cwd: project.path,
      requestTimeoutMs: 5_000,
    })
    try {
      const badFile = path.join(project.path, "bad.al")
      const unversionedFile = path.join(project.path, "good.al")
      await fs.writeFile(badFile, "badtype", "utf8")
      await fs.writeFile(unversionedFile, "noversion", "utf8")

      const badResult = await client.documentDiagnostics(badFile, "badtype", false, 150)
      expect(badResult.status).toBe("timeout")
      expect(badResult.diagnostics).toEqual([])

      const okResult = await client.documentDiagnostics(unversionedFile, "noversion", false, 2_000)
      expect(okResult.status).toBe("unversioned")
      expect(DiagnosticStatusSchema.safeParse(okResult.status).success).toBe(true)
      expect(okResult.diagnostics).toHaveLength(1)
      expect(okResult.diagnostics[0]!.message).toBe("valid unversioned")
    } finally {
      await client.dispose()
    }
  })

  test("AL-09 & AL-10: core tool parameter schemas reject empty/ambiguous modes and invalid bounds at parse boundary", async () => {
    await using project = await memoryProject("r11-al09-10")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const edit = await EditTool.init()
        const glob = await GlobTool.init()
        const bash = await BashTool.init()
        const grep = await SearchCodeTool.init()
        const applyPatch = await ApplyPatchTool.init()

        expect(edit.parameters.safeParse({ filePath: "a.txt" }).success).toBe(false)
        expect(
          edit.parameters.safeParse({
            filePath: "a.txt",
            oldString: "a",
            newString: "b",
            edits: [{ oldString: "a", newString: "c" }],
          }).success,
        ).toBe(false)
        expect(edit.parameters.safeParse({ filePath: "a.txt", oldString: "a", newString: "b" }).success).toBe(true)

        expect(glob.parameters.safeParse({}).success).toBe(false)
        expect(glob.parameters.safeParse({ pattern: "*.ts", patterns: ["**/*.ts"] }).success).toBe(false)
        expect(glob.parameters.safeParse({ pattern: "*.ts" }).success).toBe(true)

        expect(bash.parameters.safeParse({ command: "echo hi", description: "test", timeout: -1 }).success).toBe(false)
        expect(bash.parameters.safeParse({ command: "echo hi", description: "test", timeout: 0 }).success).toBe(false)
        expect(bash.parameters.safeParse({ command: "echo hi", description: "test", timeout: 1000 }).success).toBe(true)

        expect(grep.parameters.safeParse({ pattern: "" }).success).toBe(false)
        expect(grep.parameters.safeParse({ pattern: "hello" }).success).toBe(true)

        expect(applyPatch.parameters.safeParse({ patchText: "" }).success).toBe(false)
        expect(applyPatch.parameters.safeParse({ patchText: "*** Begin Patch\n*** End Patch" }).success).toBe(true)

        expect(WebFetchParameters.safeParse({ url: "not-a-valid-url" }).success).toBe(false)
        expect(WebFetchParameters.safeParse({ url: "https://example.com" }).success).toBe(true)
      },
    })
  })

  test("AL-11: Format.file renders displayFile instead of private candidate path in failure warnings", async () => {
    await using project = await memoryProject("r11-al11")
    const failFormatter = path.join(project.path, "fail-fmt.cjs")
    await fs.writeFile(failFormatter, "process.exit(7)\n", "utf8")
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({
        formatter: {
          failfmt: {
            command: [process.execPath, failFormatter, "$FILE"],
            extensions: [".fail"],
          },
        },
      }),
      "utf8",
    )
    const logicalFile = path.join(project.path, "red.fail")
    const scratchCandidate = path.join(project.path, ".oc-format-12345678.fail")
    await fs.writeFile(scratchCandidate, "abc\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const result = await Format.file(
          scratchCandidate,
          { kind: "host", cwd: project.path },
          { trigger: "explicit", displayFile: logicalFile },
        )
        expect(result).toEqual({
          failed: true,
          warning: `Formatter failfmt exited with code 7 for ${logicalFile}.`,
        })
      },
    })
  })
})

describe("Round 11 (18271) Slice AM positive contracts", () => {
  test("AM-01: commitConnectionCapabilityInventory rejects intra-server runtime-name collisions before publishing", () => {
    const fakeConnection = {
      key: "amPair",
      serverID: "amPair",
      catalogOwnerRef: "mcp-config",
      listChangeGeneration: 0,
      capabilitySnapshot: emptyInventory,
    } as unknown as McpConnection

    let caught: unknown
    try {
      commitConnectionCapabilityInventory(
        fakeConnection,
        { snapshot: emptyInventory, generation: 0 },
        {
          toolDefinitions: [
            { name: "report.list", inputSchema: { type: "object" } },
            { name: "report_list", inputSchema: { type: "object" } },
          ],
          promptDefinitions: [],
          resourceDefinitions: [],
        },
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(McpRuntimeNameCollisionError)
    expect(fakeConnection.capabilitySnapshot).toBe(emptyInventory)
  })

  test("AM-02: channel ingress rejects whitespace-only external identifiers with HTTP 400", async () => {
    expect(
      ChannelIngressInput.safeParse({
        platform: "slack",
        channel: " ",
        thread: "t1",
        text: "probe",
        request_id: "req-1",
      }).success,
    ).toBe(false)
    expect(
      ChannelIngressInput.safeParse({
        platform: "slack",
        channel: "c1",
        thread: "t1",
        text: "probe",
        request_id: "   ",
      }).success,
    ).toBe(false)

    await using project = await memoryProject("r11-am02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = ChannelRoutes()
        const res = await app.request("/message", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            platform: "slack",
            channel: " ",
            thread: " ",
            text: "probe",
            request_id: "   ",
            allow_create: false,
          }),
        })
        expect(res.status).toBe(400)
      },
    })
  })

  test("AM-03: AgentTrace bounded replacement records strictly obey OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES", async () => {
    await using project = await memoryProject("r11-am03")
    const traceDir = path.join(project.path, "trace")
    const vars = {
      OPENCORVUS_AGENT_TRACE_DIR: traceDir,
      OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES: "512",
      OPENCORVUS_AGENT_TRACE_TASK_BLOB_MAX_BYTES: "3000",
    }
    const previous = Object.entries(vars).map(([key]) => [key, process.env[key]] as const)
    Object.assign(process.env, vars)
    try {
      const taskID = Identifier.ascending("task")
      const sessionID = Identifier.ascending("session")
      AgentTrace.recordAgentTurn({ taskID, sessionID, agentName: "contract", kind: "agent_turn_failure", error: "x".repeat(2048) })
      AgentTrace.recordAgentTurn({ taskID, sessionID, agentName: "contract", kind: "agent_turn_failure", error: "x".repeat(2048) })
      AgentTrace.recordAgentTurn({ taskID, sessionID, agentName: "contract", kind: "agent_turn_failure", error: "y".repeat(2048) })

      const raw = await fs.readFile(path.join(traceDir, "tasks", taskID, "trace.jsonl"), "utf8")
      const lines = raw.split("\n").filter(Boolean)
      expect(lines).toHaveLength(3)
      for (const line of lines) {
        expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(512)
        const parsed = JSON.parse(line) as { traceBounded?: boolean }
        expect(parsed.traceBounded).toBe(true)
      }
      const events = AgentTrace.readTaskEvents(taskID)
      expect(events[0]!.payload).toMatchObject({ tracePayloadRef: { bytes: expect.any(Number) } })
      expect(events[1]!.payload).toEqual(events[0]!.payload)
      expect(events[2]!.payload).toMatchObject({ tracePayloadTruncated: true, reason: "task_blob_limit" })
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  test("AM-04: browser-preview and interactive-artifact routes return 400 on malformed parent IDs and 404 on valid missing IDs", async () => {
    await using project = await memoryProject("r11-am04")
    const headers = { "x-opencorvus-directory": project.path }
    const app = Server.App()

    const badPreview = await app.request("/task/bad/browser-preview", { headers })
    expect(badPreview.status).toBe(400)
    const badCapture = await app.request("/task/bad/browser-preview/evidence/missing/capture.png", { headers })
    expect(badCapture.status).toBe(400)
    const missingPreview = await app.request(`/task/${Identifier.ascending("task")}/browser-preview`, { headers })
    expect(missingPreview.status).toBe(404)

    const badArtifact = await app.request("/session/bad/interactive-artifact/unknown", { headers })
    expect(badArtifact.status).toBe(400)
    const missingArtifact = await app.request(
      `/session/${Identifier.ascending("session")}/interactive-artifact/unknown`,
      { headers },
    )
    expect(missingArtifact.status).toBe(404)
  })

  test("AM-05: UsageStats.resolveWindow preserves previous day across a skipped local calendar date", () => {
    const window = UsageStats.resolveWindow({
      period: "day",
      timeZone: "Pacific/Apia",
      now: Date.parse("2011-12-31T03:00Z"),
    })
    expect(window.current.start).toBe(1325239200000)
    expect(window.previous.end).toBe(1325239200000)
    expect(window.previous.start).toBe(1325152800000)
    expect(window.previous.start).toBeLessThan(window.previous.end)
  })
})
