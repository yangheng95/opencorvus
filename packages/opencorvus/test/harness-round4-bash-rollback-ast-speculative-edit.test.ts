import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { asSchema } from "ai"
import Ajv from "ajv"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Format } from "@/format"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import { isSpeculativeStreamReadOnlyBuiltin } from "@/permission/invocation"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { Shell } from "@/shell/shell"
import { ShellOutputAccumulator } from "@/shell/output"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { BashTool, isHostKillingInvocations } from "@/tool/bash"
import { EditTool, detectLineEnding } from "@/tool/edit"
import { ReadTool } from "@/tool/read"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conversationAuthority } from "./fixture/conversation-authority"

const extraTempDirs: string[] = []

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

// Exercise the real process supervisor with the system shell on Windows,
// independently of which Git Bash distribution is on the runner's PATH.
function nativeTestShell() {
  if (process.platform !== "win32") return
  const native = { shell: path.join(process.env.SystemRoot!, "System32", "cmd.exe"), supportsTty: false }
  return spyOn(Shell, "forPolicy").mockReturnValue(native)
}

afterEach(async () => {
  await BackgroundProcessRegistry.disposeAll("round4 test cleanup").catch(() => undefined)
  await Instance.disposeAll()
  await resetMemoryDatabase()
  while (extraTempDirs.length > 0) {
    const dir = extraTempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Harness Round 4: Bounded Output & Handoff Detach, Patch Rollback, AST Host-Kill Guard, Symlink Speculation, Schema Slimming, Line Ending", () => {
  test("R4-1a: ShellOutputAccumulator bounds retained output on surrogate-safe boundaries and detaches cleanly without breaking UTF-8 decoding", () => {
    const acc = new ShellOutputAccumulator(2_048)
    const unit = "line-🚀-payload-0123456789\n"
    const chunk = Buffer.from(unit.repeat(200), "utf8")
    const decoded = acc.append("stdout", chunk)
    expect(decoded.length).toBe(unit.length * 200)
    expect(acc.outputBytes).toBe(chunk.length)
    expect(acc.droppedBytes).toBeGreaterThan(0)

    const parsed = JSON.parse(acc.result) as { stdout: string; stderr: string }
    expect(parsed.stdout.startsWith(`[... ${acc.droppedBytes} bytes truncated from earlier stdout ...]\n`)).toBe(true)
    expect(parsed.stdout.endsWith(unit)).toBe(true)
    expect(hasLoneSurrogate(parsed.stdout)).toBe(false)
    expect(parsed.stderr).toBe("")

    // Detach releases retained buffers while keeping the UTF-8 StringDecoder seamless across split bytes.
    acc.detach()
    expect(acc.result.startsWith('{\n  "stdout": "[... ')).toBe(true)
    const rocketBytes = Buffer.from("🚀", "utf8")
    const firstHalf = acc.append("stdout", rocketBytes.subarray(0, 2))
    const secondHalf = acc.append("stdout", rocketBytes.subarray(2))
    expect(firstHalf).toBe("")
    expect(secondHalf).toBe("🚀")
    expect(acc.outputBytes).toBe(chunk.length)
  })

  test("R4-1b: BashTool background handoff freezes post-return ctx.metadata updates while BackgroundProcessRegistry receives live output", async () => {
    await using project = await memoryProject("round4-bash-bg-detach")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        using shell = nativeTestShell()
        const session = await Session.create({ kind: "assistant", title: "Round 4 BG Detach" })
        const bash = await BashTool.init()
        let metadataCalls = 0
        const result = await bash.execute(
          {
            command: process.platform === "win32"
              ? "echo bg-phase-1 & set /p gate= & echo bg-phase-2 & echo bg-phase-3"
              : "echo bg-phase-1; read gate; echo bg-phase-2; echo bg-phase-3",
            description: "Run short background emitter",
            background: true,
          },
          {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            metadata() {
              metadataCalls += 1
            },
            executionAuthority: await conversationAuthority(session.id),
            executionSurface: Tool.executionSurface(["bash"], []),
          },
        )
        const metadataCallsAtReturn = metadataCalls
        expect(result.metadata.background).toBe(true)
        const processID = result.metadata.process_id
        expect(typeof processID).toBe("string")

        // A real stdin handoff proves the later bytes were produced after return.
        await BackgroundProcessRegistry.writeInput({
          sessionID: session.id, processID: processID!, data: "continue\n", eof: true,
        })
        let combined = ""
        let cursor = 0
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline && !combined.includes("bg-phase-3")) {
          const read = await BackgroundProcessRegistry.readOutput({
            sessionID: session.id,
            processID: processID!,
            cursor,
            waitMs: 500,
          })
          expect(read).toBeDefined()
          combined += read!.output
          cursor = read!.nextCursor
          if (read!.snapshot.status !== "running") break
        }

        expect(combined).toContain("bg-phase-2")
        expect(combined).toContain("bg-phase-3")
        expect(metadataCalls).toBe(metadataCallsAtReturn)
      },
    })
  }, 20_000)

  test("R4-2: ApplyPatchTool rolls back earlier Phase-2 file updates and additions when a later file commit fails", async () => {
    await using project = await memoryProject("round4-apply-patch-rollback")
    const alphaPath = path.join(project.path, "alpha.ts")
    const betaPath = path.join(project.path, "beta.ts")
    const createdPath = path.join(project.path, "created.ts")
    const alphaOriginal = "export const alpha = 1\n"
    const betaOriginal = "export const beta = 1\n"
    await fs.writeFile(alphaPath, alphaOriginal, "utf8")
    await fs.writeFile(betaPath, betaOriginal, "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 4 Patch Rollback" })
        FileTime.read(session.id, alphaPath, Buffer.from(alphaOriginal, "utf8"))
        FileTime.read(session.id, betaPath, Buffer.from(betaOriginal, "utf8"))

        const patchText = [
          "*** Begin Patch",
          "*** Update File: alpha.ts",
          "@@",
          "-export const alpha = 1",
          "+export const alpha = 2",
          "*** Add File: created.ts",
          "+export const created = true",
          "*** Update File: beta.ts",
          "@@",
          "-export const beta = 1",
          "+export const beta = 2",
          "*** End Patch",
        ].join("\n")

        const formatSpy = spyOn(Format, "file").mockImplementation(async (targetPath: string) => {
          if ((await fs.readFile(targetPath, "utf8")).trim() === "export const beta = 2") {
            throw new Error("simulated-phase2-formatter-failure")
          }
          return false
        })

        try {
          const applyPatch = await ApplyPatchTool.init()
          await expect(
            applyPatch.execute(
              { patchText },
              {
                sessionID: session.id,
                messageID: Identifier.ascending("message"),
                callID: Identifier.ascending("call"),
                agent: "coding",
                abort: new AbortController().signal,
                messages: [],
                metadata() {},
                executionAuthority: await conversationAuthority(session.id),
                executionSurface: Tool.executionSurface(["apply_patch"], []),
              },
            ),
          ).rejects.toThrow("simulated-phase2-formatter-failure")
        } finally {
          formatSpy.mockRestore()
        }

        expect(await fs.readFile(alphaPath, "utf8")).toBe(alphaOriginal)
        expect(await fs.readFile(betaPath, "utf8")).toBe(betaOriginal)
        expect(await fs.stat(createdPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
      },
    })
  })

  test("R4-3: AST-level host-kill guard allows literal pkill/killall arguments while refusing genuine process-name kills", async () => {
    const safeEcho = await shellCommandAnalysis(`echo "avoid pkill and killall"`, { shell: "/bin/bash" })
    const safeCommit = await shellCommandAnalysis(`git commit -m "fix killall guard"`, { shell: "/bin/bash" })
    const safeGrep = await shellCommandAnalysis(`rg "Stop-Process -Name" src/`, { shell: "/bin/bash" })
    expect(isHostKillingInvocations(safeEcho.invocations)).toBe(false)
    expect(isHostKillingInvocations(safeCommit.invocations)).toBe(false)
    expect(isHostKillingInvocations(safeGrep.invocations)).toBe(false)

    const realPkill = await shellCommandAnalysis(`pkill node`, { shell: "/bin/bash" })
    const realKillall = await shellCommandAnalysis(`killall bun`, { shell: "/bin/bash" })
    const realTaskkill = await shellCommandAnalysis(`taskkill /F /IM bun.exe`, { shell: "/bin/bash" })
    const realSubshell = await shellCommandAnalysis(`bash -lc "pkill node"`, { shell: "/bin/bash" })
    const realEval = await shellCommandAnalysis(`eval "killall bun"`, { shell: "/bin/bash" })
    const realXargs = await shellCommandAnalysis(`ps | xargs kill`, { shell: "/bin/bash" })
    const realSubst = await shellCommandAnalysis(`kill $(pgrep bun)`, { shell: "/bin/bash" })
    const realStopProc = [{ executable: "Stop-Process", arguments: ["-Name", "bun"] }]
    expect(isHostKillingInvocations(realPkill.invocations)).toBe(true)
    expect(isHostKillingInvocations(realKillall.invocations)).toBe(true)
    expect(isHostKillingInvocations(realTaskkill.invocations)).toBe(true)
    expect(isHostKillingInvocations(realSubshell.invocations)).toBe(true)
    expect(isHostKillingInvocations(realEval.invocations)).toBe(true)
    expect(isHostKillingInvocations(realXargs.invocations)).toBe(true)
    expect(isHostKillingInvocations(realSubst.invocations)).toBe(true)
    expect(isHostKillingInvocations(realStopProc)).toBe(true)

    await using project = await memoryProject("round4-bash-ast-guard")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        using shell = nativeTestShell()
        const session = await Session.create({ kind: "assistant", title: "Round 4 AST Guard" })
        const bash = await BashTool.init()
        const ctx = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: await conversationAuthority(session.id),
          executionSurface: Tool.executionSurface(["bash"], []),
        }

        const allowed = await bash.execute(
          { command: `echo "avoid pkill and killall"`, description: "Echo literal keywords" },
          ctx,
        )
        expect(allowed.metadata.refused).toBe(false)
        expect(allowed.metadata.exit).toBe(0)
        expect(allowed.output).toContain("avoid pkill and killall")

        const refused = await bash.execute(
          { command: `pkill nonexistent_round4_target_xyz`, description: "Refused process-name kill" },
          ctx,
        )
        expect(refused.title).toBe("Refused")
        expect(refused.metadata.refused).toBe(true)
        expect(refused.output).toContain("kills processes by name")
      },
    })
  }, 20_000)

  test("R4-4: isSpeculativeStreamReadOnlyBuiltin blocks workspace symlinks resolving outside root and reuses memory read actions", async () => {
    await using project = await memoryProject("round4-speculative-symlink")
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "round4-outside-"))
    extraTempDirs.push(outsideDir)
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "top-secret", "utf8")
    await fs.writeFile(path.join(project.path, "inside.txt"), "safe-inside", "utf8")

    const linkPath = path.join(project.path, "linked-outside")
    await fs.symlink(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir")

    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: "inside.txt" }, project.path)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: "future/uncreated.ts" }, project.path)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: "linked-outside/secret.txt" }, project.path)).toBe(
      false,
    )
    expect(
      isSpeculativeStreamReadOnlyBuiltin(
        "read",
        { files: ["inside.txt", { filePath: "linked-outside/secret.txt" }] },
        project.path,
      ),
    ).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("glob", { pattern: "*", path: "linked-outside" }, project.path)).toBe(
      false,
    )
    expect(isSpeculativeStreamReadOnlyBuiltin("memory", { action: "history_search", query: "x" }, project.path)).toBe(
      true,
    )
    expect(isSpeculativeStreamReadOnlyBuiltin("memory", { action: "write", content: "x" }, project.path)).toBe(false)
  })

  test("R4-5: BashTool stays compact and ReadTool declares single and batch file parameters", async () => {
    await using project = await memoryProject("round4-schema-budgets")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const bash = await BashTool.init()
        const read = await ReadTool.init()
        const bashSchemaJson = JSON.stringify(asSchema(bash.parameters).jsonSchema)
        const validateRead = new Ajv({ strict: false }).compile(asSchema(read.parameters).jsonSchema)

        expect(bashSchemaJson.length).toBeLessThan(2_050)

        const parsedBash = bash.parameters.parse({
          command: "echo ok",
          description: "Test",
          timeout: 5_000,
          workdir: "src",
          background: false,
          yield_time_ms: 1_000,
          tty: false,
          shell_id: "build_1",
          sandbox_permissions: "use_default",
          justification: "none",
        })
        expect(parsedBash.shell_id).toBe("build_1")
        expect(parsedBash.yield_time_ms).toBe(1_000)

        const parsedRead = read.parameters.parse({
          files: ["a.ts", { filePath: "b.ts", offset: "2", column: "5", limit: "100" }],
        })
        expect(parsedRead).toEqual({ files: ["a.ts", { filePath: "b.ts", offset: 2, column: 5, limit: 100 }] })
        expect(validateRead(parsedRead)).toBe(true)
        expect(validateRead({ filePath: "a.ts", asAttachment: true })).toBe(true)
        expect(validateRead({ files: [{ filePath: "map.png", imageRegion: { x: 0, y: 0, width: 10, height: 20 } }] })).toBe(true)
      },
    })
  })

  test("R4-6: detectLineEnding uses majority line endings and EditTool preserves LF in predominantly-LF files with one stray CRLF", async () => {
    expect(detectLineEnding("a\nb\nc\nd\r\ne\n")).toBe("\n")
    expect(detectLineEnding("a\r\nb\r\nc\r\nd\ne\r\n")).toBe("\r\n")
    expect(detectLineEnding("single-line-without-newline")).toBe("\n")

    await using project = await memoryProject("round4-edit-line-ending")
    const targetPath = path.join(project.path, "mixed.ts")
    const initial = ["const a = 1\n", "const b = 2\n", "const stray = 3\r\n", "const c = 4\n", "const d = 5\n"].join("")
    await fs.writeFile(targetPath, initial, "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 4 Edit LF" })
        FileTime.read(session.id, targetPath, Buffer.from(initial, "utf8"))
        const edit = await EditTool.init()
        await edit.execute(
          {
            filePath: targetPath,
            oldString: "const c = 4\nconst d = 5",
            newString: "const c = 40\nconst d = 50",
          },
          {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            metadata() {},
            executionAuthority: await conversationAuthority(session.id),
            executionSurface: Tool.executionSurface(["edit"], []),
          },
        )
        const updated = await fs.readFile(targetPath, "utf8")
        expect(updated).toContain("const c = 40\nconst d = 50\n")
      },
    })
  })
})
