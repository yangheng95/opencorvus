import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { asSchema } from "ai"
import nodeFs from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { FileTime } from "@/file/time"
import { Format } from "@/format"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import { SessionWakeHub } from "@/session/wake-hub"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { Process } from "@/util/process"
import { BashTool } from "@/tool/bash"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { GlobTool } from "@/tool/glob"
import { SearchCodeTool } from "@/tool/grep"
import { ProcessTool } from "@/tool/process"
import { Tool } from "@/tool/tool"
import { executeWebFetch } from "@/tool/webfetch"
import { WriteTool } from "@/tool/write"
import { MAX_INLINE_DIFF_CHARS } from "@/tool/text-change"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function toolContext(sessionID: string, tools: string[]): Tool.Context {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("call"),
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID, directory: Instance.directory },
    executionSurface: Tool.executionSurface(tools, []),
  }
}

afterEach(async () => {
  await BackgroundProcessRegistry.disposeAll("round5 test cleanup").catch(() => undefined)
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 5: SearchCode Native Type, Glob True-Newest, Write Rollback, Sandbox/WebFetch SSRF, Process Redaction, Zero-Alloc Pruning, Delegate & WakeHub", () => {
  test("R5-1: SearchCodeTool executes basename include in one native Ripgrep --type-add call while respecting .ignore boundaries", async () => {
    await using project = await memoryProject("round5-grep-native-type")
    await fs.mkdir(path.join(project.path, "ignored"), { recursive: true })
    await fs.mkdir(path.join(project.path, "src"), { recursive: true })
    const marker = "R5_NATIVE_TYPE_MARKER"
    const visibleTs = path.join(project.path, "src", "app.ts")
    const visibleTsx = path.join(project.path, "src", "view.tsx")
    const ignoredFile = path.join(project.path, "ignored.ts")
    const ignoredDirFile = path.join(project.path, "ignored", "inside.ts")
    const nonMatchingJs = path.join(project.path, "src", "skip.js")
    await Promise.all([
      fs.writeFile(path.join(project.path, ".ignore"), "ignored/\nignored.ts\n", "utf8"),
      fs.writeFile(visibleTs, `${marker}_1\n${marker}_2\n`, "utf8"),
      fs.writeFile(visibleTsx, `${marker}_3\n`, "utf8"),
      fs.writeFile(ignoredFile, `${marker}_ignored\n`, "utf8"),
      fs.writeFile(ignoredDirFile, `${marker}_ignored_dir\n`, "utf8"),
      fs.writeFile(nonMatchingJs, `${marker}_js\n`, "utf8"),
    ])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 5 Native Type" })
        const ctx = toolContext(session.id, ["search_code"])
        const searchTool = await SearchCodeTool.init()

        const runSpy = spyOn(Process, "runHost")
        try {
          const result = await searchTool.execute({ pattern: marker, path: project.path, include: "*.{ts,tsx}" }, ctx)
          expect(result.metadata.matches).toBe(3)
          expect(result.output).toContain(`${marker}_1`)
          expect(result.output).toContain(`${marker}_2`)
          expect(result.output).toContain(`${marker}_3`)
          expect(result.sources?.flatMap(s => s.type === "source-file" ? [path.basename(s.path)] : []).sort())
            .toEqual(["app.ts", "app.ts", "view.tsx"])

          // First spawn is the single native --type-add search (zero --files enumeration pass).
          const rgCalls = runSpy.mock.calls.filter(([, opts]) => opts?.owner === "search-code")
          expect(rgCalls.length).toBeGreaterThanOrEqual(1)
          const firstCmd = rgCalls[0]![0]
          expect(firstCmd).toContain("--type-add")
          expect(firstCmd).toContain("oc:*.ts")
          expect(firstCmd).toContain("oc:*.tsx")
          expect(firstCmd).toContain("-t")
          expect(firstCmd).toContain("oc")
        } finally {
          runSpy.mockRestore()
        }
      },
    })
  }, 20_000)

  test("R5-2: GlobTool ranks the truly newest modified file first even when >100 files exist", async () => {
    await using project = await memoryProject("round5-glob-true-newest")
    const oldTime = new Date("2025-01-01T00:00:00Z")
    const newestTime = new Date("2026-12-14T12:00:00Z")

    await Promise.all(
      Array.from({ length: 120 }, async (_, idx) => {
        const filePath = path.join(project.path, `file_${String(idx).padStart(3, "0")}.txt`)
        await fs.writeFile(filePath, `item ${idx}\n`, "utf8")
        await fs.utimes(filePath, oldTime, oldTime)
      }),
    )
    const newestPath = path.join(project.path, "zzz_brand_new_121.txt")
    await fs.writeFile(newestPath, "brand new\n", "utf8")
    await fs.utimes(newestPath, newestTime, newestTime)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 5 Glob Newest" })
        const glob = await GlobTool.init()
        const result = await glob.execute({ pattern: "*.txt", path: project.path }, toolContext(session.id, ["glob"]))
        expect(result.metadata).toEqual({ count: 100, totalMatches: 121, offset: 0, limit: 100, hasMore: true, truncated: false })
        const lines = result.output.split("\n")
        expect(path.resolve(lines[0]!)).toBe(path.resolve(newestPath))
      },
    })
  }, 20_000)

  test("R5-3: WriteTool rolls back on Format.file failure, rejects non-UTF-8 overwrite with INVALID_TEXT_ENCODING, and bounds large inline diffs", async () => {
    await using project = await memoryProject("round5-write-rollback-utf8-diff")
    const existingPath = path.join(project.path, "existing.ts")
    const createdPath = path.join(project.path, "created.ts")
    const nonUtf8Path = path.join(project.path, "corrupt.txt")
    const largePath = path.join(project.path, "large.txt")
    await fs.writeFile(existingPath, "export const v = 1\n", "utf8")
    await fs.writeFile(nonUtf8Path, Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x80, 0xc0]))

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 5 Write Hardening" })
        const ctx = toolContext(session.id, ["write"])
        const writer = await WriteTool.init()
        FileTime.read(session.id, existingPath, await fs.readFile(existingPath))
        FileTime.read(session.id, nonUtf8Path, await fs.readFile(nonUtf8Path))

        // 1. Format.file failure rolls back both overwritten and newly created files.
        const formatSpy = spyOn(Format, "file").mockRejectedValue(new Error("write-formatter-crash"))
        try {
          await expect(writer.execute({ filePath: existingPath, content: "export const v = 999\n" }, ctx)).rejects.toThrow(
            "write-formatter-crash",
          )
          await expect(writer.execute({ filePath: createdPath, content: "export const fresh = 1\n" }, ctx)).rejects.toThrow(
            "write-formatter-crash",
          )
        } finally {
          formatSpy.mockRestore()
        }
        expect(await fs.readFile(existingPath, "utf8")).toBe("export const v = 1\n")
        expect(await fs.stat(createdPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")

        // 2. Overwriting a non-UTF-8 prior file fails before writing with strict TextDecodingError.
        const originalNonUtf8 = await fs.readFile(nonUtf8Path)
        const nonUtf8Error = await writer
          .execute({ filePath: nonUtf8Path, content: "clean utf8 replacement\n" }, ctx)
          .catch((error) => error)
        expect(nonUtf8Error).toMatchObject({
          name: "TextDecodingError",
          code: "INVALID_TEXT_ENCODING",
          encoding: "utf-8",
        })
        expect(await fs.readFile(nonUtf8Path)).toEqual(originalNonUtf8)

        // 3. Large file write omits heavy inline Myers diff while writing exact bytes.
        const largeText = "0123456789abcdef\n".repeat(Math.ceil((MAX_INLINE_DIFF_CHARS + 1024) / 17))
        const largeResult = await writer.execute({ filePath: largePath, content: largeText }, ctx)
        expect(await fs.readFile(largePath, "utf8")).toBe(largeText)
        expect(largeResult.metadata.diff).toContain("Inline diff omitted for large file")
        expect(largeResult.metadata.filediff).toMatchObject({
          additions: largeText.length / 17, deletions: 0, excerpt: { firstLine: 1, beforeLines: 0 },
        })
      },
    })
  }, 20_000)

  test("R5-4: Sandbox fails closed on unresolvable paths & DNS rebinding, and WebFetch blocks 302 SSRF before contacting blocked target", async () => {
    await using project = await memoryProject("round5-sandbox-webfetch-ssrf")

    // 1. resolveCanonicalPathSync & assertFileWriteAllowed fail closed on ELOOP/EACCES.
    const targetInside = path.join(project.path, "loop-link", "secret.txt")
    const realpathSpy = spyOn(nodeFs.realpathSync, "native").mockImplementation(((p: nodeFs.PathLike) => {
      if (String(p).includes("loop-link")) {
        const err = new Error("too many levels of symbolic links") as NodeJS.ErrnoException
        err.code = "ELOOP"
        throw err
      }
      return String(p)
    }) as typeof nodeFs.realpathSync.native)
    try {
      let writeErr: unknown
      try {
        Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, targetInside)
      } catch (err) {
        writeErr = err
      }
      expect(writeErr).toBeInstanceOf(Sandbox.SandboxWriteDeniedError)
      expect((writeErr as Error).message).toContain("unresolvable path")
    } finally {
      realpathSpy.mockRestore()
    }

    // 2. DNS rebinding protection blocks allowlisted domains resolving to private/loopback IP.
    const restrictedPolicy = {
      mode: "workspace-write" as const,
      workspaceRoot: project.path,
      allowNetwork: false,
      allowedDomains: ["*.example.com"],
    }
    await expect(
      Sandbox.assertNetworkHostResolvedAllowed(restrictedPolicy, "https://rebind.example.com/admin", {
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    ).rejects.toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)

    await expect(
      Sandbox.assertNetworkHostResolvedAllowed(restrictedPolicy, "https://public.example.com/docs", {
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    ).resolves.toBeUndefined()

    // 3. WebFetch validates 302 redirects manually BEFORE issuing a request to a disallowed host.
    let blockedTargetHits = 0
    const blockedServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        blockedTargetHits += 1
        return new Response("secret-internal-payload", { status: 200 })
      },
    })
    const allowedServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/hop-to-blocked") {
          return Response.redirect(`http://localhost:${blockedServer.port}/secret`, 302)
        }
        if (url.pathname === "/hop-to-ok") {
          return Response.redirect(`http://127.0.0.1:${allowedServer.port}/final`, 302)
        }
        return new Response("<html><title>Final Page</title><body><p>Redirect OK</p></body></html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        })
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            sandbox: { allow_network: false, allowed_domains: ["127.0.0.1"] },
          })
          const session = await Session.create({ kind: "assistant", title: "Round 5 WebFetch Redirect" })
          const ctx = toolContext(session.id, ["webfetch"])

          let denied: unknown
          try {
            await executeWebFetch({ url: `http://127.0.0.1:${allowedServer.port}/hop-to-blocked`, format: "text" }, ctx)
          } catch (err) {
            denied = err
          }
          expect(denied).toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)
          expect(blockedTargetHits).toBe(0)

          const ok = await executeWebFetch({ url: `http://127.0.0.1:${allowedServer.port}/hop-to-ok`, format: "text" }, ctx)
          expect(ok.output).toContain("Redirect OK")
          expect(ok.sources[0]?.url).toBe(`http://127.0.0.1:${allowedServer.port}/final`)
        },
      })
    } finally {
      blockedServer.stop(true)
      allowedServer.stop(true)
    }
  }, 20_000)

  test("R5-5: ProcessTool redacts inline base64 payloads and slimmed Process/Glob/Delegate schemas stay compact", async () => {
    await using project = await memoryProject("round5-process-redact-schemas")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 5 Process Redact" })
        const bash = await BashTool.init()
        const procTool = await ProcessTool.init()
        const glob = await GlobTool.init()
        const delegate = await DelegateAgentTool.init()

        const processSchemaJson = JSON.stringify(asSchema(procTool.parameters).jsonSchema)
        const globSchemaJson = JSON.stringify(asSchema(glob.parameters).jsonSchema)
        const delegateSchemaJson = JSON.stringify(asSchema(delegate.parameters).jsonSchema)
        expect(processSchemaJson.length).toBeLessThan(2_250)
        expect(globSchemaJson.length).toBeLessThan(650)
        expect(delegateSchemaJson.length).toBeLessThan(1_850)

        const dataUrl = `data:image/png;base64,${"A".repeat(400)}`
        const started = await bash.execute(
          {
            command: `bun -e "console.log('PREFIX_LOG ' + '${dataUrl}' + ' SUFFIX_LOG'); setTimeout(() => {}, 5000);"`,
            description: "Emit inline data url in background",
            background: true,
          },
          toolContext(session.id, ["bash", "process"]),
        )
        const processID = started.metadata.process_id!
        const read = await procTool.execute(
          { action: "output", process_id: processID, wait_ms: 1_500 },
          toolContext(session.id, ["process"]),
        )
        expect(read.output).toContain("PREFIX_LOG")
        expect(read.output).toContain("SUFFIX_LOG")
        expect(read.output).toContain("inline_binary_omitted(kind=data_url")

        const stopped = await procTool.execute(
          { action: "stop", process_id: processID },
          toolContext(session.id, ["process"]),
        )
        expect(stopped.output).toContain("inline_binary_omitted(kind=data_url")
      },
    })
  }, 20_000)

  test("R5-6: ToolContextPruning zero-allocation countCodePoints and sliceCodePoints match Array.from semantics across Unicode & surrogates", () => {
    const samples = [
      "",
      "ascii-only-12345",
      "甲🚀😀乙中文",
      "prefix\uD800lone\uDC00end🚀",
      "甲🙂".repeat(5_000),
    ]
    for (const sample of samples) {
      const expectedChars = Array.from(sample)
      expect(ToolContextPruning.countCodePoints(sample)).toBe(expectedChars.length)
      expect(ToolContextPruning.sliceCodePoints(sample, 0, 5)).toBe(expectedChars.slice(0, 5).join(""))
      expect(ToolContextPruning.sliceCodePoints(sample, 2, 7)).toBe(expectedChars.slice(2, 7).join(""))
      expect(ToolContextPruning.sliceCodePoints(sample, Math.max(0, expectedChars.length - 4))).toBe(
        expectedChars.slice(Math.max(0, expectedChars.length - 4)).join(""),
      )
    }

    const huge = "甲🙂".repeat(30_000)
    const policy: ToolContextPruning.Policy = { threshold_chars: 4_000, head_chars: 1_200, tail_chars: 800 }
    const projected = ToolContextPruning.project({ type: "text", value: huge }, policy, ToolContextPruning.CURRENT_VERSION)
    expect(projected.charsBefore).toBe(60_000)
    expect(projected.charsAfter).toBe(ToolContextPruning.projectedChars(policy, 60_000, ToolContextPruning.CURRENT_VERSION))
    expect(projected.output.type === "text" && projected.output.value.startsWith("甲🙂".repeat(600))).toBe(true)
    expect(projected.output.type === "text" && projected.output.value.endsWith("甲🙂".repeat(400))).toBe(true)
  })

  test("R5-7 & R5-8: SessionWakeHub clamps >32-bit deadlines and wakes all concurrent waitNext() callers cleanly", async () => {
    await using project = await memoryProject("round5-wakehub-clamping")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 5 WakeHub" })
        const observedDelays: number[] = []
        const originalSetTimeout = globalThis.setTimeout
        const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
          observedDelays.push(Number(delay ?? 0))
          return originalSetTimeout(fn, Math.min(Number(delay ?? 0), 50), ...args)
        }) as typeof globalThis.setTimeout)

        const abort = new AbortController()
        try {
          const farFuture = Date.now() + SessionWakeHub.MAX_SETTIMEOUT_DELAY_MS + 86_400_000
          const waiting = SessionWakeHub.waitUntil({
            sessionID: session.id,
            sources: ["event_log"],
            wakeAt: farFuture,
            abort: abort.signal,
            isReady: () => false,
          })
          abort.abort()
          await waiting
          expect(observedDelays.length).toBeGreaterThanOrEqual(1)
          expect(observedDelays[0]).toBe(SessionWakeHub.MAX_SETTIMEOUT_DELAY_MS)
        } finally {
          timeoutSpy.mockRestore()
        }

        // Concurrent createSignalWaiter().waitNext() callers both wake on a single event.
        const waiter = SessionWakeHub.createSignalWaiter({
          sessionID: session.id,
          sources: ["event_log"],
        })
        try {
          const woken: string[] = []
          const first = waiter.waitNext().then(() => woken.push("first"))
          const second = waiter.waitNext().then(() => woken.push("second"))

          SessionEventLog.append({
            sessionID: session.id,
            kind: "session_control",
            refID: "wake_both",
            payload: { control_kind: "test_wake_both" },
          })

          await Promise.all([first, second])
          expect(woken).toEqual(["first", "second"])
        } finally {
          waiter.dispose()
        }
      },
    })
  })
})
